package sessions

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/contract"
)

func queueMessageChange(ctx context.Context, tx pgx.Tx, s Session, key, kind string, details map[string]any, now time.Time) error {
	scope := s.ResidentScope
	if scope == "" {
		scope = "personal"
		if s.ProjectID != "" {
			scope = "project"
		}
	}
	if details == nil {
		details = map[string]any{}
	}
	details["key"] = key
	details["kind"] = kind
	details["createdAt"] = now
	if s.AutomationScopes != nil {
		details["allowedScopes"] = *s.AutomationScopes
	}
	_, err := tx.Exec(ctx, `INSERT INTO aib_cp_session_message_outbox(session_id,row_key,project_id,owner_id,title,scope,resident_id,payload)
		VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(session_id,row_key) DO NOTHING`, s.ID, key, s.ProjectID, s.OwnerID, s.Title, scope, s.ResidentID, details)
	return err
}

// The Node reports the native outcome, never the actor. An interrupt can race
// normal completion or have its ACK arrive after idle. Only the correlated
// command in this execution can turn an actual interruption into a user cancel.
func identifyInterruption(ctx context.Context, tx pgx.Tx, s Session, data map[string]any) (bool, error) {
	data["actor"], data["turnOutcome"] = "system", "interrupted"
	if data["status"] == "interrupted" {
		if data["reason"] == nil {
			data["reason"] = "execution_interrupted"
		}
		return true, nil
	}
	if (s.Status != "running" && s.Status != "waiting_permission") || !s.turnStarted {
		return false, nil
	}
	data["reason"] = "harness_interrupted"
	var principal *string
	var matched bool
	interrupt, _ := data["interruptCommandId"].(string)
	err := tx.QueryRow(ctx, `SELECT i.id IS NOT NULL, i.record->>'interruptPrincipal'
		FROM aib_cp_commands m LEFT JOIN aib_cp_commands i ON i.id=$4 AND i.kind='interrupt'
			AND i.session_id=m.session_id AND i.session_epoch=m.session_epoch AND i.ord>m.ord
			AND NOT i.retired AND i.result->>'ok' IS DISTINCT FROM 'false'
		WHERE m.id=$1 AND m.kind IN ('message','steer') AND m.session_id=$2 AND m.session_epoch=$3 AND NOT m.retired
			AND NOT EXISTS (SELECT FROM aib_cp_commands newer WHERE newer.session_id=m.session_id
				AND newer.session_epoch=m.session_epoch AND newer.kind='message' AND NOT newer.retired AND newer.ord>m.ord)`,
		data["turnCommandId"], s.ID, s.ExecutionEpoch, interrupt).Scan(&matched, &principal)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	switch {
	case !matched:
		delete(data, "interruptCommandId")
	case principal == nil:
		data["reason"] = "system_interrupt"
	case *principal == "":
		data["actor"], data["reason"], data["turnOutcome"] = "user", "user_cancel", "canceled"
	default:
		data["actor"], data["reason"], data["actorSessionId"] = "session", "session_interrupt", *principal
	}
	return true, nil
}

func projectMessageEvent(ctx context.Context, tx pgx.Tx, s Session, e contract.IncomingEvent, priorStatus string, priorTurnStarted bool, now time.Time) error {
	switch e.Type {
	case "permission_request":
		if s.Status != "waiting_permission" {
			return nil
		}
		var options []contract.PermissionOption
		for _, raw := range e.Data["options"].([]any) {
			value, ok := raw.(map[string]any)
			if !ok {
				return invalid("Permission options must be objects.")
			}
			id, _ := value["id"].(string)
			name, _ := value["name"].(string)
			kind, _ := value["kind"].(string)
			if !contract.EntityID(id).Valid() || name == "" {
				return invalid("Permission options require a valid ID and name.")
			}
			external := (kind == "allow_once" || kind == "reject_once") &&
				!strings.Contains(strings.ToLower(id), "always") && !strings.HasPrefix(e.Data["requestId"].(string), "devperm_")
			options = append(options, contract.PermissionOption{ID: id, Name: name, Kind: kind, ExternalAllowed: external})
		}
		return queueMessageChange(ctx, tx, s, e.EventID, "permission_open", map[string]any{"requestId": e.Data["requestId"], "title": e.Data["title"],
			"options": options, "details": e.Data["details"], "workCaseId": s.ActiveWorkCaseID}, now)
	case "permission_resolved":
		return queueMessageChange(ctx, tx, s, e.EventID, "permission_resolved", map[string]any{"requestId": e.Data["requestId"], "optionId": e.Data["optionId"], "via": "system"}, now)
	case "status":
		status, _ := e.Data["status"].(string)
		// The timeline retains stale observations (such as an opening idle
		// during a queued prompt), but only applied transitions may notify.
		if s.Status != status {
			return nil
		}
		if terminal(status) && !terminal(priorStatus) {
			if err := queueMessageChange(ctx, tx, s, e.EventID, "session_cancel", map[string]any{"status": status}, now); err != nil {
				return err
			}
			if status == "error" || status == "interrupted" && e.Data["reason"] == "harness_exited" && priorTurnStarted {
				return queueFailedTurn(ctx, tx, s, e.EventID+"_failed", "", now)
			}
		}
		if priorStatus != "running" && !(priorStatus == "waiting_permission" && priorTurnStarted) {
			return nil
		}
		if status == "interrupted" || status == "idle" && e.Data["turnInterrupted"] == true {
			kind, title := "session.turn.interrupted", "Session turn interrupted"
			if e.Data["turnOutcome"] == "canceled" {
				kind, title = "session.turn.canceled", "Session turn canceled"
			}
			details := map[string]any{}
			for _, key := range []string{"actor", "actorSessionId", "reason", "turnCommandId", "interruptCommandId"} {
				if value, ok := e.Data[key]; ok {
					details[key] = value
				}
			}
			return queueMessageChange(ctx, tx, s, e.EventID+"_turn", kind, map[string]any{"title": title, "details": details}, now)
		}
		if status == "idle" {
			if e.Data["turnFailed"] == true {
				return queueTurnOutcome(ctx, tx, s, pendingOutcome{Key: e.EventID, Failed: true}, now)
			}
			completed := map[string]any{"title": "Session turn completed"}
			if priorTurnStarted && s.autoReply && s.ConversationStart > 0 && s.openHarnessQuestion == "" {
				completed["replyStart"], completed["replyEnd"] = s.ConversationStart, s.LastSeq
			}
			return queueTurnOutcome(ctx, tx, s, pendingOutcome{Key: e.EventID, Details: completed}, now)
		}
	}
	return nil
}

type MessageOutboxRow struct {
	Ord                                                     int64
	SessionID, ProjectID, OwnerID, Title, Scope, ResidentID string
	Payload                                                 json.RawMessage
	Watched                                                 bool
}

func (r *Repository) ProjectMessageOutbox(ctx context.Context, tx pgx.Tx, limit int, project func(MessageOutboxRow) error) (int, error) {
	rows, err := tx.Query(ctx, `SELECT ord,session_id,project_id,owner_id,title,scope,resident_id,payload,
		EXISTS(SELECT FROM aib_cp_session_watches w WHERE w.session_id=o.session_id AND (w.record->>'afterOrd')::bigint<o.ord)
		FROM aib_cp_session_message_outbox o ORDER BY ord LIMIT $1 FOR UPDATE OF o SKIP LOCKED`, limit)
	if err != nil {
		return 0, err
	}
	values, err := pgx.CollectRows(rows, pgx.RowToStructByPos[MessageOutboxRow])
	if err != nil {
		return 0, err
	}
	ords := make([]int64, 0, len(values))
	for _, v := range values {
		if err := project(v); err != nil {
			return 0, err
		}
		ords = append(ords, v.Ord)
	}
	if len(ords) == 0 {
		return 0, nil
	}
	result, err := tx.Exec(ctx, `DELETE FROM aib_cp_session_message_outbox WHERE ord=ANY($1)`, ords)
	return int(result.RowsAffected()), err
}
