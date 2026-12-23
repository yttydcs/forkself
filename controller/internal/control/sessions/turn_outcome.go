package sessions

import (
	"context"
	"errors"
	"regexp"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/contract"
)

// Only classify an already settled failure. Never use tool output as evidence.
type RuntimeFault struct {
	Category string `json:"category"`
}

var rateCode = regexp.MustCompile(`(?:^429$|\b429\s+too many requests\b|\b(?:http|status|rpc error)[: ]+429\b)`)

func ClassifyFault(message string) RuntimeFault {
	text := strings.ToLower(message)
	has := func(words ...string) bool {
		for _, w := range words {
			if strings.Contains(text, w) {
				return true
			}
		}
		return false
	}
	f := RuntimeFault{Category: "runtime"}
	switch {
	case has("auth_required", "unauthorized", "401 unauthorized", "http 401", "invalid_api_key", "authentication required", "重新认证"):
		f.Category = "authentication"
	case has("credits exhausted", "insufficient_quota", "billing_hard_limit", "余额不足", "credit balance"):
		f.Category = "quota"
	case rateCode.MatchString(text) || has("rate_limit_exceeded", "rate limit", "too many requests", "频率限制", "out of its allowance"):
		f.Category = "rate_limit"
	case has("quota_exhausted", "quota exceeded", "usage limit", "配额"):
		f.Category = "quota"
	case has("connection reset", "connection refused", "timed out", "timeout", "network", "connection error", "dial tcp", "unexpected eof"):
		f.Category = "network"
	case has("harness_exited", "process exited", "exit status", "harness exited", "process disconnected"):
		f.Category = "exit"
	}
	return f
}

func uncertainOrCanceled(message string) bool {
	text := strings.ToLower(strings.TrimSpace(message))
	switch text {
	case "context canceled", "context cancelled", "canceled", "cancelled", "user canceled", "user cancelled":
		return true
	}
	return strings.Contains(text, "outcome is unknown")
}

// A negative receipt may precede a legacy plain idle. A structured account
// rejection belongs to the failover worker until the decision is durable.
func rejectedBeforeIdle(ctx context.Context, tx pgx.Tx, s Session) (failed, account bool, err error) {
	var message string
	err = tx.QueryRow(ctx, `SELECT coalesce(c.result->>'error',''), f.command_id IS NOT NULL
 FROM (SELECT id,kind,result FROM aib_cp_commands WHERE session_id=$1 AND session_epoch=$2
 AND kind IN ('message','open','close','resume','interrupt','steer') AND NOT retired ORDER BY ord DESC LIMIT 1)c
 LEFT JOIN aib_cp_account_failures f ON f.command_id=c.id
 WHERE c.kind='message' AND c.result->>'ok'='false'`, s.ID, s.ExecutionEpoch).Scan(&message, &account)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, false, nil
	}
	return !uncertainOrCanceled(message), account, err
}

func settlePendingOutcome(ctx context.Context, tx pgx.Tx, s *Session, pending pendingOutcome, ack ACK, now time.Time) (contract.CommittedChanges, error) {
	// A modern failed idle has already closed the turn. Its receipt supplies
	// the final diagnostic, so don't synthesize a second status transition.
	if pending.Failed && ack.AccountFailure == nil {
		if !ack.OK && uncertainOrCanceled(ack.Error) {
			return nil, nil
		}
		return nil, queueFailedTurn(ctx, tx, *s, pending.Key, ack.CommandID, now)
	}
	// An idle read no longer exposes the Case occupying the previous slot.
	if ack.OK {
		accepted := *s
		accepted.ActiveWorkCaseID = pending.CaseID
		return nil, queueAcceptedTurn(ctx, tx, accepted, pending.Key, pending.Details, now)
	}
	if s.Status != "idle" || s.ArchivedAt != nil || uncertainOrCanceled(ack.Error) {
		return nil, nil
	}
	current, err := currentRejectedTurn(ctx, tx, *s, ack.CommandID)
	if err != nil || !current {
		return nil, err
	}
	// The delayed ACK belongs to the idle we deferred. Restore only this
	// transition so usage, watches and history agree with a modern failed idle.
	s.ActiveWorkCaseID = pending.CaseID
	s.Status = "running"
	if ack.AccountFailure != nil {
		return nil, nil
	}
	batch, err := prepareEvents(Ingest{Events: []contract.IncomingEvent{failedIdleEvent(s.Hibernated)}})
	if err != nil {
		return nil, err
	}
	out, err := appendTx(ctx, tx, s, batch, nil, now)
	return out.Changes, err
}

func failedIdleEvent(hibernated bool) contract.IncomingEvent {
	data := map[string]any{"status": "idle", "turnFailed": true}
	if hibernated {
		data["hibernated"] = true
	}
	return contract.IncomingEvent{EventID: newID("evt_"), Type: "status", Data: data}
}

type pendingOutcome struct {
	CaseID  string
	Key     string
	Failed  bool
	Details map[string]any
}

// Both plain and failed idle can precede the final diagnostic and ACK.
// Keep only the completion metadata on the matching command until its ACK.
// Both paths hold the session lock, including across process restarts.
func queueTurnOutcome(ctx context.Context, tx pgx.Tx, s Session, pending pendingOutcome, now time.Time) error {
	var id string
	var result *CommandResult
	err := tx.QueryRow(ctx, `SELECT id,result FROM aib_cp_commands WHERE session_id=$1 AND session_epoch=$2
 AND kind IN ('message','open','close','resume') AND NOT retired ORDER BY ord DESC LIMIT 1`, s.ID, s.ExecutionEpoch).Scan(&id, &result)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return err
	}
	if err == nil && result == nil {
		pending.CaseID = s.ActiveWorkCaseID
		tag, err := tx.Exec(ctx, `UPDATE aib_cp_commands SET record=jsonb_set(record,'{pendingOutcome}',$2::jsonb)
 WHERE id=$1 AND kind='message'`, id, pending)
		if err != nil || tag.RowsAffected() > 0 {
			return err
		}
	}
	if pending.Failed {
		return queueFailedTurn(ctx, tx, s, pending.Key, id, now)
	}
	if result != nil && !result.OK {
		return nil
	}
	return queueAcceptedTurn(ctx, tx, s, pending.Key, pending.Details, now)
}

// A successful transport receipt alone does not turn a final failed tool
// into an assignment delivery. Match only the original, uninterrupted turn.
func queueAcceptedTurn(ctx context.Context, tx pgx.Tx, s Session, key string, details map[string]any, now time.Time) error {
	if s.ActiveWorkCaseID != "" && s.LastResultSeq > 0 {
		var toolFailed bool
		err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT FROM aib_cp_session_events result
 JOIN aib_cp_session_events stop ON stop.session_id=result.session_id AND stop.event_id=$3 AND stop.sequence>result.sequence
 JOIN LATERAL(SELECT sequence,event_json FROM aib_cp_session_events WHERE session_id=$1 AND sequence<stop.sequence
 AND event_json->>'type'='user_message' ORDER BY sequence DESC LIMIT 1) sent ON sent.sequence<result.sequence
 AND NOT EXISTS(SELECT FROM aib_cp_session_events prior WHERE prior.session_id=$1
 AND prior.sequence>result.sequence AND prior.sequence<stop.sequence AND prior.event_json->>'type'='status'
 AND prior.event_json#>>'{data,status}' IN ('idle','interrupted','error'))
 WHERE result.session_id=$1 AND result.sequence=$2 AND result.event_json->>'type'='tool_result'
 AND result.event_json#>>'{data,status}'='failed' AND (
 (sent.event_json#>>'{data,source}'='work_case' AND sent.event_json#>>'{data,noticeKind}'='task_assigned')
 OR (sent.event_json->'data' IS NULL AND EXISTS(SELECT FROM aib_cp_session_inbox i
 WHERE i.session_id=$1 AND i.command_id IS NOT NULL AND i.record->>'source'='work_case'
 AND i.record#>>'{attributes,noticeKind}'='task_assigned' AND i.record->>'text'=sent.event_json->>'text'))))`, s.ID, s.LastResultSeq, key).Scan(&toolFailed)
		if err != nil {
			return err
		}
		if toolFailed {
			return queueFailedTurn(ctx, tx, s, key, "", now)
		}
	}
	return queueMessageChange(ctx, tx, s, key, "session.turn.completed", details, now)
}

func queueFailedTurn(ctx context.Context, tx pgx.Tx, s Session, key, commandID string, now time.Time) error {
	var command, signal string
	err := tx.QueryRow(ctx, `SELECT coalesce(c.id,''),coalesce(nullif(concat_ws(' ',nullif(c.result->>'error',''),f.kind),''),
 concat_ws(' ',e.event_json->>'text',e.event_json#>>'{data,reason}'))
 FROM (SELECT 1) seed LEFT JOIN LATERAL (
 SELECT id,result FROM aib_cp_commands WHERE session_id=$1 AND session_epoch=$2
 AND ($4='' OR id=$4) AND kind IN ('message','open','resume') AND NOT retired ORDER BY ord DESC LIMIT 1) c ON true
 LEFT JOIN aib_cp_account_failures f ON f.command_id=c.id
 LEFT JOIN aib_cp_session_events e ON e.session_id=$1 AND e.sequence=$3 AND e.event_json->>'type'='error'
 AND NOT EXISTS(SELECT FROM aib_cp_session_events later WHERE later.session_id=$1 AND later.sequence>$3 AND later.event_json->>'type'='user_message')`, s.ID, s.ExecutionEpoch, s.LastResultSeq, commandID).Scan(&command, &signal)
	if err != nil {
		return err
	}
	return queueMessageChange(ctx, tx, s, key, "session.failed", map[string]any{"title": "Session turn failed", "severity": "error", "fault": ClassifyFault(signal), "faultCommand": command}, now)
}
