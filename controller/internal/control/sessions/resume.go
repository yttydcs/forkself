package sessions

import (
	"context"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/contract"
)

type Resume struct {
	SessionID       string
	OwnerID         string
	ExpectedEpoch   int64
	Target          Instance
	OpenPayload     map[string]any
	RuntimeEndpoint string
	inboxVersion    *int64
}

// ResumeTx explicitly rebinds a stopped, resumable execution to the current
// Node and queues its open command without rehydrating event history.
func (r *Repository) ResumeTx(ctx context.Context, tx pgx.Tx, in Resume, now time.Time) (Session, contract.CommittedChanges, error) {
	if err := lockInstance(ctx, tx, in.Target); err != nil {
		return Session{}, nil, err
	}
	s, err := readSession(ctx, tx, in.SessionID, true)
	if err != nil {
		return Session{}, nil, err
	}
	if s.OwnerID != in.OwnerID {
		return Session{}, nil, missing()
	}
	// An owner can explicitly reopen a terminal session. An inbox poll
	// selected before a concurrent close or pause must never do so.
	if in.inboxVersion != nil && (s.Version != *in.inboxVersion || s.Status != "idle" || !s.Hibernated || s.AccountFailureHold) {
		return s, nil, nil
	}
	if s.ExecutionEpoch != in.ExpectedEpoch {
		return Session{}, nil, instanceChanged()
	}
	if !terminal(s.Status) && !s.Hibernated || s.ArchivedAt != nil || s.NativeSessionID == "" || !s.Capabilities.Resume {
		return Session{}, nil, conflict("SESSION_NOT_RESUMABLE", "This execution is not eligible for resume.")
	}
	if err := lockTarget(ctx, tx, s.MachineID, in.Target); err != nil {
		return Session{}, nil, err
	}
	worker := ""
	if s.MachineID != in.Target.MachineID {
		worker = in.Target.MachineID
	}
	if _, err := tx.Exec(ctx, `UPDATE aib_cp_sessions SET instance_id=$2,worker_machine_id=nullif($3,''),runtime_token_hash=NULL
        WHERE id=$1`, s.ID, in.Target.InstanceID, worker); err != nil {
		return Session{}, nil, err
	}
	if _, err := tx.Exec(ctx, `UPDATE aib_cp_commands SET retired=true,updated_at=$2 WHERE session_id=$1 AND result IS NULL AND NOT retired`,
		s.ID, now); err != nil {
		return Session{}, nil, err
	}
	s.WorkerMachineID, s.InstanceID, s.Status, s.Hibernated = worker, in.Target.InstanceID, "opening", false
	s.ExecutionEpoch++
	s.NeedsArchiveRestore = s.PlatformArchived
	s.Error = ""
	if err := saveSession(ctx, tx, s, now); err != nil {
		return Session{}, nil, err
	}
	payload := make(map[string]any, len(in.OpenPayload)+1)
	for k, v := range in.OpenPayload {
		payload[k] = v
	}
	payload["resumeSessionId"] = s.NativeSessionID
	cmd := Command{ID: newID("command_"), MachineID: in.Target.MachineID, SessionID: s.ID, Type: "open", Payload: payload, CreatedAt: now}
	if err := insertCommand(ctx, tx, in.Target, cmd, s.ExecutionEpoch, now); err != nil {
		return Session{}, nil, err
	}
	if in.RuntimeEndpoint != "" {
		if err := r.setRuntimeToken(ctx, tx, s.ID, cmd.ID, in.RuntimeEndpoint); err != nil {
			return Session{}, nil, err
		}
	}
	return s, append(sessionChanges(s), commandChange(cmd)...), nil
}

// ReopenStandaloneTx accepts a new owner instruction and opens the original
// native thread atomically. Inbox delivery waits until the session is ready.
func (r *Repository) ReopenStandaloneTx(ctx context.Context, tx pgx.Tx, previous Session, target Instance, endpoint, receipt string, in InboxEntry, now time.Time, authorize AuthorizeDeferredOpen) (InboxEntry, contract.CommittedChanges, error) {
	if in.Source != "web" || in.Kind != "message" || len(in.Message) == 0 || in.SenderShareID != "" || in.SenderUserID != previous.OwnerID {
		return InboxEntry{}, nil, contract.NewProblem(403, "SESSION_OWNER_REQUIRED", "Only the owner can resume a stopped conversation.")
	}
	if authorize == nil || previous.MachineID != target.MachineID || previous.WorkerMachineID != "" || !terminal(previous.Status) ||
		previous.ArchivedAt != nil || previous.CaseExecution != nil || previous.closeFailed || previous.WorktreeCleaned ||
		previous.NativeSessionID == "" || !previous.Capabilities.Resume || !previous.Capabilities.Prompt || previous.ConfigState == "unknown" {
		return InboxEntry{}, nil, conflict("SESSION_NOT_RESUMABLE", "This execution cannot resume its native history.")
	}
	if err := lockTarget(ctx, tx, previous.MachineID, target); err != nil {
		return InboxEntry{}, nil, err
	}
	payload, err := authorizedResumePayload(ctx, tx, previous, target, authorize)
	if err != nil {
		return InboxEntry{}, nil, err
	}
	entry, queued, err := r.enqueueInboxTx(ctx, tx, previous.ID, receipt, in, now, &previous)
	if err != nil || len(queued) == 0 {
		return entry, nil, err
	}
	var closing bool
	if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT FROM aib_cp_commands WHERE session_id=$1 AND kind='close' AND NOT retired AND result IS NULL)`, previous.ID).Scan(&closing); err != nil {
		return InboxEntry{}, nil, err
	}
	if closing {
		return InboxEntry{}, nil, conflict("SESSION_BUSY", "Wait for the close command to complete before resuming.")
	}
	_, changes, err := r.ResumeTx(ctx, tx, Resume{SessionID: previous.ID, OwnerID: previous.OwnerID,
		ExpectedEpoch: previous.ExecutionEpoch, Target: target, OpenPayload: payload, RuntimeEndpoint: endpoint}, now)
	return entry, changes, err
}

func authorizedResumePayload(ctx context.Context, tx pgx.Tx, previous Session, target Instance, authorize AuthorizeDeferredOpen) (map[string]any, error) {
	if authorize == nil {
		return nil, conflict("SESSION_NOT_RESUMABLE", "No authorization check is available for this restart.")
	}
	if previous.ResidentID != "" {
		a, err := readResident(ctx, tx, previous.ResidentID, true)
		if err != nil {
			return nil, err
		}
		if a.ActiveSessionID != previous.ID || a.Epoch != previous.ResidentEpoch || !a.Details.Enabled || a.OwnerID != previous.OwnerID {
			return nil, conflict("SESSION_NOT_RESUMABLE", "The resident no longer uses this conversation.")
		}
	}
	payload, err := resumeOpenPayloadTx(ctx, tx, previous)
	if err != nil {
		return nil, err
	}
	start := Start{ID: previous.ID, OwnerID: previous.OwnerID, ProjectID: previous.ProjectID, WorkspaceID: previous.WorkspaceID,
		MachineID: previous.MachineID, ParentSessionID: previous.ParentSessionID, HarnessID: previous.HarnessID, Target: target, Details: previous.Details, OpenPayload: payload}
	if previous.Worktree {
		if previous.WorktreeSourceCwd == "" || previous.WorktreeBranch == "" || previous.Cwd != previous.ExpectedWorktreePath {
			return nil, conflict("SESSION_NOT_RESUMABLE", "The original worktree is unavailable.")
		}
		start.Details.Cwd = previous.WorktreeSourceCwd
	}
	if err := authorize(ctx, tx, start); err != nil {
		return nil, err
	}
	if previous.Worktree && payload["projectId"] != nil {
		// Authorize the source workspace, then reopen its verified worktree in place.
		payload["scopeCwd"] = previous.Cwd
	}
	return payload, nil
}
