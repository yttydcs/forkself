package sessions

import (
	"context"
	"regexp"
	"time"

	"github.com/jackc/pgx/v5"
)

const ResidentWakeTimeout = "resident_wake_timeout"

// Only the Node's pre-prompt load deadline is retryable. In particular a
// timed-out message, tool, permission request or account switch is not.
var nativeLoadTimeout = regexp.MustCompile(`^ACP session/load failed \(startup=[0-9]+ms, initialize=[0-9]+ms, load=[0-9]+ms, updates=[0-9]+, permissions=0\): context deadline exceeded$`)

var residentWakeDelays = [...]time.Duration{15 * time.Second, time.Minute}

// A nil deadline means this batch has exhausted its attempts. Keep the
// resident asleep until a distinct delivery arrives or the owner intervenes.
type residentWake struct {
	Failures int        `json:"failures"`
	RetryAt  *time.Time `json:"retryAt,omitempty"`
}

func (w *residentWake) ready(now time.Time) bool {
	return w == nil || w.RetryAt != nil && !now.Before(*w.RetryAt)
}

func activeResident(ctx context.Context, tx pgx.Tx, s Session) (bool, error) {
	var active bool
	err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT FROM aib_cp_resident_agents
 WHERE id=$1 AND owner_id=$2 AND project_id=$3 AND active_session_id=$4 AND epoch=$5
 AND record->>'enabled'='true' AND record->>'circuitBroken' IS DISTINCT FROM 'true')`,
		s.ResidentID, s.OwnerID, s.ProjectID, s.ID, s.ResidentEpoch).Scan(&active)
	return active, err
}

// Called under the session lock after the failed open receipt is durable in
// this transaction. No message has been dispatched to this execution yet.
func settleResidentWake(ctx context.Context, tx pgx.Tx, s *Session, c Command, ack ACK, now time.Time) (bool, error) {
	if s.ResidentID == "" || !s.canWakeDelivery() || s.turnStarted || s.closeFailed || s.recoveryAttempt || s.CircuitBroken ||
		s.WorkIntent != intentWait || ack.AccountFailure != nil || c.Payload["resumeSessionId"] != s.NativeSessionID || !nativeLoadTimeout.MatchString(ack.Error) {
		return false, nil
	}
	current, err := currentRejectedTurn(ctx, tx, *s, c.ID)
	if err != nil || !current {
		return false, err
	}
	active, err := activeResident(ctx, tx, *s)
	if err != nil || !active {
		return false, err
	}
	var pending bool
	if err = tx.QueryRow(ctx, `SELECT EXISTS (SELECT FROM aib_cp_session_inbox WHERE session_id=$1 AND command_id IS NULL
 AND (record->>'expiresAt' IS NULL OR (record->>'expiresAt')::timestamptz>$2))`, s.ID, now).Scan(&pending); err != nil {
		return false, err
	}
	// No Harness owns this execution, even when its last envelope expired
	// while the Node was opening the thread.
	if _, err := tx.Exec(ctx, "UPDATE aib_cp_sessions SET runtime_token_hash=NULL WHERE id=$1", s.ID); err != nil {
		return false, err
	}
	s.Status, s.Hibernated, s.Error = "idle", true, ack.Error
	if !pending {
		s.residentWake = nil
		return true, nil
	}
	w := &residentWake{Failures: 1}
	if s.residentWake != nil {
		w.Failures += s.residentWake.Failures
	}
	s.residentWake = w
	if w.Failures <= len(residentWakeDelays) {
		deadline := now.UTC().Add(residentWakeDelays[w.Failures-1])
		w.RetryAt = &deadline
		return true, nil
	}
	return true, queueMessageChange(ctx, tx, *s, c.ID, "session.failed", map[string]any{
		"title": "Resident wake retries exhausted", "severity": "error", "fault": RuntimeFault{Category: ResidentWakeTimeout}, "faultCommand": c.ID,
	}, now)
}
