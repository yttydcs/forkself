package app

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/capabilities/messaging"
	"github.com/yttydcs/forkself/controller/internal/capabilities/resources"
	"github.com/yttydcs/forkself/controller/internal/contract"
	"github.com/yttydcs/forkself/controller/internal/control/sessions"
	"github.com/yttydcs/forkself/controller/internal/pgutil"
)

type preparedInbound struct {
	event       messaging.PlatformEvent
	content     json.RawMessage
	attachments []sessions.Attachment
}

const inboundAttachmentBytes int64 = 64 << 20

func (m *messagePorts) prepareInbound(ctx context.Context, in messaging.DeliveryInput, target string) (preparedInbound, error) {
	p := preparedInbound{event: in.Event}
	if in.Source.Kind != "channel" || in.Source.ChannelID == "" {
		return p, nil
	}
	switch in.Event.EventType {
	case "im.message.receive_v1":
		if len(in.Event.Content) == 0 {
			return p, nil
		}
		// Delivery uses ai_builder to resolve a reply. Resource keys and the
		// provider envelope stay in the original event, never on the session.
		var metadata struct {
			Meta json.RawMessage `json:"ai_builder"`
		}
		if err := json.Unmarshal(in.Event.Payload, &metadata); err != nil {
			return p, err
		}
		payload, err := json.Marshal(metadata)
		if err != nil {
			return p, err
		}
		p.event.Payload = payload
		p.event.Attachments = nil
		if slices.ContainsFunc(in.Event.Content, func(b messaging.ContentBlock) bool { return b.Type != "text" }) {
			if !in.Delivery.IngressWSVerified || in.Delivery.IngressAppID == "" || (!in.ThreadReply && in.Route.DeliveryClass != "conversation") {
				p.event.Content = slices.Clone(in.Event.Content)
				for i, b := range p.event.Content {
					if b.Type != "text" {
						p.event.Content[i] = messaging.ContentBlock{Type: "text", Text: "[附件未读取]"}
					}
				}
				p.event.Content = append(p.event.Content, messaging.ContentBlock{Type: "text", Text: "\n仅已验证的飞书长连接对话支持读取附件。"})
			} else if err := m.attachInbound(ctx, in, target, &p); err != nil {
				return p, err
			}
		}
	case "email.received":
		if len(in.Event.Attachments) == 0 {
			return p, nil
		}
		if err := m.attachInbound(ctx, in, target, &p); err != nil {
			return p, err
		}
	default:
		return p, nil
	}
	var text strings.Builder
	for _, block := range p.event.Content {
		if block.Type == "text" {
			text.WriteString(block.Text)
		} else {
			fmt.Fprintf(&text, "[附件: %s]", block.Name)
		}
	}
	if body := strings.TrimSpace(text.String()); body != "" {
		p.event.Summary = body
	}
	var err error
	p.content, err = json.Marshal(p.event.Content)
	return p, err
}

// Check the resolved session before contacting a provider and again before
// persisting its files. Never hold a transaction or the asset lock over HTTP.
func lockInboundTarget(ctx context.Context, tx pgx.Tx, in messaging.DeliveryInput, target string) (string, error) {
	src, event, d := in.Source, in.Event, in.Delivery
	user := in.Subscription.AuthorizedBy
	if in.ThreadReply {
		if in.BoundVia != "oauth" && in.BoundVia != "bot_code" {
			return "", messagingDenied()
		}
		user = in.BoundUser
	}
	if user == "" || d.EventID != event.ID || event.SourceID != src.ID || d.SourceID != src.ID || src.Scope != event.Scope || src.ProjectID != event.ProjectID {
		return "", messagingDenied()
	}
	var owner string
	err := tx.QueryRow(ctx, `SELECT owner_id FROM aib_cp_sessions
		WHERE id=$1 AND project_id=$2 AND coalesce(nullif(meta#>>'{session,residentScope}',''),
		CASE WHEN project_id='' THEN 'personal' ELSE 'project' END)=$3
		AND archived_at IS NULL AND status NOT IN ('closed','error','interrupted','closing') FOR SHARE`,
		target, src.ProjectID, src.Scope).Scan(&owner)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", messagingDenied()
	}
	if err != nil {
		return "", err
	}
	if src.Scope == "personal" && (owner != src.OwnerID || owner != user) {
		return "", messagingDenied()
	}
	if in.Subscription.TargetKind == "resident_agent" {
		var current string
		err = tx.QueryRow(ctx, `SELECT active_session_id FROM aib_cp_resident_agents
            WHERE id=$1 AND owner_id=$2 AND project_id=$3 AND record->>'enabled'='true' FOR SHARE`,
			in.Subscription.TargetID, owner, src.ProjectID).Scan(&current)
		if errors.Is(err, pgx.ErrNoRows) || err == nil && current != target {
			return "", messagingDenied()
		}
		if err != nil {
			return "", err
		}
	} else if d.TargetID != target {
		return "", messagingDenied()
	}
	principals := []string{user, owner, src.OwnerID}
	slices.Sort(principals)
	for _, principal := range slices.Compact(principals) {
		if err := lockMessagingScope(ctx, tx, principal, src.Scope, src.ProjectID); err != nil {
			return "", err
		}
	}
	return owner, nil
}

func (m *messagePorts) attachInbound(ctx context.Context, in messaging.DeliveryInput, target string, p *preparedInbound) error {
	store := m.app.resources
	if store == nil {
		return unavailable()
	}
	var owner string
	if err := pgutil.Transact(ctx, m.app.state, func(tx pgx.Tx) error {
		var err error
		owner, err = lockInboundTarget(ctx, tx, in, target)
		return err
	}); err != nil {
		return err
	}
	tooLarge := func() error {
		return contract.NewProblem(413, "ATTACHMENTS_TOO_LARGE", "A message can include at most 16 files and 64 MiB of attachments.")
	}
	src := in.Source
	session := target
	var mailKey string
	if in.Event.EventType == "email.received" {
		c, err := messaging.LoadChannel(ctx, m.store.Pool, src.ChannelID, false)
		if err != nil {
			return err
		}
		cfg, err := m.store.ChannelConfiguration(c)
		if err != nil {
			return err
		}
		if c.Provider != "email" || !messaging.ChannelReady(c, cfg, true) || c.OwnerID != src.OwnerID || c.Scope != src.Scope || c.ProjectID != src.ProjectID || c.SourceID != src.ID {
			return messagingDenied()
		}
		if len(in.Event.Attachments) > 16 {
			return tooLarge()
		}
		err = m.store.Pool.QueryRow(ctx, `SELECT dedup_key FROM aib_events WHERE id=$1 AND source_id=$2 AND event_type='email.received'`, in.Event.ID, src.ID).Scan(&mailKey)
		if errors.Is(err, pgx.ErrNoRows) {
			return messagingDenied()
		}
		if err != nil {
			return err
		}
		// Mail assets are already saved by the connector in the channel's scope.
		owner, session = src.OwnerID, ""
		var mail struct{ Subject, Text string }
		if err := json.Unmarshal(in.Event.Payload, &mail); err != nil {
			return err
		}
		body := strings.TrimSpace(mail.Subject + "\n" + mail.Text)
		if body == "" {
			body = in.Event.Summary
		}
		p.event.Content = []messaging.ContentBlock{{Type: "text", Text: body}}
		for _, a := range in.Event.Attachments {
			p.event.Content = append(p.event.Content, messaging.ContentBlock{Type: "file", AssetID: a.ID, Provider: "email"})
		}
	} else {
		blocks, err := m.saveFeishuInbound(ctx, in, target, owner)
		if err != nil {
			return err
		}
		p.event.Content = blocks
	}
	store.Lock()
	defer store.Unlock()
	var total int64
	p.event.Attachments = nil
	for i := range p.event.Content {
		block := &p.event.Content[i]
		if block.Type == "text" {
			continue
		}
		r, ok := store.Current().Records[block.AssetID]
		if !ok || r.Kind != "asset" || r.OwnerID != owner || r.ProjectID != src.ProjectID || r.SessionID != session || !contract.ValidFilename(r.Name) {
			return messagingDenied()
		}
		total += r.Size
		if total > inboundAttachmentBytes || r.Size > store.Limits().MaxAssetBytes {
			return tooLarge()
		}
		if block.Provider == "email" {
			if mailAssetID(src.ChannelID, mailKey, len(p.attachments), r.Hash) != r.ID {
				return messagingDenied()
			}
			kind, _, _ := strings.Cut(r.MediaType, "/")
			switch kind {
			case "image", "audio", "video":
				block.Type = kind
			}
		}
		block.Name, block.MediaType, block.Size = r.Name, r.MediaType, r.Size
		p.event.Attachments = append(p.event.Attachments, messaging.Attachment{ID: r.ID, Name: r.Name, MediaType: r.MediaType, Size: r.Size})
		p.attachments = append(p.attachments, sessions.Attachment{AssetID: r.ID, Name: r.Name, MediaType: r.MediaType, Size: r.Size, Previewable: resources.Previewable(r.MediaType)})
	}
	return nil
}

func mailAssetID(channel, key string, index int, digest string) string {
	identity := sha256.Sum256(fmt.Appendf(nil, "%s\x00%s\x00%d\x00%s", channel, key, index, digest))
	return fmt.Sprintf("asset_%x", identity[:16])
}

func (m *messagePorts) saveFeishuInbound(ctx context.Context, in messaging.DeliveryInput, target, owner string) ([]messaging.ContentBlock, error) {
	media, err := m.store.FeishuInbound(ctx, in)
	if err != nil {
		return nil, err
	}
	store := m.app.resources
	if !store.AcquireWriteSlot() {
		return nil, messaging.ErrInboxBackpressure
	}
	defer store.ReleaseWriteSlot()
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	var pending []resources.IncomingAsset
	var total int64
	for index := range media.Blocks {
		block := &media.Blocks[index]
		if block.Type == "text" {
			continue
		}
		// A duplicate delivery of the same event to the same session reuses
		// the saved asset even if the original is no longer downloadable.
		hash := sha256.Sum256(fmt.Appendf(nil, "%s\x00%s\x00%s\x00%d", in.Source.ChannelID, in.Event.ID, target, index))
		block.AssetID = fmt.Sprintf("asset_%x", hash[:16])
		store.Lock()
		record, exists := store.Current().Records[block.AssetID]
		store.Unlock()
		if exists {
			total += record.Size
			continue
		}
		data, err := m.store.DownloadFeishuAttachment(ctx, media, index, min(inboundAttachmentBytes-total, store.Limits().MaxAssetBytes))
		if err != nil {
			return nil, err
		}
		total += int64(len(data))
		name := block.Name
		if !contract.ValidFilename(name) {
			name = feishuInboundFilename(index, *block, data)
		}
		pending = append(pending, resources.IncomingAsset{ID: block.AssetID, SessionID: target, Name: name, Content: data})
	}
	if len(pending) == 0 {
		return media.Blocks, nil
	}
	store.Lock()
	defer store.Unlock()
	err = pgutil.WithTransaction(ctx, m.app.state, func(ctx context.Context, tx pgx.Tx) error {
		current, err := lockInboundTarget(ctx, tx, in, target)
		if err != nil {
			return err
		}
		if current != owner {
			return messagingDenied()
		}
		_, err = store.SaveIncomingAssets(ctx, tx, owner, in.Source.ProjectID, pending, m.config.Now())
		return err
	})
	return media.Blocks, err
}

func feishuInboundFilename(index int, block messaging.ContentBlock, data []byte) string {
	ext := map[string]string{"image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp", "video/mp4": "mp4", "application/pdf": "pdf", "application/ogg": "ogg"}[http.DetectContentType(data)]
	if ext == "" {
		switch block.Type {
		case "audio":
			ext = "opus"
		case "video":
			ext = "mp4"
		default:
			ext = "bin"
		}
	}
	return fmt.Sprintf("feishu-%02d.%s", index+1, ext)
}
