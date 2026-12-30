package sessions

import (
	"context"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/contract"
	"github.com/yttydcs/forkself/controller/internal/pgutil"
)

func (s *Session) canHibernateOnRestart() bool {
	return s.Status == "idle" && s.NativeSessionID != "" && s.Capabilities.Resume
}

// A message may have been dispatched between the two exit reports. Only the
// Node's running observation proves that a turn actually started.
func (s *Session) canHibernateAfterExit() bool {
	return !s.Hibernated && !s.turnStarted && !s.recoveryAttempt && s.canWakeDelivery() &&
		(s.Status == "idle" && s.WorkIntent == intentWait || s.Status == "running" && s.WorkIntent == intentContinue)
}

// Startup flushes the Node's outbox concurrently with its first heartbeat.
// Only RetireInstance can identify the lost execution after a rebind. Let it
// handle those reports and idle recovery, even if the outbox arrives first.
func (s *Session) deferRestartReport(e contract.IncomingEvent) bool {
	if e.Type != "status" || e.Data["status"] != "interrupted" || e.Text != "" {
		return false
	}
	// Legacy startup emitted only status. Runtime crashes, including on legacy
	// Nodes, carry a timestamp. Neither startup format names an execution.
	startup := e.CreatedAt == "" && len(e.Data) == 1 ||
		len(e.Data) == 2 && e.Data["reason"] == "node_restarted"
	return startup && (s.Hibernated || s.canHibernateOnRestart() || s.canResumeWork() || s.ExecutionEpoch > 1)
}

// RetireInstance handles only work still bound to the old execution identity.
func (r *Repository) RetireInstance(ctx context.Context, old Instance, now time.Time) (contract.CommittedChanges, error) {
	var out contract.CommittedChanges
	err := pgutil.Transact(ctx, r.pool, func(tx pgx.Tx) error {
		var ended, revoked, updated bool
		if err := tx.QueryRow(ctx, `SELECT revoked OR instance_id<>$2,revoked,
			EXISTS(SELECT FROM aib_cp_node_update_jobs WHERE machine_id=$1 AND instance_id=$2 AND status IN ('restarting','succeeded'))
			FROM aib_cp_machines WHERE id=$1 FOR SHARE`,
			old.MachineID, old.InstanceID).Scan(&ended, &revoked, &updated); err != nil {
			return err
		}
		if !ended {
			return nil
		}
		rows, err := tx.Query(ctx, `SELECT id FROM aib_cp_sessions WHERE coalesce(worker_machine_id,machine_id)=$1 AND instance_id=$2
            AND archived_at IS NULL AND status NOT IN ('closed','error','interrupted') AND NOT coalesce((meta->>'hibernated')::boolean,false) ORDER BY id FOR UPDATE`, old.MachineID, old.InstanceID)
		if err != nil {
			return err
		}
		ids, err := pgx.CollectRows(rows, pgx.RowTo[string])
		if err != nil {
			return err
		}
		for _, id := range ids {
			s, err := readSession(ctx, tx, id, false)
			if err != nil {
				return err
			}
			resumeWork := !revoked && s.canResumeWork()
			if resumeWork {
				var err error
				resumeWork, err = restartAllowed(ctx, tx, s)
				if err != nil {
					return err
				}
			}
			if !revoked && (s.canHibernateOnRestart() || resumeWork) {
				if resumeWork {
					// End this execution's usage interval without signaling that the
					// logical turn finished to its watchers.
					if err := finishRunUsage(ctx, tx, s.ID, now); err != nil {
						return err
					}
					s.Status, s.turnStarted, s.recoveryAttempt = "idle", false, true
				}
				s.Hibernated = true
				s.ExecutionEpoch++
				if err := saveSession(ctx, tx, s, now); err != nil {
					return err
				}
				if _, err := tx.Exec(ctx, `UPDATE aib_cp_sessions SET runtime_token_hash=NULL WHERE id=$1`, s.ID); err != nil {
					return err
				}
				if _, err := tx.Exec(ctx, `DELETE FROM aib_cp_session_permissions WHERE session_id=$1`, s.ID); err != nil {
					return err
				}
				if resumeWork {
					if err := r.enqueueRecovery(ctx, tx, s, updated, now); err != nil {
						return err
					}
				}
				out = append(out, sessionChanges(s)...)
			} else {
				changes, err := interrupt(ctx, tx, &s, "node_restarted", "The Node restarted; the previous execution was interrupted.", now)
				if err != nil {
					return err
				}
				out = append(out, changes...)
			}
		}
		// An envelope bound to an old command may have produced side effects.
		// Never move it back to the pending queue. Unbound user input survives.
		if _, err := tx.Exec(ctx, `DELETE FROM aib_cp_session_inbox i USING aib_cp_commands c
			WHERE c.machine_id=$1 AND c.instance_id=$2 AND c.kind='message' AND c.session_id=i.session_id AND i.command_id=c.id`, old.MachineID, old.InstanceID); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE aib_cp_session_inbox i SET command_id=NULL FROM aib_cp_commands c
			WHERE c.machine_id=$1 AND c.instance_id=$2 AND c.kind='steer' AND c.session_id=i.session_id AND i.command_id=c.id AND c.result IS NULL`, old.MachineID, old.InstanceID); err != nil {
			return err
		}
		commands, err := tx.Query(ctx, `UPDATE aib_cp_commands SET retired=true,updated_at=$3 WHERE machine_id=$1 AND instance_id=$2
            AND workspace_id IS NULL AND NOT retired AND result IS NULL RETURNING id`, old.MachineID, old.InstanceID, now)
		if err != nil {
			return err
		}
		retired, err := pgx.CollectRows(commands, pgx.RowTo[string])
		if err != nil {
			return err
		}
		for _, id := range retired {
			out = append(out, contract.Change{Kind: "command", ID: contract.EntityID(id), MachineID: contract.EntityID(old.MachineID)})
		}
		operations, err := tx.Query(ctx, `UPDATE aib_cp_operations SET status='interrupted',updated_at=$3
            WHERE machine_id=$1 AND instance_id=$2 AND status='pending' RETURNING id`, old.MachineID, old.InstanceID, now)
		if err != nil {
			return err
		}
		names, err := pgx.CollectRows(operations, pgx.RowTo[string])
		if err != nil {
			return err
		}
		for _, id := range names {
			out = append(out, contract.Change{Kind: "operation", ID: contract.EntityID(id), MachineID: contract.EntityID(old.MachineID)})
		}
		_, err = tx.Exec(ctx, `UPDATE aib_cp_session_account_switches SET status='interrupted',updated_at=$3
            WHERE machine_id=$1 AND instance_id=$2 AND status='pending'`, old.MachineID, old.InstanceID, now)
		return err
	})
	if err != nil {
		return nil, err
	}
	return out, nil
}

func interrupt(ctx context.Context, tx pgx.Tx, s *Session, reason, message string, now time.Time) (contract.CommittedChanges, error) {
	if s.Hibernated {
		s.Hibernated = false
	}
	if _, err := tx.Exec(ctx, `UPDATE aib_cp_session_account_switches SET status='interrupted',updated_at=$2
        WHERE session_id=$1 AND status='pending'`, s.ID, now); err != nil {
		return nil, err
	}
	s.ExecutionEpoch++
	e := contract.IncomingEvent{EventID: newID("evt_"), Type: "status", Text: message, Data: map[string]any{"status": "interrupted", "reason": reason}}
	// Move away from closing only for this authoritative control-plane event.
	out, err := appendTx(ctx, tx, s, []proposedEvent{{e, digest([]byte(e.EventID))}}, nil, now)
	return out.Changes, err
}

func (r *Repository) StopRevokedMemberTx(ctx context.Context, tx pgx.Tx, project, user string, machines []string, now time.Time) (contract.CommittedChanges, error) {
	if machines == nil {
		machines = []string{}
	}
	refs, err := tx.Query(ctx, `SELECT DISTINCT coalesce(worker_machine_id,machine_id) FROM aib_cp_sessions
        WHERE project_id=$1 AND (owner_id=$2 OR machine_id=ANY($3)) AND status NOT IN ('closed','error','interrupted')
        AND archived_at IS NULL`, project, user, machines)
	if err != nil {
		return nil, err
	}
	targets, err := pgx.CollectRows(refs, pgx.RowTo[string])
	if err != nil {
		return nil, err
	}
	if err := lockMachines(ctx, tx, targets); err != nil {
		return nil, err
	}
	rows, err := tx.Query(ctx, `SELECT id FROM aib_cp_sessions WHERE project_id=$1 AND (owner_id=$2 OR machine_id=ANY($3))
        AND status NOT IN ('closed','error','interrupted') AND archived_at IS NULL ORDER BY id FOR UPDATE`, project, user, machines)
	if err != nil {
		return nil, err
	}
	ids, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		return nil, err
	}
	var out contract.CommittedChanges
	for _, id := range ids {
		s, err := readSession(ctx, tx, id, false)
		if err != nil {
			return nil, err
		}
		prior := s
		changes, err := interrupt(ctx, tx, &s, "authorization_revoked", "The project authorization for this execution was revoked.", now)
		if err != nil {
			return nil, err
		}
		out = append(out, changes...)
		if _, err := tx.Exec(ctx, `UPDATE aib_cp_commands SET retired=true,updated_at=$2 WHERE session_id=$1 AND result IS NULL AND NOT retired`, id, now); err != nil {
			return nil, err
		}
		closeChanges, _, err := queueCloseIfCurrent(ctx, tx, prior, s.ExecutionEpoch, now)
		if err != nil {
			return nil, err
		}
		out = append(out, closeChanges...)
	}
	return out, nil
}

// CloseProjectIdleSessionsTx rejects project deletion when any session is
// actively executing or queued, and queues best-effort close commands for live
// idle sessions before project rows are removed.
func (r *Repository) CloseProjectIdleSessionsTx(ctx context.Context, tx pgx.Tx, project string, now time.Time) (contract.CommittedChanges, error) {
	var active bool
	if err := tx.QueryRow(ctx, `SELECT EXISTS(
		SELECT 1 FROM aib_cp_sessions
		WHERE project_id=$1 AND archived_at IS NULL
		  AND NOT coalesce((meta->>'hibernated')::boolean,false)
		  AND status IN ('opening','running','waiting_permission','closing')
	) OR EXISTS(
		SELECT 1 FROM aib_cp_cluster_session_queue q
		JOIN aib_cp_sessions s ON s.id=q.session_id
		WHERE s.project_id=$1
	) OR EXISTS(
		SELECT 1 FROM aib_cp_commands c
		JOIN aib_cp_sessions s ON s.id=c.session_id
		WHERE s.project_id=$1 AND c.kind IN ('open','message') AND c.result IS NULL AND NOT c.retired
	)`, project).Scan(&active); err != nil {
		return nil, err
	}
	if active {
		return nil, contract.NewProblem(409, "PROJECT_ACTIVE_WORK", "Stop active running sessions in this project before deleting it.")
	}
	refs, err := tx.Query(ctx, `SELECT DISTINCT coalesce(nullif(worker_machine_id,''),machine_id) FROM aib_cp_sessions
		WHERE project_id=$1 AND coalesce(nullif(worker_machine_id,''),machine_id)<>''`, project)
	if err != nil {
		return nil, err
	}
	targets, err := pgx.CollectRows(refs, pgx.RowTo[string])
	if err != nil {
		return nil, err
	}
	if err := lockMachines(ctx, tx, targets); err != nil {
		return nil, err
	}
	rows, err := tx.Query(ctx, `SELECT id FROM aib_cp_sessions WHERE project_id=$1 ORDER BY id FOR UPDATE`, project)
	if err != nil {
		return nil, err
	}
	ids, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		return nil, err
	}
	var out contract.CommittedChanges
	for _, id := range ids {
		s, err := readSession(ctx, tx, id, false)
		if err != nil {
			return nil, err
		}
		if _, err := tx.Exec(ctx, `UPDATE aib_cp_commands SET retired=true,updated_at=$2 WHERE session_id=$1 AND result IS NULL AND NOT retired`, id, now); err != nil {
			return nil, err
		}
		if s.ArchivedAt == nil && !s.Hibernated && s.Status == "idle" {
			closeChanges, _, err := queueCloseIfCurrent(ctx, tx, s, s.ExecutionEpoch, now)
			if err != nil {
				return nil, err
			}
			out = append(out, closeChanges...)
		}
		if len(targets) > 0 {
			if _, err := tx.Exec(ctx, `UPDATE aib_cp_machines SET active_sessions=array_remove(active_sessions,$1)
				WHERE id=ANY($2) AND $1=ANY(active_sessions)`, id, targets); err != nil {
				return nil, err
			}
		}
	}
	return out, nil
}
