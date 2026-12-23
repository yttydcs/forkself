package app

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/api"
	"github.com/yttydcs/forkself/controller/internal/capabilities/messaging"
	"github.com/yttydcs/forkself/controller/internal/contract"
	"github.com/yttydcs/forkself/controller/internal/control/sessions"
	"github.com/yttydcs/forkself/controller/internal/pgutil"
)

type sessionReplyTarget struct {
	EventID    string    `json:"eventId"`
	ChannelID  string    `json:"channelId"`
	ReceivedAt time.Time `json:"receivedAt"`
	Sequence   int64     `json:"sequence"`
	MessageID  string    `json:"-"`
	AppID      string    `json:"-"`
}

// A resident can change sessions. Bind replies to the concrete inbox receipt
// and the corresponding history entry, never just the current resident or route.
func (m *messagePorts) sessionReplyTargets(ctx context.Context, tx pgx.Tx, s sessions.Session, channel, event string, limit int) ([]sessionReplyTarget, error) {
	rows, err := tx.Query(ctx, `SELECT e.id,c.id,e.created_at,h.sequence,e.dedup_key,d.ingress_app_id
 FROM aib_cp_session_receipts r
 JOIN aib_event_deliveries d ON d.id=r.receipt_id AND d.result_ref=r.entity_id
 JOIN aib_cp_session_events h ON h.session_id=r.session_id AND h.event_json#>>'{data,envelopeId}'=r.entity_id
 JOIN aib_events e ON e.id=d.event_id AND e.source_id=d.source_id
 JOIN aib_event_sources src ON src.id=e.source_id AND src.scope=e.scope AND src.project_id=e.project_id
 JOIN aib_channels c ON c.id=src.channel_id AND c.source_id=src.id AND c.scope=src.scope AND c.project_id=src.project_id
 WHERE r.kind='inbox' AND r.session_id=$1 AND h.event_json->>'type'='user_message' AND h.event_json#>>'{data,source}'='messaging'
 AND (d.target_kind='session' AND d.target_id=$1 OR d.target_kind='resident_agent' AND $2<>'' AND d.target_id=$2)
 AND c.scope=$3 AND c.project_id=$4 AND ($3<>'personal' OR (c.owner_id=$5 AND src.owner_id=$5))
 AND c.provider='feishu' AND c.enabled AND c.inbound_enabled AND c.outbound_enabled AND c.deleted_at IS NULL
 AND src.kind='channel' AND src.deleted_at IS NULL AND d.status='succeeded' AND d.ingress_ws_verified AND d.ingress_app_id<>''
 AND e.event_type='im.message.receive_v1' AND e.dedup_key ~ '^om_[a-zA-Z0-9_-]{1,125}$'
 AND e.payload#>>'{ai_builder,quoteReplyTo}'=e.dedup_key AND e.payload#>>'{ai_builder,messageId}'=e.dedup_key
 AND ($6='' OR c.id=$6) AND ($7='' OR e.id=$7)
 AND ($7<>'' OR NOT EXISTS (SELECT FROM aib_channel_sends x WHERE x.reply_to_event_id=e.id AND x.reply_to_event_id<>'' AND x.status<>'failed'))
 ORDER BY h.sequence DESC LIMIT $8`,
		s.ID, s.ResidentID, messageSessionScope(s), s.ProjectID, s.OwnerID, channel, event, limit)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowToStructByPos[sessionReplyTarget])
}

func (m *messagePorts) sessionReplyable(req *http.Request, secret string) (int, any, error) {
	if len(req.Header.Values("Authorization")) != 1 {
		return 0, nil, messagingDenied()
	}
	q, err := url.ParseQuery(req.URL.RawQuery)
	if err != nil || len(q["replyable"]) != 1 || q.Get("replyable") != "true" ||
		len(q) > 1 && (len(q) != 2 || len(q["limit"]) != 1 || !validDiagnosticFilter(req.Pattern, "limit", q.Get("limit"))) {
		return 0, nil, contract.NewProblem(400, "INVALID_ARGUMENT", "Use replyable=true with an optional positive limit.")
	}
	ctx := req.Context()
	var targets []sessionReplyTarget
	err = pgutil.Transact(ctx, m.app.state, func(tx pgx.Tx) error {
		s, err := m.sessionSender(ctx, tx, secret, "messages.reply")
		if err != nil {
			return err
		}
		targets, err = m.sessionReplyTargets(ctx, tx, s, "", "", messaging.MessageLimit(req))
		if err != nil || len(targets) == 0 {
			return err
		}
		ids := make([]string, len(targets))
		for i, target := range targets {
			ids[i] = target.ChannelID
		}
		// A channel can be reconfigured to point to a different bot. Avoid
		// offering stale targets without exposing its encrypted settings.
		rows, err := tx.Query(ctx, `SELECT `+messaging.ChannelFields+` FROM aib_channels
 WHERE id=ANY($1) AND deleted_at IS NULL AND scope=$2 AND project_id=$3 AND (scope<>'personal' OR owner_id=$4)`,
			ids, messageSessionScope(s), s.ProjectID, s.OwnerID)
		if err != nil {
			return err
		}
		defer rows.Close()
		apps := make(map[string]string)
		for rows.Next() {
			c, err := messaging.ScanMessageChannel(rows)
			if err != nil {
				return err
			}
			apps[c.ID], err = m.replyAppID(c)
			if err != nil {
				return err
			}
		}
		targets = slices.DeleteFunc(targets, func(t sessionReplyTarget) bool { return apps[t.ChannelID] != t.AppID })
		return rows.Err()
	})
	return http.StatusOK, map[string]any{"deliveries": targets}, err
}

func (m *messagePorts) replyAppID(c messaging.MessageChannel) (string, error) {
	cfg, err := m.store.ChannelConfiguration(c)
	if err != nil {
		return "", err
	}
	if c.Provider != "feishu" || cfg.BotWebhookURL != "" || !messaging.ChannelReady(c, cfg, true) || !messaging.ChannelReady(c, cfg, false) {
		return "", nil
	}
	return cfg.AppID, nil
}

func (m *messagePorts) sessionSender(ctx context.Context, tx pgx.Tx, secret, capability string) (sessions.Session, error) {
	s, err := m.app.control.Sessions.RuntimeTx(ctx, tx, secret, true)
	if err != nil {
		return s, err
	}
	scope := messageSessionScope(s)
	if s.CaseExecution != nil || !(scope == "project" && s.ProjectID != "" || scope == "personal" && s.ProjectID == "") {
		return s, messagingDenied()
	}
	return s, m.app.requireSessionCapability(ctx, tx, s, capability, m.config.Now())
}

func (m *messagePorts) sessionMessageSend(req *http.Request, secret string, body []byte) (int, any, error) {
	if len(req.Header.Values("Authorization")) != 1 {
		return 0, nil, messagingDenied()
	}
	var in struct {
		Text    string          `json:"text"`
		To      string          `json:"to"`
		Subject string          `json:"subject"`
		Payload json.RawMessage `json:"payload"`
		Reply   json.RawMessage `json:"replyToEventId"`
	}
	if api.DecodeJSON(body, &in) != nil || req.URL.RawQuery != "" || strings.TrimSpace(in.Text) == "" && len(in.Payload) == 0 {
		return 0, nil, contract.NewProblem(400, "INVALID_ARGUMENT", "Provide a valid message with text or a payload.")
	}
	var event string
	capability := "messages.send"
	if len(in.Reply) != 0 {
		if json.Unmarshal(in.Reply, &event) != nil || !strings.HasPrefix(event, "evt_") || !contract.EntityID(event).Valid() ||
			in.To != "" || in.Subject != "" || len(in.Payload) > 0 {
			return 0, nil, contract.NewProblem(400, "INVALID_ARGUMENT", "Use replyToEventId and plain text only. The platform selects the recipient.")
		}
		capability = "messages.reply"
	}
	ctx := req.Context()
	var send messaging.SessionSend
	err := pgutil.Transact(ctx, m.app.state, func(tx pgx.Tx) error {
		s, err := m.sessionSender(ctx, tx, secret, capability)
		if err != nil {
			return err
		}
		key := req.Header.Get("Idempotency-Key")
		if len(req.Header.Values("Idempotency-Key")) != 1 || !api.ValidUUIDKey(key) {
			return contract.NewProblem(400, "INVALID_ARGUMENT", "Idempotency-Key must be a stable UUID.")
		}
		if event != "" {
			send, err = m.reserveChannelReply(ctx, tx, s, req.PathValue("id"), event, key, []messaging.ContentBlock{{Type: "text", Text: in.Text}})
			return err
		}
		c, err := messaging.ScanMessageChannel(tx.QueryRow(ctx, `SELECT `+messaging.ChannelFields+` FROM aib_channels
 WHERE id=$1 AND scope=$2 AND project_id=$3 AND (scope<>'personal' OR owner_id=$4)
 AND enabled AND outbound_enabled AND deleted_at IS NULL FOR SHARE`, req.PathValue("id"), messageSessionScope(s), s.ProjectID, s.OwnerID))
		if errors.Is(err, pgx.ErrNoRows) {
			return messagingDenied()
		}
		if err != nil {
			return err
		}
		msg := messaging.ChannelMessage{Text: in.Text, Subject: in.Subject, To: strings.TrimSpace(in.To), Payload: in.Payload}
		send, err = m.store.ReserveSessionSend(ctx, tx, s.ID, key, c, msg)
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
