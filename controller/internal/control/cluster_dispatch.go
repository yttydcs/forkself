package control

import (
	"context"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/contract"
	"github.com/yttydcs/forkself/controller/internal/control/fleet"
	"github.com/yttydcs/forkself/controller/internal/control/sessions"
	"github.com/yttydcs/forkself/controller/internal/control/workspaces"
	"github.com/yttydcs/forkself/controller/internal/pgutil"
)

type PrepareClusterAccount func(context.Context, pgx.Tx, sessions.ClusterOpen, fleet.Machine, time.Time) (bool, error)

func (s *Service) DispatchClusterSessions(ctx context.Context, prepare PrepareClusterAccount, now time.Time) error {
	rows, err := s.pool.Query(ctx, `SELECT session_id,cluster_id,owner_id,project_id,workspace_id,harness_id,cwd
        FROM (`+fleet.DispatchableClusterOpens+`) q ORDER BY priority,queued_at,session_id LIMIT 32`)
	if err != nil {
		return err
	}
	work, err := pgx.CollectRows(rows, pgx.RowToStructByPos[sessions.ClusterOpen])
	if err != nil {
		return err
	}
	var failures error
	for _, w := range work {
		err := pgutil.WithTransaction(ctx, s.pool, func(ctx context.Context, tx pgx.Tx) error {
			if w.ProjectID != "" {
				var role string
				err := tx.QueryRow(ctx, `SELECT role FROM aib_cp_project_members WHERE project_id=$1 AND user_id=$2 FOR SHARE`, w.ProjectID, w.OwnerID).Scan(&role)
				if errors.Is(err, pgx.ErrNoRows) || err == nil && role == "viewer" {
					return s.cancelClusterOpen(ctx, tx, w.SessionID, now)
				}
				if err != nil {
					return err
				}
			}
			var revoked bool
			if err := tx.QueryRow(ctx, `SELECT revoked FROM aib_cp_machines WHERE id=$1 FOR SHARE`, w.ClusterID).Scan(&revoked); err != nil {
				return err
			}
			if revoked {
				return s.cancelClusterOpen(ctx, tx, w.SessionID, now)
			}
			worker, err := s.Fleet.LockClusterWorker(ctx, tx, w.ClusterID, w.HarnessID, w.WorkspaceID, w.Cwd, now)
			if err != nil || worker.ID == "" {
				return err
			}
			if w.WorkspaceID != "" {
				var ready bool
				err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM aib_cp_workspaces WHERE id=$1 AND machine_id=$2
                    AND project_id=$3 AND NOT deleted AND status='ready' AND NOT needs_rebuild AND pending_command_id IS NULL)`,
					w.WorkspaceID, w.ClusterID, w.ProjectID).Scan(&ready)
				if err != nil || !ready {
					return err
				}
			}
			ready, err := prepare(ctx, tx, w, worker, now)
			if err != nil || !ready {
				return err
			}
			changes, err := s.Sessions.DispatchClusterOpenTx(ctx, tx, w, sessions.Instance{MachineID: worker.ID, InstanceID: worker.InstanceID}, s.bindClusterWorkspace, now)
			if err == nil {
				s.publishAfter(ctx, changes)
			}
			return err
		})
		// A competing worker may have taken the last slot. Let the transaction
		// roll back before treating the queued open as deferred.
		var problem *contract.Problem
		if errors.As(err, &problem) && problem.Code == "SESSION_BUDGET" {
			continue
		}
		failures = errors.Join(failures, err)
	}
	return failures
}

func (s *Service) bindClusterWorkspace(ctx context.Context, tx pgx.Tx, session sessions.Session, target sessions.Instance, payload map[string]any) error {
	w, ephemeral, err := s.Workspaces.BindClusterReplicaTx(ctx, tx, session.WorkspaceID, session.ProjectID, session.MachineID,
		workspaces.Node{MachineID: target.MachineID, InstanceID: target.InstanceID})
	if err != nil {
		return err
	}
	if err := applyClusterWorkspace(session, w.Workspace, ephemeral, payload); err != nil {
		return err
	}
	if w.AutoDirectory && !session.Worktree {
		payload["createDirectory"] = true
	}
	if session.NeedsArchiveRestore && !session.Worktree && ephemeral {
		payload["restoreNativeOnly"] = true
	}
	return nil
}

func (s *Service) cancelClusterOpen(ctx context.Context, tx pgx.Tx, id string, now time.Time) error {
	_, changes, err := s.Sessions.CancelClusterOpenTx(ctx, tx, id, now)
	var p *contract.Problem
	if errors.As(err, &p) && p.Code == "SESSION_CHANGED" {
		return nil
	}
	if err == nil {
		s.publishAfter(ctx, changes)
	}
	return err
}

// A PVC worktree is created once, then reopened in place. The workspace
// descriptor describes the execution directory, while scopeCwd authorizes
// the directory the worker must enter before it creates a new worktree.
func applyClusterWorkspace(s sessions.Session, w workspaces.Workspace, ephemeral bool, payload map[string]any) error {
	scope := w.Path
	if !ephemeral && s.Worktree {
		expected, valid := contract.MachinePath(s.ExpectedWorktreePath, false)
		cwd, ok := contract.MachinePath(s.Cwd, false)
		if !valid || !ok || s.WorktreeSourceCwd != w.Path || (s.Cwd != w.Path && cwd != expected) {
			return contract.NewProblem(409, "WORKSPACE_CHANGED", "Verify the original workspace and its assigned worktree before reopening this session.")
		}
		w.Path = expected
		if cwd == expected {
			scope = s.Cwd
			delete(payload, "worktree")
			delete(payload, "archiveWorktreeSource")
			delete(payload, "locationMode")
		}
	}
	payload["workspace"] = w
	if s.ProjectID != "" {
		payload["scopeCwd"] = scope
	}
	return nil
}
