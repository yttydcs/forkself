package sessions

import (
	"context"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/contract"
)

// The caller holds the session lock. A resolved permission can belong to the
// failed turn, and an interrupt rejected for "no active turn" starts no new work.
func currentRejectedTurn(ctx context.Context, tx pgx.Tx, s Session, commandID string) (bool, error) {
	var current bool
	err := tx.QueryRow(ctx, `SELECT EXISTS (
        SELECT FROM aib_cp_commands c
        WHERE c.id=$1 AND c.session_id=$2 AND c.session_epoch=$3 AND c.machine_id=$4 AND c.instance_id=$5
          AND c.kind IN ('open','message') AND NOT c.retired AND c.result->>'ok'='false'
          AND NOT EXISTS (SELECT FROM aib_cp_commands n WHERE n.session_id=c.session_id AND n.ord>c.ord
            AND NOT n.retired AND (n.kind IN ('open','resume','message','close')
              OR n.kind IN ('permission','permission_reply') AND n.result IS NULL
              OR n.kind IN ('steer','interrupt') AND n.result->>'ok' IS DISTINCT FROM 'false'))
          AND NOT EXISTS (SELECT FROM aib_cp_session_permissions WHERE session_id=c.session_id)
          AND NOT EXISTS (SELECT FROM aib_cp_session_account_switches WHERE session_id=c.session_id AND status='pending')
    )`, commandID, s.ID, s.ExecutionEpoch, s.execution().MachineID, s.InstanceID).Scan(&current)
	return current, err
}

// SettleAccountFailureTx closes only the rejected message turn. Node suppresses
// its error and idle events while the Controller attempts an account switch.
func (r *Repository) SettleAccountFailureTx(ctx context.Context, tx pgx.Tx, commandID string, now time.Time) (contract.CommittedChanges, error) {
	var id, kind string
	var epoch int64
	var target Instance
	err := tx.QueryRow(ctx, `SELECT f.session_id,f.kind,f.execution_epoch,f.machine_id,f.instance_id
        FROM aib_cp_account_failures f JOIN aib_cp_commands c ON c.id=f.command_id
        JOIN aib_cp_machines m ON m.id=f.machine_id AND m.instance_id=f.instance_id AND NOT m.revoked
        WHERE f.command_id=$1 AND f.handled AND c.kind='message' FOR SHARE OF m`, commandID).
		Scan(&id, &kind, &epoch, &target.MachineID, &target.InstanceID)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	s, err := readSession(ctx, tx, id, true)
	if err != nil {
		return nil, err
	}
	if s.execution() != target || s.ExecutionEpoch != epoch {
		return nil, nil
	}
	return settleRejectedMessage(ctx, tx, &s, commandID, kind, "", now)
}

// A pending interrupt or steer can prevent settlement. Recheck its preceding
// message while the ACK still holds the machine and session locks.
func settleAfterRejectedControl(ctx context.Context, tx pgx.Tx, s *Session, controlID string, now time.Time) (contract.CommittedChanges, error) {
	var commandID, kind, message string
	err := tx.QueryRow(ctx, `SELECT c.id,coalesce(f.kind,''),coalesce(c.result->>'error','')
        FROM aib_cp_commands a
        JOIN LATERAL (
          SELECT id,result FROM aib_cp_commands WHERE session_id=a.session_id AND session_id<>'' AND session_epoch=a.session_epoch
            AND kind='message' AND NOT retired AND ord<a.ord ORDER BY ord DESC LIMIT 1
        ) c ON c.result->>'ok'='false'
        LEFT JOIN aib_cp_account_failures f ON f.command_id=c.id
        WHERE a.id=$1 AND (f.command_id IS NULL OR f.handled AND a.session_id=f.session_id AND a.session_epoch=f.execution_epoch
          AND a.machine_id=f.machine_id AND a.instance_id=f.instance_id)`, controlID).Scan(&commandID, &kind, &message)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return settleRejectedMessage(ctx, tx, s, commandID, kind, message, now)
}

func settleRejectedMessage(ctx context.Context, tx pgx.Tx, s *Session, commandID, kind, text string, now time.Time) (contract.CommittedChanges, error) {
	deferredIdle := kind != "" && s.Status == "idle"
	if s.ArchivedAt != nil || s.AccountFailureHold || !deferredIdle && (s.Hibernated || s.Status != "running") {
		return nil, nil
	}
	// Previously persisted Node recovery queues send this exact unknown
	// receipt before the authoritative interruption. It is not a rejection.
	const restartReceipt = "Node restarted during command; outcome is unknown. Native history may be resumed in a new session when supported."
	if kind == "" && (s.turnStarted || text == restartReceipt) {
		return nil, nil
	}
	current, err := currentRejectedTurn(ctx, tx, *s, commandID)
	if err != nil || !current {
		return nil, err
	}
	var pending pendingOutcome
	if deferredIdle {
		// Only a deferred idle belonging to this rejection may be settled.
		// Consume it under the session lock so a later repair cannot reuse it.
		err = tx.QueryRow(ctx, `UPDATE aib_cp_commands c SET record=c.record-'pendingOutcome'
        FROM aib_cp_commands prior WHERE c.id=$1 AND prior.id=c.id AND c.record?'pendingOutcome'
        RETURNING prior.record->'pendingOutcome'`, commandID).Scan(&pending)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, nil
		}
		if err != nil {
			return nil, err
		}
		if !pending.Failed {
			s.ActiveWorkCaseID = pending.CaseID
			s.Status = "running"
		}
	}
	s.AccountFailureHold = kind != ""
	switch kind {
	case "":
		kind = "message_rejected"
		if text == "" {
			text = "消息未能开始执行，请检查会话状态和输入后重试。"
		}
	case "quota_exhausted":
		text = "上游账号配额已耗尽，本轮已停止，排队消息已暂停。配额恢复或切换账号后，请由会话所有者发送新消息恢复。"
	default:
		text = "上游账号需要重新认证，本轮已停止，排队消息已暂停。重新登录或切换账号后，请由会话所有者发送新消息恢复。"
	}
	events := []contract.IncomingEvent{
		{EventID: newID("evt_"), Type: "error", Text: text, Data: map[string]any{"kind": kind, "commandId": commandID}},
	}
	if !pending.Failed {
		sleeping := s.Hibernated
		if !sleeping && kind == "message_rejected" && s.canWakeDelivery() {
			sleeping = text == missingNodeSession
			if !sleeping {
				err := tx.QueryRow(ctx, `SELECT record @> '{"observedHibernation":true}' FROM aib_cp_commands WHERE id=$1`, commandID).Scan(&sleeping)
				if err != nil {
					return nil, err
				}
			}
		}
		events = append(events, failedIdleEvent(sleeping))
	}
	batch, err := prepareEvents(Ingest{Events: events})
	if err != nil {
		return nil, err
	}
	out, err := appendTx(ctx, tx, s, batch, nil, now)
	if err == nil && pending.Failed {
		err = queueFailedTurn(ctx, tx, *s, pending.Key, commandID, now)
	}
	return out.Changes, err
}
