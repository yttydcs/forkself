package messaging

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"mime/multipart"
	"net/http"
	"regexp"
	"strings"

	"github.com/yttydcs/forkself/controller/internal/contract"
)

const (
	ReplyMaxBlocks     = 16
	ReplyMaxTextBytes  = 24 << 10
	ReplyMaxMediaBytes = 8 << 20
)

type ReplyAssetLoader func(ContentBlock, int64) (string, []byte, error)

type replyPart struct {
	kind, value string
	data        []byte
}

// Never interpret remote media URLs, provider upload keys or arbitrary
// recipients from Markdown. Media is resolved from the validated blocks below.
var unsafeReplyText = regexp.MustCompile(`(?i)(<\s*(?:at|img|mention|media)\b|@_user_[0-9]+|!\[|(?:file|data|forkself|javascript):/|\b(?:asess|asrun|amem)_[a-z0-9_-]{8,}|\bbearer\s+\S+|/open-apis/bot/v2/hook/)`)

func prepareReply(blocks []ContentBlock, load ReplyAssetLoader) ([]replyPart, error) {
	if len(blocks) < 1 || len(blocks) > ReplyMaxBlocks {
		return nil, invalid("Provide between 1 and 16 content blocks.")
	}
	parts := make([]replyPart, 0, len(blocks))
	left := int64(ReplyMaxMediaBytes)
	textBytes := 0
	for _, block := range blocks {
		if block.InteractionID != "" || block.Type == "interaction" {
			return nil, invalid("Use the platform approval or question workflow for interactions. Replies cannot create or forward approvals.")
		}
		p := replyPart{kind: block.Type}
		media := block.Name != "" || block.AssetID != "" || block.ContentBase64 != "" || block.MediaType != "" || block.Size != 0
		switch block.Type {
		case "text", "markdown":
			textBytes += len(block.Text)
			if media || block.Provider != "" || len(block.Payload) > 0 || strings.TrimSpace(block.Text) == "" || textBytes > ReplyMaxTextBytes || strings.ContainsRune(block.Text, 0) {
				return nil, invalid("Use only non-empty text in text and markdown blocks, at most 24 KiB in total.")
			}
			if unsafeReplyText.MatchString(block.Text) {
				return nil, invalid("Omit credentials, mentions and embedded media references. Use media blocks for attachments.")
			}
			p.value = block.Text
			if block.automatic {
				p = formatFeishuAnswer(block.Text)
			}
		case "image", "video", "file", "audio":
			if len(blocks) != 1 && (block.Type == "file" || block.Type == "audio") {
				return nil, invalid("A file or audio reply requires exactly one block.")
			}
			if block.Provider != "" || block.Text != "" || len(block.Payload) > 0 || (block.AssetID == "") == (block.ContentBase64 == "") || load == nil {
				return nil, invalid("Provide one session asset ID or an inline file with a safe name.")
			}
			name, data, err := load(block, left)
			if err != nil {
				return nil, err
			}
			left -= int64(len(data))
			if left < 0 {
				return nil, problem(413, "RESOURCE_TOO_LARGE", "Reply media cannot exceed 8 MiB in total.")
			}
			if !contract.ValidFilename(name) || len(data) == 0 || !validReplyMedia(block.Type, data) {
				return nil, invalid("Provide a non-empty file, PNG/JPEG/GIF/WebP image, MP4 video or Ogg Opus audio.")
			}
			p.value, p.data = name, data
		case "native":
			if media || len(blocks) != 1 || block.Provider != "feishu" || block.Text != "" {
				return nil, invalid("Use a single native Feishu block with a static card payload.")
			}
			raw, err := staticReplyCard(block.Payload)
			if err != nil {
				return nil, err
			}
			p.value = string(raw)
		default:
			return nil, invalid("Unsupported reply block type. Check the message capabilities first.")
		}
		parts = append(parts, p)
	}
	return parts, nil
}

func validReplyMedia(kind string, data []byte) bool {
	switch kind {
	case "image":
		switch http.DetectContentType(data) {
		case "image/png", "image/jpeg", "image/gif", "image/webp":
			return true
		}
	case "audio":
		return bytes.HasPrefix(data, []byte("OggS")) && bytes.Contains(data[:min(128, len(data))], []byte("OpusHead"))
	case "video":
		return http.DetectContentType(data) == "video/mp4"
	case "file":
		return true
	}
	return false
}

// Decode and rebuild the static subset. Buttons, callbacks, forms, URLs and
// approval cards are reserved for the existing trusted interaction workflow.
func staticReplyCard(raw []byte) ([]byte, error) {
	var card struct {
		Type string `json:"msg_type"`
		Card struct {
			Elements []struct {
				Tag     string `json:"tag"`
				Content string `json:"content,omitempty"`
			} `json:"elements"`
		} `json:"card"`
	}
	bad := invalid("Only a static Feishu interactive card with markdown and hr elements is allowed.")
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if len(raw) > ReplyMaxTextBytes || !json.Valid(raw) || dec.Decode(&card) != nil || card.Type != "interactive" || len(card.Card.Elements) == 0 || len(card.Card.Elements) > ReplyMaxBlocks {
		return nil, bad
	}
	for _, e := range card.Card.Elements {
		if e.Tag == "hr" && e.Content == "" {
			continue
		}
		if e.Tag != "markdown" || strings.TrimSpace(e.Content) == "" || unsafeReplyText.MatchString(e.Content) || strings.ContainsAny(e.Content, "<>[]") || strings.Contains(e.Content, "://") {
			return nil, bad
		}
	}
	return json.Marshal(card)
}

// Scope this whitelist to session credentials. Human sends and platform
// interaction cards continue to use the existing channel implementation.
func staticFeishuSessionPayload(raw []byte) (json.RawMessage, error) {
	var header struct {
		Type string `json:"msg_type"`
	}
	bad := invalid("Use a Feishu text, static post or static card. Actions and approval cards require a platform interaction.")
	if len(raw) > ReplyMaxTextBytes || json.Unmarshal(raw, &header) != nil {
		return nil, bad
	}
	if header.Type == "interactive" {
		return staticReplyCard(raw)
	}
	if header.Type != "post" && header.Type != "text" {
		return nil, bad
	}
	var envelope struct {
		Type    string          `json:"msg_type"`
		Content json.RawMessage `json:"content"`
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if dec.Decode(&envelope) != nil {
		return nil, bad
	}
	dec = json.NewDecoder(bytes.NewReader(envelope.Content))
	dec.DisallowUnknownFields()
	var safe any
	if header.Type == "text" {
		var text struct {
			Text string `json:"text"`
		}
		if dec.Decode(&text) != nil || strings.TrimSpace(text.Text) == "" || unsafeReplyText.MatchString(text.Text) {
			return nil, bad
		}
		safe = text
	} else {
		type element struct {
			Tag  string `json:"tag"`
			Text string `json:"text,omitempty"`
		}
		var post map[string]struct {
			Title   string      `json:"title,omitempty"`
			Content [][]element `json:"content"`
		}
		if dec.Decode(&post) != nil || len(post) == 0 {
			return nil, bad
		}
		for lang, v := range post {
			if lang != "zh_cn" && lang != "en_us" && lang != "ja_jp" || unsafeReplyText.MatchString(v.Title) || len(v.Content) == 0 {
				return nil, bad
			}
			for _, row := range v.Content {
				if len(row) == 0 {
					return nil, bad
				}
				for _, item := range row {
					if item.Tag == "hr" && item.Text == "" && len(row) == 1 {
						continue
					}
					if item.Tag != "text" && !(item.Tag == "md" && len(row) == 1) || strings.TrimSpace(item.Text) == "" || unsafeReplyText.MatchString(item.Text) {
						return nil, bad
					}
				}
			}
		}
		safe = post
	}
	return json.Marshal(map[string]any{"msg_type": header.Type, "content": safe})
}

func (s *Store) sendFeishuReply(ctx context.Context, cfg ChannelConfig, in ChannelMessage, id string, parts []replyPart) (string, error) {
	var token string
	var err error
	keys := make([]string, len(parts))
	for i, p := range parts {
		if len(p.data) == 0 {
			continue
		}
		if token == "" {
			token, err = s.FeishuTenantToken(ctx, cfg)
			if err != nil {
				return "", err
			}
		}
		keys[i], err = s.uploadReplyMedia(ctx, token, p)
		if err != nil {
			return "", err
		}
	}
	in.Payload, err = feishuReplyPayload(parts, keys)
	if err != nil {
		return "", err
	}
	return s.sendFeishu(ctx, cfg, in, id, token)
}

func feishuReplyPayload(parts []replyPart, keys []string) (json.RawMessage, error) {
	encode := func(kind string, value any) (json.RawMessage, error) {
		return json.Marshal(map[string]any{"msg_type": kind, "content": value})
	}
	if len(parts) == 1 {
		switch parts[0].kind {
		case "headline":
			row := []any{map[string]any{"tag": "text", "text": parts[0].value, "style": []string{"bold"}}}
			return encode("post", map[string]any{"zh_cn": map[string]any{"content": []any{row}}})
		case "findings", "incomplete":
			return feishuResultCard(parts[0])
		case "native":
			return json.RawMessage(parts[0].value), nil
		case "image":
			return encode("image", map[string]string{"image_key": keys[0]})
		case "file", "audio":
			return encode(parts[0].kind, map[string]string{"file_key": keys[0]})
		case "video":
			return encode("media", map[string]string{"file_key": keys[0]})
		}
	}
	rows := make([][]map[string]string, 0, len(parts))
	for i, p := range parts {
		var tag map[string]string
		switch p.kind {
		case "text":
			tag = map[string]string{"tag": "text", "text": p.value}
		case "markdown":
			tag = map[string]string{"tag": "md", "text": p.value}
		case "image":
			tag = map[string]string{"tag": "img", "image_key": keys[i]}
		case "video":
			tag = map[string]string{"tag": "media", "file_key": keys[i]}
		default:
			return nil, invalid("Unsupported combination of Feishu reply blocks.")
		}
		rows = append(rows, []map[string]string{tag})
	}
	return encode("post", map[string]any{"zh_cn": map[string]any{"content": rows}})
}

func (s *Store) uploadReplyMedia(ctx context.Context, token string, p replyPart) (string, error) {
	var body bytes.Buffer
	form := multipart.NewWriter(&body)
	field, kind := "file", "stream"
	if p.kind == "image" {
		field, kind = "image", "message"
	} else {
		if p.kind == "audio" {
			kind = "opus"
		}
		if p.kind == "video" {
			kind = "mp4"
		}
		if err := form.WriteField("file_name", p.value); err != nil {
			return "", err
		}
	}
	if err := form.WriteField(field+"_type", kind); err != nil {
		return "", err
	}
	part, err := form.CreateFormFile(field, p.value)
	if err != nil {
		return "", err
	}
	if _, err = part.Write(p.data); err != nil {
		return "", err
	}
	if err = form.Close(); err != nil {
		return "", err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, "https://open.feishu.cn/open-apis/im/v1/"+field+"s", &body)
	if err != nil {
		return "", err
	}
	req.Header.Set("Content-Type", form.FormDataContentType())
	req.Header.Set("Authorization", "Bearer "+token)
	failure := problem(502, "FEISHU_UPLOAD_FAILED", "Feishu could not accept the attachment. Check bot upload permissions and file format.")
	res, err := s.HTTP.Do(req)
	if err != nil {
		return "", failure
	}
	defer res.Body.Close()
	var result struct {
		Code int                        `json:"code"`
		Data map[string]json.RawMessage `json:"data"`
	}
	var key string
	if res.StatusCode/100 != 2 || json.NewDecoder(io.LimitReader(res.Body, 1<<20)).Decode(&result) != nil || result.Code != 0 ||
		json.Unmarshal(result.Data[field+"_key"], &key) != nil || !safeID(key) {
		return "", failure
	}
	return key, nil
}
