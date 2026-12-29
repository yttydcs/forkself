package sessions

import (
	"context"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/contract"
	"github.com/yttydcs/forkself/controller/internal/pgutil"
)

func (r *Repository) RequestCommand(ctx context.Context, owner, id, kind string, payload map[string]any, now time.Time) (Session, Command, contract.CommittedChanges, error) {
	return r.requestCommand(ctx, owner, id, kind, payload, nil, "", now)
}

// sourceSessionID is the authenticated runtime session, or empty for a user.
func (r *Repository) RequestInterrupt(ctx context.Context, owner, id, sourceSessionID string, now time.Time) (Command, contract.CommittedChanges, error) {
	_, cmd, changes, err := r.requestCommand(ctx, owner, id, "interrupt", nil, nil, sourceSessionID, now)
	return cmd, changes, err
}

type PreparedMessage struct {
	WebDelivery *InboxEntry    `json:"-"`
	Payload     map[string]any `json:"payload"`
	Text        string         `json:"text"`
	EventData   map[string]any `json:"eventData"`
	Devices     []string       `json:"devices,omitempty"`
}

func (r *Repository) RequestMessage(ctx context.Context, owner, id string, in PreparedMessage, now time.Time) (Command, contract.CommittedChanges, error) {
	_, cmd, changes, err := r.requestCommand(ctx, owner, id, "message", in.Payload, &in, "", now)
	return cmd, changes, err
}

func (r *Repository) requestCommand(ctx context.Context, owner, id, kind string, payload map[string]any, message *PreparedMessage, sourceSessionID string, now time.Time) (Session, Command, contract.CommittedChanges, error) {
	var s Session
	var c Command
	var changes contract.CommittedChanges
	archiveOnClose := kind == "archive_idle"
	if archiveOnClose {
		kind = "close"
	}
	err := pgutil.Transact(ctx, r.pool, func(tx pgx.Tx) error {
		initial, err := r.OwnedTx(ctx, tx, owner, id)
		if err != nil {
			return err
		}
		if initial.InstanceID == "" && kind == "close" && !initial.Hibernated && !archiveOnClose {
			s, changes, err = r.CancelClusterOpenTx(ctx, tx, id, now)
			return err
		}
		target := initial.Target()
		instanceErr := lockInstance(ctx, tx, target)
		var problem *contract.Problem
		if instanceErr != nil && (kind != "close" && kind != "interrupt" || !errors.As(instanceErr, &problem) || problem.Code != "INSTANCE_CHANGED") {
			return instanceErr
		}
		s, err = readSession(ctx, tx, id, true)
		if err != nil {
			return err
		}
		if archiveOnClose {
			if instanceErr != nil && !s.Hibernated {
				return conflict("SESSION_ACTIVE", "The execution instance changed. Refresh the session before archiving.")
			}
			if err := checkIdleArchive(ctx, tx, s); err != nil {
				return err
			}
			s.UpdatedAt = now
		}
		if err := checkExecution(s, target); err != nil {
			return err
		}
		if kind == "interrupt" && s.ArchivedAt == nil && s.PendingRecovery() {
			changes, err = cancelPendingRecovery(ctx, tx, &s, sourceSessionID, now)
			return err
		}
		if kind == "interrupt" && s.ArchivedAt == nil && s.residentWake != nil && s.Hibernated && s.Status == "idle" {
			changes, err = interrupt(ctx, tx, &s, "wake_canceled", "Resident wake canceled.", now)
			return err
		}
		if instanceErr != nil && kind != "close" {
			return instanceErr
		}
		localClose := kind == "close" && (instanceErr != nil || s.Hibernated)
		retryClose := kind == "close" && s.Status == "error" && s.closeFailed
		if s.ArchivedAt != nil || terminal(s.Status) && !retryClose || s.Status == "closing" && !localClose {
			return conflict("SESSION_CLOSED", "This session is closed or archived.")
		}
		if retryClose {
			s.closeFailed, s.Error = false, ""
		}
		if localClose {
			if _, err := tx.Exec(ctx, `UPDATE aib_cp_commands SET retired=true,updated_at=$2
				WHERE session_id=$1 AND result IS NULL AND NOT retired`, id, now); err != nil {
				return err
			}
			s.Status, s.Hibernated = "closed", false
			if err := queueWatchStop(ctx, tx, s, newID("evt_"), now); err != nil {
				return err
			}
			if archiveOnClose {
				s.ArchivedAt = &now
			}
			changes = sessionChanges(s)
			return saveSession(ctx, tx, s, now)
		}
		if kind == "message" {
			if s.Hibernated {
				return conflict("SESSION_CHANGED", "The session hibernated during submission. Retry to wake it.")
			}
			if s.Status != "idle" || s.PendingRecovery() {
				return conflict("SESSION_BUSY", "The session is processing a message.")
			}
			// A tail fork could have started after the initial queue check.
			if s.Capabilities.Fork {
				pending, err := pendingTailFork(ctx, tx, s.ID)
				if err != nil {
					return err
				}
				if pending {
					return conflict("SESSION_BUSY", "Wait for the branch to open before retrying this message.")
				}
			}
			if s.WorkerMachineID != "" {
				reclaiming, err := clusterReclaimPending(ctx, tx, s.ID)
				if err != nil {
					return err
				}
				if reclaiming {
					return conflict("SESSION_BUSY", "Wait for the cluster Worker to finish archiving this session.")
				}
			}
		}
		cmd := Command{SessionID: id, Type: kind, Payload: payload}
		if kind == "message" && message != nil && s.canWakeDelivery() {
			cmd.webDelivery = message.WebDelivery
		}
		c, changes, err = r.QueueTx(ctx, tx, target, cmd, now)
		if err != nil {
			return err
		}
		switch kind {
		case "interrupt":
			s.WorkIntent = intentStop
			// Keep authenticated identity off the Node wire. An internal interrupt
			// such as a steer fallback has no interruptPrincipal in its record.
			if _, err := tx.Exec(ctx, `UPDATE aib_cp_commands SET record=record||jsonb_build_object('interruptPrincipal',$2::text) WHERE id=$1`, c.ID, sourceSessionID); err != nil {
				return err
			}
		case "set_auto_approve":
			s.AutoApprove = payload["autoApprove"].(bool)
		case "close":
			if archiveOnClose {
				// Keep the intent on the durable command, outside the Node's strict close payload.
				if _, err := tx.Exec(ctx, `UPDATE aib_cp_commands SET record=record||'{"archiveOnClose":true}'::jsonb WHERE id=$1`, c.ID); err != nil {
					return err
				}
				changes = append(changes, sessionChanges(s)...)
			}
			s.Status = "closing"
			if err := clearDeviceGrants(ctx, tx, id); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx, `UPDATE aib_cp_sessions SET runtime_token_hash=NULL WHERE id=$1`, id); err != nil {
				return err
			}
		case "message":
			s.beginInstruction(false)
			text, _ := payload["text"].(string)
			if message == nil {
				message = &PreparedMessage{Text: text, EventData: map[string]any{"attachments": payload["attachments"]}}
			}
			recorded, err := recordPreparedMessage(ctx, tx, &s, *message, now)
			if err != nil {
				return err
			}
			changes = append(changes, recorded.Changes...)
			return nil
		}
		return saveSession(ctx, tx, s, now)
	})
	if err != nil {
		return Session{}, Command{}, nil, err
	}
	return s, c, changes, nil
}

// The session row is locked against both new messages and inbox delivery.
func checkIdleArchive(ctx context.Context, tx pgx.Tx, s Session) error {
	if s.Status != "idle" || s.ArchivedAt != nil || s.InstanceID == "" && !s.Hibernated {
		return conflict("SESSION_ACTIVE", "Wait for this session to become idle before archiving.")
	}
	if s.ResidentID != "" || s.ResidentScope != "" || s.CaseID != "" || s.CaseExecution != nil {
		return conflict("SESSION_ACTIVE", "End the managed session from its resident or Case before archiving.")
	}
	var pending bool
	if err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT FROM aib_cp_session_inbox WHERE session_id=$1)
		OR EXISTS(SELECT FROM aib_cp_session_permissions WHERE session_id=$1)
		OR EXISTS(SELECT FROM aib_cp_commands WHERE session_id=$1 AND NOT retired AND result IS NULL)
		OR EXISTS(SELECT FROM aib_cp_session_account_switches WHERE session_id=$1 AND status='pending')`, s.ID).Scan(&pending); err != nil {
		return err
	}
	if pending {
		return conflict("SESSION_ACTIVE", "Finish pending actions and process or remove queued messages before archiving.")
	}
	return nil
}
