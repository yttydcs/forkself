package sessions

import (
	"context"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/contract"
)

type AuthorizeDeferredOpen func(context.Context, pgx.Tx, Start) error

func deferOpen(err error) bool {
	var problem *contract.Problem
	return errors.As(err, &problem) && (problem.Code == "SESSION_BUDGET" || problem.Code == "NO_CAPACITY" || problem.Code == "ACCOUNT_BUSY" || problem.Code == "NODE_UPDATING")
}

func (r *Repository) dispatchDelegatedOpen(ctx context.Context, tx pgx.Tx, previous Session, target Instance, endpoint string, authorize AuthorizeDeferredOpen, now time.Time) (contract.CommittedChanges, error) {
	if authorize == nil {
		return nil, errors.New("delegated open requires target authorization")
	}
	if err := lockTarget(ctx, tx, previous.MachineID, target); err != nil {
		return nil, err
	}
	s, err := readSession(ctx, tx, previous.ID, true)
	if err != nil {
		return nil, err
	}
	if s.Version != previous.Version || !s.Hibernated || s.Status != "opening" || s.ArchivedAt != nil {
		return nil, nil
	}
	var pending bool
	if err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT FROM aib_cp_inbox_schedule i JOIN aib_cp_sessions s ON s.id=i.session_id
 WHERE i.session_id=$1 AND i.work_id=s.work_case_id AND i.work_id<>'' AND i.reason='')`, s.ID).Scan(&pending); err != nil || !pending {
		return nil, err
	}

	// Rebuild only the runtime delegation fields. No credentials or stale
	// directory grants are copied from the original request.
	payload := map[string]any{"cwd": s.Cwd, "harnessId": s.HarnessID, "projectId": s.ProjectID, "modelId": s.ModelID, "configOptions": s.ConfigOptions, "worktree": s.Worktree, "autoApprove": s.AutoApprove}
	in := Start{ID: s.ID, OwnerID: s.OwnerID, ProjectID: s.ProjectID, MachineID: s.MachineID, WorkspaceID: s.WorkspaceID, HarnessID: s.HarnessID, ParentSessionID: s.ParentSessionID, Details: s.Details, Target: target, OpenPayload: payload}
	if err := authorize(ctx, tx, in); err != nil {
		return nil, err
	}
	if _, err := tx.Exec(ctx, `UPDATE aib_cp_sessions SET instance_id=$2 WHERE id=$1`, s.ID, target.InstanceID); err != nil {
		return nil, err
	}
	s.InstanceID, s.Hibernated = target.InstanceID, false
	if err := saveSession(ctx, tx, s, now); err != nil {
		return nil, err
	}
	command := Command{ID: newID("command_"), MachineID: target.MachineID, SessionID: s.ID, Type: "open", continuation: true, Payload: payload, CreatedAt: now}
	if err := insertCommand(ctx, tx, target, command, s.ExecutionEpoch, now); err != nil {
		return nil, err
	}
	if endpoint != "" {
		if err := r.setRuntimeToken(ctx, tx, s.ID, command.ID, endpoint); err != nil {
			return nil, err
		}
	}
	return append(sessionChanges(s), commandChange(command)...), nil
}
