package messaging

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"

	"github.com/yttydcs/forkself/controller/internal/contract"
)

// Resource keys are meaningful only in the original authenticated message.
// Keep them in the provider payload and out of content blocks and prompts.
func feishuMessageContent(message feishuMessage, bot, summary string) ([]ContentBlock, map[int]string) {
	var blocks []ContentBlock
	keys := make(map[int]string)
	var text strings.Builder
	flush := func() {
		if text.Len() > 0 {
			body := cleanFeishuMentions(text.String(), message.Mentions, bot)
			if body != "" {
				blocks = append(blocks, ContentBlock{Type: "text", Text: body})
			}
			text.Reset()
		}
	}
	media := func(kind string, node feishuPostNode) {
		flush()
		key := node.FileKey
		switch kind {
		case "img", "image":
			kind, key = "image", node.ImageKey
		case "media":
			kind = "video"
		}
		name := strings.TrimSpace(node.FileName)
		if !contract.ValidFilename(name) {
			name = ""
		}
		keys[len(blocks)] = key
		blocks = append(blocks, ContentBlock{Type: kind, Name: name, Provider: "feishu"})
	}
	switch message.Type {
	case "post":
		post := parseFeishuPost(message.Content)
		text.WriteString(post.Title)
		for _, line := range post.Content {
			if text.Len() != 0 || len(blocks) != 0 {
				text.WriteByte('\n')
			}
			for _, node := range line {
				switch node.Tag {
				case "at":
					text.WriteString(feishuPostMention(node.UserID, node.UserName, node.Text, message.Mentions, bot))
				case "text", "code_block":
					text.WriteString(node.Text)
				case "a":
					text.WriteString(node.Text)
					link, err := url.Parse(node.Href)
					if err == nil && link.Hostname() != "" && link.User == nil && (link.Scheme == "http" || link.Scheme == "https") && node.Href != node.Text {
						if node.Text != "" {
							text.WriteByte(' ')
						}
						text.WriteString(node.Href)
					}
				case "img", "image", "media", "file", "audio":
					media(node.Tag, node)
				}
			}
		}
		flush()
	case "image", "media", "file", "audio":
		var node feishuPostNode
		if json.Unmarshal([]byte(message.Content), &node) != nil {
			node = feishuPostNode{}
		}
		media(message.Type, node)
	}
	if len(blocks) == 0 {
		blocks = []ContentBlock{{Type: "text", Text: summary}}
	}
	return blocks, keys
}

type FeishuInbound struct {
	Blocks    []ContentBlock
	messageID string
	keys      map[int]string
	cfg       ChannelConfig
	token     string
}

// Only a stream authenticated as the app that received this message can
// request its original attachments. Other providers and webhooks never fetch.
func (s *Store) FeishuInbound(ctx context.Context, in DeliveryInput) (*FeishuInbound, error) {
	d, src, event := in.Delivery, in.Source, in.Event
	if !d.IngressWSVerified || d.IngressAppID == "" || src.ChannelID == "" || src.Kind != "channel" ||
		event.EventType != "im.message.receive_v1" || event.SourceID != src.ID || event.ID != d.EventID ||
		d.SourceID != src.ID || (!in.ThreadReply && in.Route.DeliveryClass != "conversation") {
		return nil, Forbidden()
	}
	channel, err := LoadChannel(ctx, s.Pool, src.ChannelID, false)
	if err != nil {
		return nil, err
	}
	cfg, err := s.ChannelConfiguration(channel)
	if err != nil {
		return nil, err
	}
	if channel.SourceID != src.ID || channel.Scope != src.Scope || channel.ProjectID != src.ProjectID || channel.OwnerID != src.OwnerID ||
		!FeishuStreamConfigured(channel, cfg) || !ChannelReady(channel, cfg, true) || cfg.AppID != d.IngressAppID {
		return nil, Forbidden()
	}
	var raw struct {
		Header struct {
			AppID string `json:"app_id"`
		}
		Event struct {
			Message feishuMessage
			Sender  struct {
				Type string `json:"sender_type"`
				ID   struct {
					Open string `json:"open_id"`
				} `json:"sender_id"`
			}
		}
	}
	if json.Unmarshal(event.Payload, &raw) != nil || raw.Header.AppID != cfg.AppID || raw.Event.Sender.Type != "user" ||
		raw.Event.Sender.ID.Open == "" || raw.Event.Sender.ID.Open != event.Sender {
		return nil, Forbidden()
	}
	message := raw.Event.Message
	if !safeID(message.ID) || !strings.HasPrefix(message.ID, "om_") {
		return nil, invalid("A valid original Feishu message ID is required to read attachments.")
	}
	blocks, keys := feishuMessageContent(message, cfg.BotUserID, event.Summary)
	if len(keys) > 16 {
		return nil, problem(413, "ATTACHMENTS_TOO_LARGE", "A message can include at most 16 Feishu attachments.")
	}
	for _, key := range keys {
		if !safeID(key) {
			return nil, invalid("The Feishu message has a missing or invalid resource key.")
		}
	}
	return &FeishuInbound{Blocks: blocks, messageID: message.ID, keys: keys, cfg: cfg}, nil
}

// Download a single original with the shared tenant token. Never follow a
// redirect carrying credentials or use a URL supplied in the incoming text.
func (s *Store) DownloadFeishuAttachment(ctx context.Context, in *FeishuInbound, index int, limit int64) ([]byte, error) {
	tooLarge := func() error {
		return problem(413, "ATTACHMENTS_TOO_LARGE", "The Feishu attachment exceeds the file or message limit.")
	}
	if limit <= 0 {
		return nil, tooLarge()
	}
	key, ok := in.keys[index]
	if !ok || !safeID(key) || !safeID(in.messageID) || index < 0 || index >= len(in.Blocks) {
		return nil, invalid("Missing original Feishu attachment.")
	}
	client := *s.HTTP
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	if in.token == "" {
		auth := Store{HTTP: &client}
		token, err := auth.FeishuTenantToken(ctx, in.cfg)
		if err != nil {
			return nil, err
		}
		in.token = token
	}
	kind := "file"
	if in.Blocks[index].Type == "image" {
		kind = "image"
	}
	endpoint := fmt.Sprintf("https://open.feishu.cn/open-apis/im/v1/messages/%s/resources/%s?type=%s", url.PathEscape(in.messageID), url.PathEscape(key), kind)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return nil, invalid("Invalid Feishu attachment request.")
	}
	req.Header.Set("Authorization", "Bearer "+in.token)
	resp, err := client.Do(req)
	unavailable := func() error {
		return problem(502, "FEISHU_ATTACHMENT_UNAVAILABLE", "Unable to download the original Feishu attachment.")
	}
	if err != nil {
		return nil, unavailable()
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusTooManyRequests || resp.StatusCode >= 500 {
		return nil, unavailable()
	}
	if resp.StatusCode != http.StatusOK {
		return nil, problem(422, "FEISHU_ATTACHMENT_DENIED", "Feishu refused the attachment download. Check app permissions, message restrictions and availability.")
	}
	if resp.ContentLength > limit {
		return nil, tooLarge()
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, limit+1))
	if err != nil || len(data) == 0 {
		return nil, unavailable()
	}
	if int64(len(data)) > limit {
		return nil, tooLarge()
	}
	if kind == "image" && !strings.HasPrefix(http.DetectContentType(data), "image/") {
		return nil, problem(422, "FEISHU_INVALID_IMAGE", "The Feishu resource was not a supported image.")
	}
	return data, nil
}
