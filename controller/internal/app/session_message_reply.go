package app

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/api"
	"github.com/yttydcs/forkself/controller/internal/capabilities/messaging"
	"github.com/yttydcs/forkself/controller/internal/contract"
	"github.com/yttydcs/forkself/controller/internal/control/sessions"
	"github.com/yttydcs/forkself/controller/internal/pgutil"
)

func (m *messagePorts) resolveSessionReply(ctx context.Context, tx pgx.Tx, s sessions.Session, eventID string) (sessionReplyTarget, messaging.MessageChannel, error) {
	var target sessionReplyTarget
	var channel messaging.MessageChannel
	scope := messageSessionScope(s)
	if s.CaseExecution != nil || !(scope == "project" && s.ProjectID != "" || scope == "personal" && s.ProjectID == "") {
		return target, channel, messagingDenied()
	}
	if err := lockMessagingScope(ctx, tx, s.OwnerID, scope, s.ProjectID); err != nil {
		return target, channel, err
	}
	if err := m.app.requireSessionCapability(ctx, tx, s, "messages.reply", m.config.Now()); err != nil {
		return target, channel, err
	}
	if eventID == "" {
		id, err := m.currentReplyEvent(ctx, tx, s)
		if err != nil {
			return target, channel, err
		}
		if id == "" {
			return target, channel, messagingDenied()
		}
		eventID = id
	}
	if !strings.HasPrefix(eventID, "evt_") || !contract.EntityID(eventID).Valid() {
		return target, channel, contract.NewProblem(400, "INVALID_ARGUMENT", "Provide a valid incoming event ID.")
	}
	targets, err := m.sessionReplyTargets(ctx, tx, s, "", eventID, 1)
	if err != nil {
		return target, channel, err
	}
	if len(targets) != 1 {
		return target, channel, messagingDenied()
	}
	target = targets[0]
	channel, err = messaging.ScanMessageChannel(tx.QueryRow(ctx, `SELECT `+messaging.ChannelFields+` FROM aib_channels
 WHERE id=$1 AND scope=$2 AND project_id=$3 AND (scope<>'personal' OR owner_id=$4)
 AND deleted_at IS NULL AND enabled AND outbound_enabled AND inbound_enabled FOR SHARE`, target.ChannelID, scope, s.ProjectID, s.OwnerID))
	if errors.Is(err, pgx.ErrNoRows) {
		return target, channel, messagingDenied()
	}
	if err != nil {
		return target, channel, err
	}
	appID, err := m.replyAppID(channel)
	if err != nil {
		return target, channel, err
	}
	if appID != target.AppID {
		return target, channel, messagingDenied()
	}
	return target, channel, nil
}

func (m *messagePorts) reserveSessionReply(ctx context.Context, tx pgx.Tx, s sessions.Session, eventID, key string, content []messaging.ContentBlock) (messaging.SessionSend, error) {
	return m.reserveChannelReply(ctx, tx, s, "", eventID, key, content)
}

func (m *messagePorts) reserveChannelReply(ctx context.Context, tx pgx.Tx, s sessions.Session, channelID, eventID, key string, content []messaging.ContentBlock) (messaging.SessionSend, error) {
	if !api.ValidUUIDKey(key) {
		return messaging.SessionSend{}, contract.NewProblem(400, "INVALID_ARGUMENT", "Idempotency-Key must be a stable UUID.")
	}
	target, c, err := m.resolveSessionReply(ctx, tx, s, eventID)
	if err != nil {
		return messaging.SessionSend{}, err
	}
	if channelID != "" && target.ChannelID != channelID {
		return messaging.SessionSend{}, messagingDenied()
	}
	load := func(block messaging.ContentBlock, left int64) (string, []byte, error) {
		if m.app.resources == nil {
			return "", nil, unavailable()
		}
		if block.AssetID != "" {
			if !strings.HasPrefix(block.AssetID, "asset_") || !contract.EntityID(block.AssetID).Valid() {
				return "", nil, contract.NewProblem(400, "INVALID_ARGUMENT", "Use a session asset ID.")
			}
			return m.app.resources.ReadSessionReplyAsset(ctx, tx, s.OwnerID, s.ProjectID, s.ID, block.AssetID, left)
		}
		if int64(len(block.ContentBase64)) > (left+2)/3*4 {
			return "", nil, contract.NewProblem(413, "RESOURCE_TOO_LARGE", "Reply media cannot exceed 8 MiB in total.")
		}
		content, err := m.app.resources.DecodeAsset(block.Name, block.ContentBase64)
		return block.Name, content, err
	}
	return m.store.ReserveSessionReply(ctx, tx, s.ID, key, target.EventID, c, target.MessageID, content, load)
}

type sessionReplyContent []messaging.ContentBlock

// The byte budget permits large inline files. Do not first expand a similarly
// sized array of tiny objects into millions of ContentBlock values.
func (content *sessionReplyContent) UnmarshalJSON(raw []byte) error {
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if token, err := dec.Token(); err != nil || token != json.Delim('[') || *content != nil {
		return errors.New("provide one content array")
	}
	var blocks sessionReplyContent
	for dec.More() {
		if len(blocks) >= messaging.ReplyMaxBlocks {
			return errors.New("too many reply blocks")
		}
		var block *messaging.ContentBlock
		if err := dec.Decode(&block); err != nil || block == nil {
			return errors.New("invalid reply block")
		}
		blocks = append(blocks, *block)
	}
	if token, err := dec.Token(); err != nil || token != json.Delim(']') || len(blocks) == 0 {
		return errors.New("provide a non-empty content array")
	}
	*content = blocks
	return nil
}

func (m *messagePorts) runtimeMessageReply(req *http.Request, secret string, body []byte) (int, any, error) {
	if len(req.Header.Values("Authorization")) != 1 {
		return 0, nil, messagingDenied()
	}
	var in struct {
		EventID json.RawMessage     `json:"eventId"`
		Content sessionReplyContent `json:"content"`
	}
	var eventID string
	if len(body) > 12<<20 {
		return 0, nil, contract.NewProblem(413, "RESOURCE_TOO_LARGE", "A reply cannot exceed 12 MiB.")
	}
	ctx := req.Context()
	var send messaging.SessionSend
	err := pgutil.Transact(ctx, m.app.state, func(tx pgx.Tx) error {
		s, err := m.app.control.Sessions.RuntimeTx(ctx, tx, secret, true)
		if err != nil {
			return err
		}
		if req.URL.RawQuery != "" || len(req.Header.Values("Idempotency-Key")) != 1 || api.DecodeJSON(body, &in) != nil || len(in.Content) == 0 ||
			in.EventID != nil && (json.Unmarshal(in.EventID, &eventID) != nil || eventID == "") {
			return contract.NewProblem(400, "INVALID_ARGUMENT", "Provide 1 to 16 content blocks and an optional eventId. The platform selects the recipient.")
		}
		send, err = m.reserveSessionReply(ctx, tx, s, eventID, req.Header.Get("Idempotency-Key"), in.Content)
		return err
	})
	if err != nil {
		return 0, nil, err
	}
	id, err := m.store.SendReserved(ctx, send)
	if err != nil {
		return 0, nil, err
	}
	return http.StatusOK, map[string]any{"ok": true, "messageId": id}, nil
}

func (m *messagePorts) runtimeMessageCapabilities(req *http.Request, secret string) (int, any, error) {
	if len(req.Header.Values("Authorization")) != 1 {
		return 0, nil, messagingDenied()
	}
	q, err := url.ParseQuery(req.URL.RawQuery)
	if err != nil || len(q) > 0 && (len(q) != 1 || len(q["eventId"]) != 1 || q.Get("eventId") == "") {
		return 0, nil, contract.NewProblem(400, "INVALID_ARGUMENT", "Only a single incoming eventId is supported.")
	}
	ctx := req.Context()
	var target sessionReplyTarget
	var claimed, automatic bool
	err = pgutil.Transact(ctx, m.app.state, func(tx pgx.Tx) error {
		s, err := m.app.control.Sessions.RuntimeTx(ctx, tx, secret, true)
		if err != nil {
			return err
		}
		target, _, err = m.resolveSessionReply(ctx, tx, s, q.Get("eventId"))
		if err != nil {
			return err
		}
		automatic = s.AutoRepliesTo(target.Sequence)
		return tx.QueryRow(ctx, `SELECT EXISTS(SELECT FROM aib_channel_sends WHERE reply_to_event_id=$1 AND reply_to_event_id<>'' AND status<>'failed')`, target.EventID).Scan(&claimed)
	})
	if err != nil {
		return 0, nil, err
	}
	return http.StatusOK, map[string]any{
		"eventId": target.EventID, "channelId": target.ChannelID, "provider": "feishu", "canReply": !claimed, "autoReply": automatic && !claimed,
		"formats":    []string{"text", "markdown", "image", "video", "audio", "file", "native"},
		"standalone": []string{"audio", "file", "native"}, "native": "static_card", "interactionVia": "platform",
		"limits": map[string]int{"maxBlocks": messaging.ReplyMaxBlocks, "maxTextBytes": messaging.ReplyMaxTextBytes, "maxMediaBytes": messaging.ReplyMaxMediaBytes, "maxRequestBytes": 12 << 20},
	}, nil
}
