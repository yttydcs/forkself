package messaging

import (
	"context"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/pgutil"
)

// A session send is reserved under live authorization. Commit the reservation
// before contacting the provider. A lost response must never trigger a second
// send, including for providers without a native idempotency key.
type SessionSend struct {
	id         string
	channel    MessageChannel
	message    ChannelMessage
	replayed   bool
	previousID string
	parts      []replyPart
}

func (s *Store) ReserveSessionSend(ctx context.Context, tx pgx.Tx, sessionID, key string, c MessageChannel, in ChannelMessage) (SessionSend, error) {
	if c.Provider == "feishu" {
		if unsafeReplyText.MatchString(in.Text) {
			return SessionSend{}, invalid("Omit credentials, mentions and embedded media references from the message.")
		}
		if len(in.Payload) > 0 {
			payload, err := staticFeishuSessionPayload(in.Payload)
			if err != nil {
				return SessionSend{}, err
			}
			in.Payload = payload
		}
	}
	return s.reserveSessionSend(ctx, tx, sessionID, key, "", c, in, nil)
}

func (s *Store) ReserveSessionReply(ctx context.Context, tx pgx.Tx, sessionID, key, eventID string, c MessageChannel, quote string, blocks []ContentBlock, load ReplyAssetLoader) (SessionSend, error) {
	if c.Provider != "feishu" || eventID == "" || !strings.HasPrefix(quote, "om_") || !safeID(quote) {
		return SessionSend{}, Forbidden()
	}
	parts, err := prepareReply(blocks, load)
	if err != nil {
		return SessionSend{}, err
	}
	in := ChannelMessage{To: "reply:" + quote}
	if len(parts) == 1 && parts[0].kind == "text" {
		in.Text, parts = parts[0].value, nil
	}
	return s.reserveSessionSend(ctx, tx, sessionID, key, eventID, c, in, parts)
}

func (s *Store) reserveSessionSend(ctx context.Context, tx pgx.Tx, sessionID, key, eventID string, c MessageChannel, in ChannelMessage, parts []replyPart) (SessionSend, error) {
	cfg, err := s.ChannelConfiguration(c)
	if err != nil {
		return SessionSend{}, err
	}
	if !ChannelReady(c, cfg, false) {
		return SessionSend{}, Forbidden()
	}
	if in.To == "" {
		in.To = cfg.DefaultTo
	}
	in.To = strings.TrimSpace(in.To)
	op, conversation, appID := "send", "", ""
	if c.Provider == "feishu" {
		appID = cfg.AppID
		if cfg.BotWebhookURL == "" && in.To == "" {
			return SessionSend{}, invalid("Specify a Feishu recipient.")
		}
		if strings.HasPrefix(in.To, "reply:") || strings.HasPrefix(in.To, "om_") {
			if eventID == "" || cfg.BotWebhookURL != "" {
				return SessionSend{}, invalid("For a quoted reply, specify replyToEventId instead of a recipient.")
			}
			op, conversation = "reply", strings.TrimPrefix(in.To, "reply:")
		} else if strings.HasPrefix(in.To, "oc_") {
			conversation = in.To
		}
	}
	if eventID != "" && op != "reply" {
		return SessionSend{}, Forbidden()
	}
	send := SessionSend{id: "send_" + digestFields(sessionID, strings.ToLower(key))[:32], channel: c, message: in, parts: parts}
	hash := digestFields(c.ID, eventID, in.Text, in.Subject, in.To, string(in.Payload))
	for _, p := range parts {
		hash = digestFields(hash, p.kind, p.value, digest(p.data))
	}
	if eventID != "" {
		// Explicit sends and automatic replies may use different request IDs
		// or even different sessions for the same incoming message.
		if err := pgutil.LockTransactionKey(ctx, tx, "message-reply", eventID); err != nil {
			return SessionSend{}, err
		}
		var claimed bool
		err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT FROM aib_channel_sends
 WHERE reply_to_event_id=$1 AND reply_to_event_id<>'' AND id<>$2 AND status<>'failed')`, eventID, send.id).Scan(&claimed)
		if err != nil {
			return SessionSend{}, err
		}
		if claimed {
			return SessionSend{}, problem(409, "MESSAGE_REPLY_CLAIMED", "This event already has a reply or a pending send. Do not send it again.")
		}
	}
	tag, err := tx.Exec(ctx, `INSERT INTO aib_channel_sends
 (id,channel_id,session_id,reply_to_event_id,request_hash,status,created_at,op,conversation_ref,recipient_ref,provider_app_id)
 VALUES ($1,$2,$3,$4,$5,'pending',$6,$7,$8,$9,$10) ON CONFLICT (id) DO NOTHING`,
		send.id, c.ID, sessionID, eventID, hash, s.now(), op, conversation, in.To, appID)
	if err != nil || tag.RowsAffected() == 1 {
		return send, err
	}
	var previous, status string
	err = tx.QueryRow(ctx, `SELECT request_hash,status,message_id FROM aib_channel_sends WHERE id=$1 AND session_id=$2`, send.id, sessionID).
		Scan(&previous, &status, &send.previousID)
	if err != nil {
		return SessionSend{}, err
	}
	if previous != hash {
		return SessionSend{}, problem(409, "IDEMPOTENCY_CONFLICT", "This Idempotency-Key was already used for another request.")
	}
	switch status {
	case "succeeded":
		send.replayed = true
		return send, nil
	case "failed":
		return SessionSend{}, problem(409, "CHANNEL_SEND_FAILED", "This send already failed. Review the delivery log before starting a new send.")
	default:
		return SessionSend{}, problem(409, "CHANNEL_SEND_UNCONFIRMED", "The earlier send has no confirmed result. Check the delivery log before sending again.")
	}
}

func (s *Store) SendReserved(ctx context.Context, send SessionSend) (string, error) {
	if send.replayed {
		return send.previousID, nil
	}
	return s.sendChannel(ctx, send.channel, send.message, "", send.id, send.parts)
}
