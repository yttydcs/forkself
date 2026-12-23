package app

import (
	"context"
	"errors"
	"regexp"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/capabilities/messaging"
	"github.com/yttydcs/forkself/controller/internal/contract"
	"github.com/yttydcs/forkself/controller/internal/control/sessions"
	"github.com/yttydcs/forkself/controller/internal/pgutil"
)

func (m *messagePorts) currentReplyEvent(ctx context.Context, tx pgx.Tx, s sessions.Session) (string, error) {
	if s.ConversationStart == 0 || (s.Status != "running" && s.Status != "waiting_permission") {
		return "", messagingDenied()
	}
	var event string
	err := tx.QueryRow(ctx, `SELECT d.event_id FROM aib_cp_session_events h
 JOIN aib_cp_session_receipts r ON r.session_id=h.session_id AND r.kind='inbox' AND r.entity_id=h.event_json#>>'{data,envelopeId}'
 JOIN aib_event_deliveries d ON d.id=r.receipt_id AND d.result_ref=r.entity_id
 WHERE h.session_id=$1 AND h.sequence=$2 AND h.event_json->>'type'='user_message' AND h.event_json#>>'{data,source}'='messaging'
 AND NOT EXISTS (SELECT FROM aib_cp_session_events later WHERE later.session_id=$1 AND later.sequence>$2
 AND later.event_json->>'type' IN ('user_message','error'))`, s.ID, s.ConversationStart).Scan(&event)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", messagingDenied()
	}
	return event, err
}

// A final message supersedes streamed deltas. A tool or another speaker
// ends the preceding draft. Never forward a transcript or a partial answer.
func finalConversationText(ctx context.Context, tx pgx.Tx, session string, start, end int64) (string, error) {
	if start <= 0 || end <= start+1 {
		return "", nil
	}
	rows, err := tx.Query(ctx, `SELECT sequence,event_json->>'type',CASE WHEN event_json->>'type' IN ('assistant_delta','assistant_message') THEN left(coalesce(event_json->>'text',''),$4) ELSE '' END,
 coalesce(event_json#>>'{data,phase}',''),coalesce(event_json#>>'{data,status}',''),
 event_json#>>'{data,replay}'='true' IS TRUE OR event_json#>>'{data,replayed}'='true' IS TRUE
 FROM aib_cp_session_events WHERE session_id=$1 AND sequence>$2 AND sequence<=$3 ORDER BY sequence`, session, start, end, messaging.ReplyMaxTextBytes+1)
	if err != nil {
		return "", err
	}
	defer rows.Close()
	var text strings.Builder
	var message, tooLarge bool
	last := start
	for rows.Next() {
		var sequence int64
		var kind, body, phase, status string
		var replay bool
		if err := rows.Scan(&sequence, &kind, &body, &phase, &status, &replay); err != nil {
			return "", err
		}
		if sequence != last+1 || sequence == end && (kind != "status" || status != "idle") {
			return "", nil
		}
		last = sequence
		if replay {
			continue
		}
		switch kind {
		case "user_message", "error":
			return "", nil
		case "tool_call", "tool_result", "permission_request", "permission_resolved":
			text.Reset()
			message, tooLarge = false, false
		case "assistant_message", "assistant_delta":
			if phase != "" && phase != "final_answer" && phase != "final" {
				text.Reset()
				tooLarge = false
				continue
			}
			if message || kind == "assistant_message" {
				text.Reset()
				tooLarge = false
			}
			message = kind == "assistant_message"
			if text.Len()+len(body) > messaging.ReplyMaxTextBytes {
				tooLarge = true
			}
			if !tooLarge {
				text.WriteString(body)
			}
		}
	}
	if err := rows.Err(); err != nil {
		return "", err
	}
	if last != end {
		return "", nil
	}
	if tooLarge {
		return "", contract.NewProblem(413, "REPLY_TOO_LONG", "The final reply exceeds the channel limit.")
	}
	return strings.TrimSpace(text.String()), nil
}

var workspaceLink = regexp.MustCompile(`!?\[([^\[\]\r\n]+)\]\((?i:forkself)://[a-zA-Z0-9_-]+/[a-zA-Z0-9_-]+\)`)

// External plain text has no workspace link resolver. Keep the label without
// exposing a private URI. Media and all remaining text still pass the normal
// outbound checks, including any unsafe content in the label itself.
func conversationReplyText(text string) string {
	return workspaceLink.ReplaceAllStringFunc(text, func(link string) string {
		if strings.HasPrefix(link, "!") {
			return link
		}
		return link[1:strings.IndexByte(link, ']')]
	})
}

func (m *messagePorts) deliverConversationReply(ctx context.Context, d messaging.EventDelivery) (string, bool, error) {
	var send messaging.SessionSend
	var skip string
	err := pgutil.Transact(ctx, m.app.state, func(tx pgx.Tx) error {
		var owner, project, originalStatus string
		var start, end int64
		err := tx.QueryRow(ctx, `SELECT s.owner_id,s.project_id,q.reply_start,q.reply_end,origin.status
 FROM aib_event_deliveries q JOIN aib_cp_sessions s ON s.id=q.target_id
 JOIN aib_cp_session_events h ON h.session_id=s.id AND h.sequence=q.reply_start
 JOIN aib_cp_session_receipts r ON r.session_id=s.id AND r.kind='inbox' AND r.entity_id=h.event_json#>>'{data,envelopeId}'
 JOIN aib_event_deliveries origin ON origin.id=r.receipt_id AND origin.event_id=q.event_id AND origin.ingress_ws_verified
 JOIN aib_message_routes rt ON rt.id=origin.route_id AND rt.delivery_class='conversation' AND rt.enabled AND rt.policy->>'autoReply'='true'
 JOIN aib_route_targets t ON t.id=origin.route_target_id AND t.route_id=rt.id AND t.enabled AND NOT t.paused_auth
 AND ((t.target_id=origin.target_id AND t.target_kind=origin.target_kind) OR
 (origin.target_kind='session' AND origin.target_id=s.id AND t.target_kind='resident_agent' AND t.target_id=s.resident_id))
 WHERE q.id=$1 AND q.status='delivering' AND q.attempts=$2 AND q.target_kind='conversation_reply'
 AND q.target_id=$3 AND q.event_id=$4 AND h.event_json->>'type'='user_message' AND h.event_json#>>'{data,source}'='messaging'
 FOR SHARE OF rt,t`, d.ID, d.Attempts, d.TargetID, d.EventID).Scan(&owner, &project, &start, &end, &originalStatus)
		if errors.Is(err, pgx.ErrNoRows) {
			skip = "Conversation route is no longer active."
			return nil
		}
		if err != nil {
			return err
		}
		if originalStatus == "delivering" {
			return errors.New("inbound delivery is still committing")
		}
		if originalStatus != "succeeded" {
			return messagingDenied()
		}
		s, err := m.app.control.Sessions.LockConfigurationSessionTx(ctx, tx, d.TargetID, owner, project)
		if err != nil {
			return err
		}
		text, err := finalConversationText(ctx, tx, s.ID, start, end)
		if err != nil {
			return err
		}
		if text == "" {
			skip = "No final answer for this conversation turn."
			return nil
		}
		content := messaging.AutomaticReply(conversationReplyText(text))
		send, err = m.reserveSessionReply(ctx, tx, s, d.EventID, strings.TrimPrefix(d.ID, "dlv_"), content)
		return err
	})
	var p *contract.Problem
	if errors.As(err, &p) && p.Code == "MESSAGE_REPLY_CLAIMED" {
		skip = "A reply was already submitted for this message."
	}
	if skip != "" {
		return "", true, m.store.SkipEventDelivery(ctx, d, skip)
	}
	if err != nil {
		return "", false, err
	}
	id, err := m.store.SendReserved(ctx, send)
	return id, false, err
}
