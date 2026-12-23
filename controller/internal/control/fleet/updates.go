package fleet

import (
	"context"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/contract"
	"github.com/yttydcs/forkself/controller/internal/pgutil"
)

type NodeUpdateRequest struct {
	MachineID, Version string
	Force              bool
	RequireIdle        bool
	Automatic          bool
}

func (r *Repository) QueueNodeUpdate(ctx context.Context, owner string, q NodeUpdateRequest, now time.Time) (Command, contract.CommittedChanges, error) {
	if !releaseVersion(q.Version) {
		return Command{}, nil, invalid("A safe Node release version is required.")
	}
	var cmd Command
	err := pgutil.Transact(ctx, r.pool, func(tx pgx.Tx) error {
		// Publication/deletion and dispatch take the same release-version lock.
		if err := lockRelease(ctx, tx, q.Version); err != nil {
			return err
		}
		m, err := readOwner(ctx, tx, owner, q.MachineID, now, true)
		if err != nil {
			return err
		}
		if !m.Online || m.ClusterID != "" || !m.SelfUpdate || m.SelfUpdateMode != "binary" {
			return conflict("NODE_UPDATE_UNAVAILABLE", "This online Node does not support binary self-update.")
		}
		if updateInFlight(m.UpdateStatus) {
			return conflict("NODE_UPDATE_PENDING", "A Node update is already in progress.")
		}
		if q.Automatic {
			var failed bool
			if err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT FROM aib_cp_node_update_jobs
                WHERE machine_id=$1 AND release_version=$2 AND status='failed')`, m.ID, q.Version).Scan(&failed); err != nil {
				return err
			}
			if failed || m.Version == q.Version {
				return conflict("NODE_UPDATE_DEFERRED", "This release is installed or an automatic update already failed.")
			}
		}
		if !q.Force {
			if err := checkUpdateWork(ctx, tx, m.instance(), !q.RequireIdle); err != nil {
				return err
			}
		}
		release, err := readRelease(ctx, tx, q.Version)
		if err != nil {
			return err
		}
		a, ok := release.Artifacts[m.OS+"/"+m.Arch]
		if !ok {
			return conflict("NODE_BINARY_MISSING", "The release has no binary for this Node platform.")
		}
		payload := map[string]any{"version": q.Version, "os": m.OS, "arch": m.Arch, "sha256": a.SHA256,
			"size": a.Size, "requireIdle": !q.Force || q.RequireIdle, "force": q.Force}
		if m.SignedSelfUpdate && a.Signature != "" {
			payload["signature"] = a.Signature
		}
		cmd = commandFor(m.instance(), newID("command_"), "self_update", payload, now)
		// Legacy Nodes ignore unknown envelope fields and retain the strict
		// idle check. Only a recovery-aware Node may interrupt a running turn.
		cmd.ResumeAfterUpdate = !q.RequireIdle && !q.Force
		if err := writeCommand(ctx, tx, m.instance(), cmd); err != nil {
			return err
		}
		_, err = tx.Exec(ctx, `INSERT INTO aib_cp_node_update_jobs(command_id,machine_id,instance_id,release_version,status,updated_at)
            VALUES($1,$2,$3,$4,'pending',$5)`, cmd.ID, m.ID, m.InstanceID, q.Version, now)
		if err != nil {
			return err
		}
		return writeUpdateState(ctx, tx, m.ID, "pending", q.Version, "", now)
	})
	if err != nil {
		return Command{}, nil, err
	}
	return cmd, emit(changes(q.MachineID, "command", cmd.ID), q.MachineID, "machine", q.MachineID), nil
}

// checkUpdateWork runs under the machine lock. Every occupied slot must be
// accounted for by a resumable conversation. aib_cp_occupied also includes
// active scripts, pending placement and executions only seen by the Node.
func checkUpdateWork(ctx context.Context, tx pgx.Tx, target Instance, resumeRunning bool) error {
	var safe bool
	err := tx.QueryRow(ctx, `WITH resumable AS (
    SELECT s.id,s.execution_epoch,s.status FROM aib_cp_sessions s
    WHERE s.machine_id=$1 AND s.worker_machine_id IS NULL AND s.instance_id=$2 AND s.archived_at IS NULL
      AND NOT s.meta @> '{"hibernated":true}' AND s.meta#>>'{session,nativeSessionId}'<>''
      AND s.meta @> '{"session":{"capabilities":{"resume":true}}}'
      AND NOT (s.meta->'session' ? 'caseExecution')
      AND NOT s.meta @> '{"session":{"worktreeCleaned":true}}'
      AND NOT s.meta @> '{"session":{"accountFailureHold":true}}'
      AND s.meta#>>'{session,configState}' IS DISTINCT FROM 'unknown'
      AND NOT EXISTS(SELECT FROM aib_cp_session_permissions p WHERE p.session_id=s.id)
      AND (s.status='idle' OR ($3 AND s.status='running' AND NOT s.meta @> '{"recoveryAttempt":true}'
        AND (s.work_case_id='' OR EXISTS(SELECT FROM aib_cp_work_schedule w WHERE w.case_id=s.work_case_id
          AND w.session_id=s.id AND w.project_id=s.project_id AND w.status IN ('open','active','paused')))
        AND s.meta @> '{"turnStarted":true,"workIntent":"continue","session":{"capabilities":{"prompt":true}}}'))
)
SELECT aib_cp_occupied($1)=(SELECT count(*) FROM resumable)
   AND NOT EXISTS(SELECT FROM aib_cp_session_account_switches WHERE machine_id=$1 AND status='pending')
   AND NOT EXISTS(SELECT FROM aib_cp_commands c WHERE c.machine_id=$1 AND c.instance_id=$2
       AND c.result IS NULL AND NOT c.retired AND c.kind NOT IN (
       'inspect','inspect_cancel','workspace_probe','workspace_files','fetch_attachment','workspace_diff','git_diff')
       AND NOT (c.kind='message' AND EXISTS(SELECT FROM resumable s
            WHERE s.id=c.session_id AND s.execution_epoch=c.session_epoch AND s.status='running')))`,
		target.MachineID, target.InstanceID, resumeRunning).Scan(&safe)
	if err != nil {
		return err
	}
	if !safe {
		return conflict("NODE_UPDATE_DEFERRED", "Wait for pending commands, scripts or conversations that cannot safely resume, then retry the Node update.")
	}
	return nil
}

func updateInFlight(status string) bool {
	return status == "pending" || status == "downloading" || status == "restarting"
}

func writeUpdateState(ctx context.Context, tx pgx.Tx, id, status, version, message string, now time.Time) error {
	_, err := tx.Exec(ctx, `UPDATE aib_cp_machines SET updated_at=$5,
        record=jsonb_set(record,'{machine}',record->'machine' ||
            jsonb_build_object('updateStatus',$2::text,'updateTargetVersion',$3::text,'updateError',$4::text)) WHERE id=$1`,
		id, status, version, message, now)
	return err
}

func (r *Repository) NoteDownload(ctx context.Context, node Node, version, platform string, now time.Time) (contract.CommittedChanges, error) {
	changed := false
	err := pgutil.Transact(ctx, r.pool, func(tx pgx.Tx) error {
		m, err := readNode(ctx, tx, node, now, true)
		if err != nil {
			return err
		}
		if m.UpdateStatus != "pending" || m.UpdateTargetVersion != version || m.OS+"/"+m.Arch != platform {
			return nil
		}
		tag, err := tx.Exec(ctx, `UPDATE aib_cp_node_update_jobs SET status='downloading',updated_at=$4
            WHERE machine_id=$1 AND instance_id=$2 AND release_version=$3 AND status='pending'`, m.ID, m.InstanceID, version, now)
		if err != nil || tag.RowsAffected() == 0 {
			return err
		}
		changed = true
		return writeUpdateState(ctx, tx, m.ID, "downloading", version, "", now)
	})
	if err != nil || !changed {
		return nil, err
	}
	return changes(node.MachineID, "machine", node.MachineID), nil
}

func (r *Repository) AcknowledgeNodeUpdate(ctx context.Context, node Node, id string, ack CommandResult, now time.Time) (contract.CommittedChanges, error) {
	err := pgutil.Transact(ctx, r.pool, func(tx pgx.Tx) error {
		m, err := requiredNode(ctx, tx, node, now, true)
		if err != nil {
			return err
		}
		status, message := "restarting", ""
		if !ack.OK {
			status, message = "failed", ack.Error
			if message == "" {
				message = "Node update failed. Check the Node logs before retrying."
			}
		}
		var version string
		err = tx.QueryRow(ctx, `UPDATE aib_cp_node_update_jobs SET status=$4,updated_at=$5
            WHERE command_id=$1 AND machine_id=$2 AND instance_id=$3 AND status IN ('pending','downloading')
            RETURNING release_version`, id, m.ID, m.InstanceID, status, now).Scan(&version)
		if err != nil {
			return ackRow(err)
		}
		if err := finishCommand(ctx, tx, node.Instance, id, "self_update", ack, now); err != nil {
			return err
		}
		return writeUpdateState(ctx, tx, m.ID, status, version, message, now)
	})
	if err != nil {
		return nil, err
	}
	return changes(node.MachineID, "machine", node.MachineID), nil
}

func observeNodeUpdate(ctx context.Context, tx pgx.Tx, m Machine, p NodeReport, now time.Time) (string, error) {
	if m.InstanceID == p.InstanceID || !(updateInFlight(m.UpdateStatus) ||
		m.UpdateStatus == "failed" && p.Version == m.UpdateTargetVersion) {
		return m.UpdateStatus, nil
	}
	status, nodeStatus := "failed", "failed"
	if p.Version == m.UpdateTargetVersion {
		status, nodeStatus = "succeeded", "idle"
	}
	var id string
	err := tx.QueryRow(ctx, `SELECT command_id FROM aib_cp_node_update_jobs WHERE machine_id=$1 AND release_version=$2
        AND instance_id=$3 AND status=$4 ORDER BY updated_at DESC,command_id DESC LIMIT 1`,
		m.ID, m.UpdateTargetVersion, m.InstanceID, m.UpdateStatus).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		return nodeStatus, nil
	}
	if err != nil {
		return "", err
	}
	_, err = tx.Exec(ctx, `UPDATE aib_cp_node_update_jobs SET status=$2,updated_at=$3 WHERE command_id=$1`, id, status, now)
	return nodeStatus, err
}

// ExpireNodeUpdates releases stalled jobs only after both update progress and
// heartbeats have ceased. A live Node may still be installing or retrying its
// receipt. A later startup on the target version reconciles through Heartbeat.
func (r *Repository) ExpireNodeUpdates(ctx context.Context, now time.Time) (contract.CommittedChanges, error) {
	// Allow for the full five-minute download timeout, including a delayed
	// receipt. After the restart receipt only a new instance heartbeat is due.
	const downloadGrace = 10 * time.Minute
	const restartGrace = 2 * time.Minute
	rows, err := r.pool.Query(ctx, `WITH stale AS (
    SELECT j.command_id,j.machine_id,j.status FROM aib_cp_node_update_jobs j
    JOIN aib_cp_machines m ON m.id=j.machine_id AND m.instance_id=j.instance_id
    WHERE NOT m.revoked AND j.status IN ('pending','downloading','restarting')
      AND m.record#>>'{machine,updateStatus}'=j.status AND m.record#>>'{machine,updateTargetVersion}'=j.release_version
      AND greatest(j.updated_at,m.last_seen) < CASE WHEN j.status='restarting' THEN $2::timestamptz ELSE $3::timestamptz END
    ORDER BY m.id LIMIT 256 FOR UPDATE OF m SKIP LOCKED
), failed AS (
    UPDATE aib_cp_node_update_jobs j SET status='failed',updated_at=$1
    FROM stale s WHERE j.command_id=s.command_id AND j.status=s.status
    RETURNING j.command_id,j.machine_id,s.status
), retired AS (
    UPDATE aib_cp_commands c SET retired=true,updated_at=$1 FROM failed f
    WHERE c.id=f.command_id AND c.result IS NULL AND NOT c.retired
)
UPDATE aib_cp_machines m SET updated_at=$1,record=jsonb_set(m.record,'{machine}',m.record->'machine' ||
    jsonb_build_object('updateStatus','failed','updateError',CASE WHEN f.status='restarting'
      THEN 'Node did not reconnect after restart. Check its service and restore the previous binary if needed.'
      ELSE 'Node went offline before confirming the update. Check its service and version before retrying.' END))
FROM failed f WHERE m.id=f.machine_id RETURNING m.id`, now, now.Add(-restartGrace), now.Add(-downloadGrace))
	if err != nil {
		return nil, err
	}
	ids, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		return nil, err
	}
	var out contract.CommittedChanges
	for _, id := range ids {
		out = emit(out, id, "machine", id)
	}
	return out, nil
}

func (r *Repository) ReleaseTargets(ctx context.Context, ids []string, version string, now time.Time) (map[string]string, error) {
	if !releaseVersion(version) {
		return nil, invalid("Choose a valid Node release version.")
	}
	rows, err := pgutil.Executor(ctx, r.pool).Query(ctx, `SELECT id,owner_id FROM aib_cp_machines WHERE ($1::text[] IS NULL
		AND NOT revoked AND cluster_id IS NULL AND last_seen>$2 AND coalesce((record#>>'{machine,selfUpdate}')::boolean,false)
		AND record#>>'{machine,selfUpdateMode}'='binary' AND record#>>'{machine,version}'<>$3) OR id=ANY($1)`, ids, now.Add(-onlineTTL), version)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	result := map[string]string{}
	for rows.Next() {
		var id, owner string
		if err := rows.Scan(&id, &owner); err != nil {
			return nil, err
		}
		result[id] = owner
	}
	return result, rows.Err()
}
