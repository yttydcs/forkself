package sessions

import "context"

// SessionMCPResources authorizes a short-lived read against the pending open
// command. A stale command, session token or another worker cannot fetch it.
func (r *Repository) SessionMCPResources(ctx context.Context, node Node, commandID string) (owner, harness string, ids []string, err error) {
	err = r.pool.QueryRow(ctx, `SELECT s.owner_id, s.harness_id, s.meta->'mcpResourceIds'
		FROM aib_cp_commands c JOIN aib_cp_sessions s ON s.id=c.session_id
		JOIN aib_cp_machines m ON m.id=c.machine_id AND m.instance_id=c.instance_id
		WHERE c.id=$1 AND c.machine_id=$2 AND c.instance_id=$3 AND m.token_hash=$4 AND NOT m.revoked
		  AND c.kind='open' AND NOT c.retired AND c.result IS NULL
		  AND s.machine_id=m.id AND s.worker_machine_id IS NULL AND s.owner_id=m.owner_id
		  AND s.instance_id=c.instance_id AND s.execution_epoch=c.session_epoch
		  AND s.status='opening' AND s.archived_at IS NULL AND s.meta ? 'mcpResourceIds'
		  AND s.harness_id=c.record#>>'{command,payload,harnessId}'
		  AND (s.project_id='' OR EXISTS (SELECT 1 FROM aib_cp_project_members p
		      WHERE p.project_id=s.project_id AND p.user_id=s.owner_id))`,
		commandID, node.MachineID, node.InstanceID, digest([]byte(node.Token))).Scan(&owner, &harness, &ids)
	return owner, harness, ids, missingRow(err)
}
