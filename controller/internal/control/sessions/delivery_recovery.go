package sessions

import (
	"context"
	"time"

	"github.com/jackc/pgx/v5"
)

// This is the Node's exact pre-prompt rejection. Timeouts, restart receipts
// and errors from an already started turn cannot establish non-delivery.
const missingNodeSession = "session is not owned by this Node instance; resume native history in a new supported session"

func (a ACK) lostSession() bool {
	return !a.OK && a.AccountFailure == nil && a.Error == missingNodeSession
}

func (s Session) canWakeDelivery() bool {
	return s.NativeSessionID != "" && s.Capabilities.Resume && s.Capabilities.Prompt &&
		s.WorkerMachineID == "" && s.CaseExecution == nil && s.ArchivedAt == nil &&
		s.ConfigState != "unknown" && !s.WorktreeCleaned && !s.AccountFailureHold
}

// The ACK and the recovery envelope commit together under the session lock.
// Keep the original sender for delivery-time permission and attachment checks.
// A recovery envelope never qualifies as a fresh message for another attempt.
func recoverUndeliveredMessage(ctx context.Context, tx pgx.Tx, s *Session, c Command, now time.Time) (bool, error) {
	current, err := currentRejectedTurn(ctx, tx, *s, c.ID)
	if err != nil || !current {
		return false, err
	}
	var superseded bool
	err = tx.QueryRow(ctx, `SELECT EXISTS (SELECT FROM aib_cp_commands
		WHERE session_id=$1 AND session_epoch=$2 AND ord>(SELECT ord FROM aib_cp_commands WHERE id=$3)
		AND NOT retired AND kind IN ('interrupt','steer','set_auto_approve','reclaim'))`,
		s.ID, s.ExecutionEpoch, c.ID).Scan(&superseded)
	if err != nil || superseded {
		return false, err
	}
	if c.webDelivery != nil {
		entry := *c.webDelivery
		entry.ID, entry.CreatedAt, entry.Kind = newID("inbox_"), c.CreatedAt, recoveryKind
		_, err = tx.Exec(ctx, `INSERT INTO aib_cp_session_inbox(session_id,id,record) VALUES ($1,$2,$3)`, s.ID, entry.ID, entry)
		if err != nil {
			return false, err
		}
	} else {
		tag, err := tx.Exec(ctx, `UPDATE aib_cp_session_inbox SET command_id=NULL,record=record||jsonb_build_object('kind',$3::text)
			WHERE session_id=$1 AND command_id=$2 AND record @> '{"source":"web","kind":"message"}' AND record?'message'`,
			s.ID, c.ID, recoveryKind)
		if err != nil || tag.RowsAffected() == 0 {
			return false, err
		}
	}
	s.Status, s.Hibernated, s.recoveryAttempt = "idle", true, true
	return true, saveSession(ctx, tx, *s, now)
}
