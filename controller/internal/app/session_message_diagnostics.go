package app

import (
	"context"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/capabilities/messaging"
	"github.com/yttydcs/forkself/controller/internal/contract"
	"github.com/yttydcs/forkself/controller/internal/pgutil"
)

// Keep session diagnostics separate from the account endpoints. A session can
// inspect health, but cannot read message bodies, addresses or channel settings.
type diagnosticScope struct {
	scope, project, owner string
}

func (m *messagePorts) sessionMessageDiagnostics(req *http.Request, pattern, secret string) (int, any, error) {
	if len(req.Header.Values("Authorization")) != 1 {
		return 0, nil, messagingDenied()
	}
	ctx := req.Context()
	var out any
	err := pgutil.Transact(ctx, m.app.state, func(tx pgx.Tx) error {
		s, err := m.app.control.Sessions.RuntimeTx(ctx, tx, secret, false)
		if err != nil {
			return err
		}
		d := diagnosticScope{messageSessionScope(s), s.ProjectID, s.OwnerID}
		if s.CaseExecution != nil || !(d.scope == "personal" && d.project == "" || d.scope == "project" && d.project != "") {
			return messagingDenied()
		}
		if err := m.app.requireSessionCapability(ctx, tx, s, "messages.inspect", m.config.Now()); err != nil {
			return err
		}
		q, err := url.ParseQuery(req.URL.RawQuery)
		if err != nil {
			return contract.NewProblem(400, "INVALID_ARGUMENT", "Invalid diagnostic query.")
		}
		for key, values := range q {
			if len(values) != 1 || !validDiagnosticFilter(pattern, key, values[0]) {
				return contract.NewProblem(400, "INVALID_ARGUMENT", "Use a single valid value per diagnostic filter.")
			}
		}
		if q.Has("scope") && q.Get("scope") != d.scope || q.Has("projectId") && q.Get("projectId") != d.project {
			return messagingDenied()
		}
		switch pattern {
		case "GET /api/v1/channels":
			out, err = d.channels(ctx, tx, messaging.MessageLimit(req))
		case "GET /api/v1/event-sources":
			out, err = d.sources(ctx, tx)
		case "GET /api/v1/event-deliveries":
			out, err = d.deliveries(ctx, tx, q, messaging.MessageLimit(req))
		}
		return err
	})
	return http.StatusOK, out, err
}

func validDiagnosticFilter(pattern, key, value string) bool {
	switch key {
	case "scope", "projectId":
		return value != ""
	case "eventId", "sourceId", "subscriptionId":
		return pattern == "GET /api/v1/event-deliveries" && contract.EntityID(value).Valid()
	case "limit":
		n, err := strconv.Atoi(value)
		return pattern != "GET /api/v1/event-sources" && err == nil && n > 0
	}
	return false
}

// Never forward provider errors verbatim. Even a short error may contain an
// access token, a webhook URL, a recipient or user-controlled message text.
func messageDiagnosticError(raw string) string {
	switch {
	case raw == "":
		return ""
	case strings.Contains(raw, "im:message"), strings.Contains(raw, "messaging permissions"):
		return "message_permission_required"
	case strings.Contains(raw, "limiting message frequency"):
		return "rate_limited"
	case strings.Contains(raw, "App Secret"), strings.Contains(raw, "application token"):
		return "authentication_failed"
	case strings.Contains(raw, "long connection mode"):
		return "connection_mode_required"
	case strings.Contains(raw, "inbound connection failed"):
		return "connection_failed"
	case strings.Contains(raw, "Enable the bot capability"):
		return "bot_disabled"
	case strings.Contains(raw, "original message ID"):
		return "invalid_message"
	case strings.Contains(raw, "restrict messages"):
		return "target_restricted"
	case strings.Contains(raw, "target group"), strings.Contains(raw, "availability scope"):
		return "target_unavailable"
	case strings.Contains(raw, "rejected the message"), strings.Contains(raw, "could not accept the message"):
		return "send_failed"
	case strings.Contains(raw, "no longer has access"):
		return "access_revoked"
	case strings.Contains(raw, "could not process this event"):
		return "delivery_error"
	default:
		return "details_redacted"
	}
}

type diagnosticChannel struct {
	ID              string     `json:"id"`
	Provider        string     `json:"provider"`
	Enabled         bool       `json:"enabled"`
	InboundEnabled  bool       `json:"inboundEnabled"`
	OutboundEnabled bool       `json:"outboundEnabled"`
	EventSourceID   string     `json:"eventSourceId,omitempty"`
	Status          string     `json:"status"`
	Connected       bool       `json:"connected"`
	LastReceivedAt  *time.Time `json:"lastReceivedAt,omitempty"`
	LastSentAt      *time.Time `json:"lastSentAt,omitempty"`
	LastError       string     `json:"lastError,omitempty"`
}

type diagnosticSend struct {
	ChannelID string    `json:"channelId"`
	Op        string    `json:"op"`
	Status    string    `json:"status"`
	CreatedAt time.Time `json:"createdAt"`
	LastError string    `json:"lastError,omitempty"`
}

func (d diagnosticScope) channels(ctx context.Context, tx pgx.Tx, limit int) (any, error) {
	rows, err := tx.Query(ctx, `SELECT id,provider,enabled,inbound_enabled,outbound_enabled,source_id,
 coalesce(nullif(status_summary->>'status',''),'idle'),coalesce((status_summary->>'connected')::bool,false),
 (status_summary->>'lastReceivedAt')::timestamptz,(status_summary->>'lastSentAt')::timestamptz,coalesce(status_summary->>'lastError','')
 FROM aib_channels WHERE scope=$1 AND project_id=$2 AND ($1<>'personal' OR owner_id=$3) AND deleted_at IS NULL
 ORDER BY created_at DESC,id`, d.scope, d.project, d.owner)
	if err != nil {
		return nil, err
	}
	channels, err := pgx.CollectRows(rows, pgx.RowToStructByPos[diagnosticChannel])
	if err != nil {
		return nil, err
	}
	for i := range channels {
		switch channels[i].Status {
		case "idle", "connecting", "connected", "disconnected", "error":
		default:
			channels[i].Status = "unknown"
		}
		channels[i].LastError = messageDiagnosticError(channels[i].LastError)
	}
	rows, err = tx.Query(ctx, `SELECT s.channel_id,s.op,s.status,s.created_at,s.last_error
 FROM aib_channel_sends s JOIN aib_channels c ON c.id=s.channel_id
 WHERE c.scope=$1 AND c.project_id=$2 AND ($1<>'personal' OR c.owner_id=$3) AND c.deleted_at IS NULL
 ORDER BY s.created_at DESC,s.id LIMIT $4`, d.scope, d.project, d.owner, limit)
	if err != nil {
		return nil, err
	}
	sends, err := pgx.CollectRows(rows, pgx.RowToStructByPos[diagnosticSend])
	if err != nil {
		return nil, err
	}
	for i := range sends {
		sends[i].LastError = messageDiagnosticError(sends[i].LastError)
	}
	return map[string]any{"channels": channels, "sends": sends}, nil
}

func (d diagnosticScope) sources(ctx context.Context, tx pgx.Tx) (any, error) {
	type source struct {
		ID          string     `json:"id"`
		Kind        string     `json:"kind"`
		ChannelID   string     `json:"channelId,omitempty"`
		LastEventAt *time.Time `json:"lastEventAt,omitempty"`
	}
	rows, err := tx.Query(ctx, `SELECT s.id,s.kind,s.channel_id,
 (SELECT max(e.created_at) FROM aib_events e WHERE e.source_id=s.id AND e.scope=s.scope AND e.project_id=s.project_id)
 FROM aib_event_sources s WHERE s.scope=$1 AND s.project_id=$2 AND ($1<>'personal' OR s.owner_id=$3)
 AND s.deleted_at IS NULL AND s.origin_kind<>'timer' ORDER BY s.created_at DESC,s.id`, d.scope, d.project, d.owner)
	if err != nil {
		return nil, err
	}
	sources, err := pgx.CollectRows(rows, pgx.RowToStructByPos[source])
	return map[string]any{"sources": sources}, err
}

type diagnosticDelivery struct {
	ID                string     `json:"id"`
	EventID           string     `json:"eventId"`
	SourceID          string     `json:"sourceId"`
	SubscriptionID    string     `json:"subscriptionId,omitempty"`
	RouteID           string     `json:"routeId,omitempty"`
	TargetKind        string     `json:"targetKind"`
	Status            string     `json:"status"`
	Attempts          int        `json:"attempts"`
	Error             string     `json:"error,omitempty"`
	CreatedAt         time.Time  `json:"createdAt"`
	UpdatedAt         time.Time  `json:"updatedAt"`
	FinishedAt        *time.Time `json:"finishedAt,omitempty" db:"-"`
	QuotedReplyStatus string     `json:"quotedReplyStatus,omitempty"`
	QuotedReplyAt     *time.Time `json:"quotedReplyAt,omitempty"`
	QuotedReplyError  string     `json:"quotedReplyError,omitempty"`
}

func (d diagnosticScope) deliveries(ctx context.Context, tx pgx.Tx, q url.Values, limit int) (any, error) {
	// Delivery success is only inbox acceptance. Report a quoted reply separately
	// and only when the send references the original Feishu message on this channel.
	rows, err := tx.Query(ctx, `WITH recent AS (
 SELECT d.id,d.event_id,d.source_id,d.subscription_id,d.route_id,d.target_kind,d.status,d.attempts,d.last_error,
 d.created_at,d.updated_at,d.ingress_app_id,c.id AS channel_id,e.created_at AS received_at,
 CASE WHEN c.provider='feishu' AND e.event_type='im.message.receive_v1' AND d.target_kind IN ('resident_agent','session')
   AND left(e.dedup_key,3)='om_' AND e.dedup_key=e.payload#>>'{ai_builder,quoteReplyTo}' THEN e.dedup_key END AS quote
 FROM aib_event_sources s JOIN aib_event_deliveries d ON d.source_id=s.id
 JOIN aib_events e ON e.id=d.event_id AND e.source_id=s.id AND e.scope=s.scope AND e.project_id=s.project_id
 LEFT JOIN aib_channels c ON c.id=s.channel_id AND c.source_id=s.id AND c.deleted_at IS NULL
  AND c.scope=s.scope AND c.project_id=s.project_id AND (s.scope<>'personal' OR c.owner_id=s.owner_id)
 WHERE s.scope=$1 AND s.project_id=$2 AND ($1<>'personal' OR s.owner_id=$3) AND s.deleted_at IS NULL AND s.origin_kind<>'timer'
  AND ($4='' OR d.event_id=$4) AND ($5='' OR d.source_id=$5) AND ($6='' OR d.subscription_id=$6)
 ORDER BY d.created_at DESC,d.id LIMIT $7
 ), replies AS (
 SELECT DISTINCT ON (r.id) r.id,x.status,x.created_at,x.last_error
 FROM recent r JOIN aib_channel_sends x ON x.channel_id=r.channel_id AND x.op='reply' AND x.conversation_ref=r.quote
  AND x.created_at>=r.received_at AND (r.ingress_app_id='' OR x.provider_app_id=r.ingress_app_id)
 ORDER BY r.id,x.created_at DESC,x.id DESC
 )
 SELECT r.id,r.event_id,r.source_id,coalesce(r.subscription_id,''),r.route_id,r.target_kind,r.status,r.attempts,r.last_error,
 r.created_at,r.updated_at,CASE WHEN r.quote IS NULL THEN '' ELSE coalesce(x.status,'not_recorded') END,
 x.created_at,coalesce(x.last_error,'') FROM recent r LEFT JOIN replies x ON x.id=r.id ORDER BY r.created_at DESC,r.id`,
		d.scope, d.project, d.owner, q.Get("eventId"), q.Get("sourceId"), q.Get("subscriptionId"), limit)
	if err != nil {
		return nil, err
	}
	deliveries, err := pgx.CollectRows(rows, pgx.RowToStructByPos[diagnosticDelivery])
	if err != nil {
		return nil, err
	}
	for i := range deliveries {
		entry := &deliveries[i]
		delivery := (messaging.EventDelivery{Status: entry.Status, UpdatedAt: entry.UpdatedAt}).Wire()
		entry.Status, entry.FinishedAt = delivery.Status, delivery.FinishedAt
		entry.Error = messageDiagnosticError(entry.Error)
		entry.QuotedReplyError = messageDiagnosticError(entry.QuotedReplyError)
	}
	return map[string]any{"deliveries": deliveries}, nil
}
