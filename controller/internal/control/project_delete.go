package control

import (
	"context"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/contract"
	"github.com/yttydcs/forkself/controller/internal/pgutil"
)

func (s *Service) DeleteProjectTx(ctx context.Context, tx pgx.Tx, userID, projectID, confirmName string, now time.Time) error {
	project, err := s.Identity.AuthorizeProjectOwnerTx(ctx, tx, userID, projectID)
	if err != nil {
		return err
	}
	if strings.TrimSpace(confirmName) == "" || strings.TrimSpace(confirmName) != strings.TrimSpace(project.Name) {
		return contract.NewProblem(400, "INVALID_REQUEST", "Enter the exact project name to confirm deletion.")
	}

	var pendingOps bool
	if err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM aib_cp_operations WHERE project_id=$1 AND status='pending')`, projectID).Scan(&pendingOps); err != nil {
		return err
	}
	if pendingOps {
		return contract.NewProblem(409, "PROJECT_ACTIVE_WORK", "Wait for pending operations in this project to finish before deleting it.")
	}

	closeChanges, err := s.Sessions.CloseProjectIdleSessionsTx(ctx, tx, projectID, now)
	if err != nil {
		return err
	}

	if ok, err := tableExistsTx(ctx, tx, "aib_script_runs"); err != nil {
		return err
	} else if ok {
		var activeScripts bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS(
			SELECT 1 FROM aib_script_runs WHERE project_id=$1 AND status IN ('queued','starting','running','canceling')
		)`, projectID).Scan(&activeScripts); err != nil {
			return err
		}
		if activeScripts {
			return contract.NewProblem(409, "PROJECT_ACTIVE_WORK", "Stop running or queued scripts in this project before deleting it.")
		}
	}

	if ok, err := tableExistsTx(ctx, tx, "aib_work_cases"); err != nil {
		return err
	} else if ok {
		var activeWorkCases bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS(
			SELECT 1 FROM aib_work_cases WHERE project_id=$1 AND status NOT IN ('completed','finalized','canceled','cancelled','closed')
		)`, projectID).Scan(&activeWorkCases); err != nil {
			return err
		}
		if activeWorkCases {
			return contract.NewProblem(409, "PROJECT_ACTIVE_WORK", "Finalize or cancel open Cases in this project before deleting it.")
		}
		for _, q := range []string{
			`UPDATE aib_work_tasks SET current_submission_id=NULL, origin_review_id=NULL WHERE case_id IN (SELECT id FROM aib_work_cases WHERE project_id=$1)`,
			`UPDATE aib_work_cases SET parent_case_id=NULL WHERE project_id=$1 AND parent_case_id IS NOT NULL`,
			`DELETE FROM aib_work_notices WHERE case_id IN (SELECT id FROM aib_work_cases WHERE project_id=$1)`,
			`DELETE FROM aib_work_events WHERE case_id IN (SELECT id FROM aib_work_cases WHERE project_id=$1)`,
			`DELETE FROM aib_work_dependencies WHERE case_id IN (SELECT id FROM aib_work_cases WHERE project_id=$1)`,
			`DELETE FROM aib_work_reviews WHERE case_id IN (SELECT id FROM aib_work_cases WHERE project_id=$1)`,
			`DELETE FROM aib_work_submissions WHERE case_id IN (SELECT id FROM aib_work_cases WHERE project_id=$1)`,
			`DELETE FROM aib_work_tasks WHERE case_id IN (SELECT id FROM aib_work_cases WHERE project_id=$1)`,
			`DELETE FROM aib_work_sessions WHERE case_id IN (SELECT id FROM aib_work_cases WHERE project_id=$1)`,
			`DELETE FROM aib_work_cases WHERE project_id=$1`,
		} {
			if _, err := tx.Exec(ctx, q, projectID); err != nil {
				return err
			}
		}
	}

	if ok, err := tableExistsTx(ctx, tx, "aib_cases"); err != nil {
		return err
	} else if ok {
		var activeKernelCases bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS(
			SELECT 1 FROM aib_cases WHERE scope='project' AND scope_id=$1 AND status NOT IN ('completed','succeeded','failed','canceled','cancelled','closed')
		)`, projectID).Scan(&activeKernelCases); err != nil {
			return err
		}
		if activeKernelCases {
			return contract.NewProblem(409, "PROJECT_ACTIVE_WORK", "Stop active automation Cases in this project before deleting it.")
		}
		if hasPlacement, err := tableExistsTx(ctx, tx, "aib_cp_case_placement"); err != nil {
			return err
		} else if hasPlacement {
			if _, err := tx.Exec(ctx, `DELETE FROM aib_cp_case_placement WHERE case_id IN (SELECT id FROM aib_cases WHERE scope='project' AND scope_id=$1)`, projectID); err != nil {
				return err
			}
		}
		for _, q := range []string{
			`DELETE FROM aib_case_inbox WHERE case_id IN (SELECT id FROM aib_cases WHERE scope='project' AND scope_id=$1)`,
			`DELETE FROM aib_case_resource_slots WHERE case_id IN (SELECT id FROM aib_cases WHERE scope='project' AND scope_id=$1)`,
			`DELETE FROM aib_case_effects WHERE case_id IN (SELECT id FROM aib_cases WHERE scope='project' AND scope_id=$1)`,
			`DELETE FROM aib_case_events WHERE case_id IN (SELECT id FROM aib_cases WHERE scope='project' AND scope_id=$1)`,
			`DELETE FROM aib_case_dependencies WHERE case_id IN (SELECT id FROM aib_cases WHERE scope='project' AND scope_id=$1) OR depends_on IN (SELECT id FROM aib_cases WHERE scope='project' AND scope_id=$1)`,
			`UPDATE aib_cases SET parent_case_id=NULL WHERE scope='project' AND scope_id=$1 AND parent_case_id IS NOT NULL`,
			`DELETE FROM aib_cases WHERE scope='project' AND scope_id=$1`,
			`DELETE FROM aib_automation_drafts WHERE scope='project' AND scope_id=$1`,
			`DELETE FROM aib_automation_heads WHERE scope='project' AND scope_id=$1`,
			`UPDATE aib_automation_releases SET rollback_of=NULL WHERE scope='project' AND scope_id=$1 AND rollback_of IS NOT NULL`,
			`DELETE FROM aib_automation_releases WHERE scope='project' AND scope_id=$1`,
			`DELETE FROM aib_protocols WHERE scope='project' AND scope_id=$1`,
			`DELETE FROM aib_agent_profiles WHERE scope='project' AND scope_id=$1`,
		} {
			if _, err := tx.Exec(ctx, q, projectID); err != nil {
				return err
			}
		}
	}

	if ok, err := tableExistsTx(ctx, tx, "aib_scripts"); err != nil {
		return err
	} else if ok {
		for _, q := range []string{
			`DELETE FROM aib_script_run_logs WHERE run_id IN (SELECT id FROM aib_script_runs WHERE project_id=$1 OR script_id IN (SELECT id FROM aib_scripts WHERE project_id=$1))`,
			`DELETE FROM aib_script_runs WHERE project_id=$1 OR script_id IN (SELECT id FROM aib_scripts WHERE project_id=$1)`,
			`DELETE FROM aib_script_versions WHERE script_id IN (SELECT id FROM aib_scripts WHERE project_id=$1)`,
			`DELETE FROM aib_scripts WHERE project_id=$1`,
		} {
			if _, err := tx.Exec(ctx, q, projectID); err != nil {
				return err
			}
		}
	}

	if ok, err := tableExistsTx(ctx, tx, "aib_message_routes"); err != nil {
		return err
	} else if ok {
		for _, q := range []string{
			`DELETE FROM aib_route_case_keys WHERE scope='project' AND scope_id=$1`,
			`DELETE FROM aib_message_timers WHERE project_id=$1`,
			`DELETE FROM aib_interactions WHERE project_id=$1`,
			`DELETE FROM aib_runs WHERE project_id=$1`,
			`DELETE FROM aib_message_routes WHERE project_id=$1`,
			`DELETE FROM aib_event_sources WHERE project_id=$1`,
			`DELETE FROM aib_channel_sends WHERE channel_id IN (SELECT id FROM aib_channels WHERE project_id=$1)`,
			`DELETE FROM aib_channels WHERE project_id=$1`,
		} {
			if _, err := tx.Exec(ctx, q, projectID); err != nil {
				return err
			}
		}
	}

	memberRows, err := tx.Query(ctx, `SELECT user_id FROM aib_cp_project_members WHERE project_id=$1`, projectID)
	if err != nil {
		return err
	}
	members, err := pgx.CollectRows(memberRows, pgx.RowTo[string])
	if err != nil {
		return err
	}

	if _, err := tx.Exec(ctx, `UPDATE aib_cp_commands SET retired=true,updated_at=$2
		WHERE workspace_id IN (SELECT id FROM aib_cp_workspaces WHERE project_id=$1) AND result IS NULL AND NOT retired`, projectID, now); err != nil {
		return err
	}

	for _, q := range []string{
		`DELETE FROM aib_cp_attachment_invites WHERE project_id=$1`,
		`DELETE FROM aib_cp_session_capabilities WHERE project_id=$1`,
		`DELETE FROM aib_cp_session_usage WHERE project_id=$1`,
		`DELETE FROM aib_cp_file_deliveries WHERE project_id=$1`,
		`DELETE FROM aib_cp_file_baselines WHERE project_id=$1`,
		`DELETE FROM aib_cp_session_budgets WHERE scope='project' AND scope_id=$1`,
		`DELETE FROM aib_cp_session_message_outbox WHERE project_id=$1`,
		`DELETE FROM aib_cp_session_shares WHERE project_id=$1`,
		`DELETE FROM aib_cp_sessions WHERE project_id=$1`,
		`DELETE FROM aib_cp_resident_agents WHERE project_id=$1`,
		`DELETE FROM aib_cp_operations WHERE project_id=$1`,
		`DELETE FROM aib_cp_workspaces WHERE project_id=$1`,
		`DELETE FROM aib_cp_logical_workspaces WHERE project_id=$1`,
		`DELETE FROM aib_cp_locations WHERE project_id=$1`,
		`DELETE FROM aib_cp_preview_sessions WHERE project_id=$1`,
		`UPDATE aib_cp_pat_credentials SET record=jsonb_set(record,'{projectIds}',coalesce(record->'projectIds','[]'::jsonb)-$1) WHERE record->'projectIds' ? $1`,
		`DELETE FROM aib_cp_projects WHERE id=$1`,
	} {
		if _, err := tx.Exec(ctx, q, projectID); err != nil {
			return err
		}
	}

	changes := append(closeChanges, contract.Change{Kind: "project", ID: contract.EntityID(projectID)})
	s.publishAfter(ctx, changes)
	pgutil.AfterCommit(ctx, func() {
		for _, member := range members {
			if member != userID {
				s.Stream.RevokeUser(member)
			}
		}
	})
	return nil
}

func tableExistsTx(ctx context.Context, tx pgx.Tx, name string) (bool, error) {
	var ok bool
	err := tx.QueryRow(ctx, `SELECT to_regclass($1) IS NOT NULL`, name).Scan(&ok)
	return ok, err
}
