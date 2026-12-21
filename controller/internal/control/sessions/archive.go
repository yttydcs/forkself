package sessions

import (
	"context"
	"crypto/rand"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/contract"
	"github.com/yttydcs/forkself/controller/internal/pgutil"
)

const (
	MaxArchiveBytes          = 64 << 20
	maxWorkspaceArchiveBytes = 32 << 20
)

// Only the mounted directory outlives the worker. When resuming, a missing
// persistent directory must surface as an error, not a new empty workspace.
func configureSessionArchive(payload map[string]any, mount string) {
	delete(payload, "archiveMode")
	cwd, _ := payload["cwd"].(string)
	if mount == "" || !contract.MachinePathWithin(cwd, mount, false) {
		return
	}
	payload["persistArchive"] = true
	payload["archiveMode"] = "native_only"
	delete(payload, "restoreNativeOnly")
	if resume, _ := payload["resumeSessionId"].(string); resume != "" || payload["restoreArchive"] == true {
		delete(payload, "createDirectory")
	}
}

func (r *Repository) PutArchive(ctx context.Context, node Node, id string, body []byte, now time.Time) (contract.CommittedChanges, error) {
	if len(body) > MaxArchiveBytes {
		return nil, contract.NewProblem(413, "ARCHIVE_TOO_LARGE", "Session archives must be at most 64 MiB.")
	}
	if len(body) < 2 || body[0] != 0x1f || body[1] != 0x8b {
		return nil, invalid("Expected a gzip session archive.")
	}
	nonce := make([]byte, r.archive.NonceSize())
	rand.Read(nonce)
	sealed := r.archive.Seal(nonce, nonce, body, []byte("session-archive:"+id))
	var value Session
	err := pgutil.Transact(ctx, r.pool, func(tx pgx.Tx) error {
		if err := authorizeNode(ctx, tx, node, true); err != nil {
			return err
		}
		s, err := readSession(ctx, tx, id, true)
		if err != nil {
			return err
		}
		if err := checkExecution(s, node.Instance); err != nil {
			return err
		}
		// Record the policy actually dispatched for this execution alongside its
		// ciphertext. The next open may use a different worker or storage mode.
		tag, err := tx.Exec(ctx, `INSERT INTO aib_cp_session_archives(session_id,ciphertext,native_only)
            SELECT $1,$2,native_only FROM (SELECT EXISTS (SELECT 1 FROM aib_cp_commands
                WHERE session_id=$1 AND session_epoch=$3 AND kind='open' AND machine_id=$4 AND instance_id=$5
                  AND record#>>'{command,payload,archiveMode}'='native_only') AS native_only) policy
            WHERE native_only OR $6::boolean
            ON CONFLICT(session_id) DO UPDATE SET ciphertext=excluded.ciphertext,native_only=excluded.native_only`,
			id, sealed, s.ExecutionEpoch, node.MachineID, node.InstanceID, len(body) <= maxWorkspaceArchiveBytes)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return contract.NewProblem(413, "ARCHIVE_TOO_LARGE", "Archives including a workspace must be at most 32 MiB.")
		}
		s.ArchiveUpdatedAt, s.PlatformArchived = &now, true
		value = s
		return saveSession(ctx, tx, s, now)
	})
	if err != nil {
		return nil, err
	}
	return sessionChanges(value), nil
}

func (r *Repository) Archive(ctx context.Context, node Node, id string) ([]byte, error) {
	var sealed []byte
	err := pgx.BeginTxFunc(ctx, r.pool, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly}, func(tx pgx.Tx) error {
		if err := authorizeNode(ctx, tx, node, false); err != nil {
			return err
		}
		s, err := readSession(ctx, tx, id, false)
		if err != nil {
			return err
		}
		if err := checkExecution(s, node.Instance); err != nil {
			return err
		}
		return missingRow(tx.QueryRow(ctx, `SELECT ciphertext FROM aib_cp_session_archives WHERE session_id=$1`, id).Scan(&sealed))
	})
	if err != nil {
		return nil, err
	}
	return r.openArchive(id, sealed)
}

func (r *Repository) openArchive(id string, sealed []byte) ([]byte, error) {
	n := r.archive.NonceSize()
	if len(sealed) < n+r.archive.Overhead() || len(sealed) > MaxArchiveBytes+n+r.archive.Overhead() {
		return nil, contract.NewProblem(500, "ARCHIVE_UNAVAILABLE", "The session archive has an invalid size.")
	}
	raw, err := r.archive.Open(nil, sealed[:n], sealed[n:], []byte("session-archive:"+id))
	if err != nil {
		return nil, contract.NewProblem(500, "ARCHIVE_UNAVAILABLE", "The session archive could not be authenticated.")
	}
	return raw, nil
}

// WorkspaceArchive resolves the archive from the pending command rather than
// accepting a session ID supplied by the Node.
func (r *Repository) WorkspaceArchive(ctx context.Context, node Node, commandID string) ([]byte, error) {
	var id string
	var sealed []byte
	err := pgx.BeginTxFunc(ctx, r.pool, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly}, func(tx pgx.Tx) error {
		if err := authorizeNode(ctx, tx, node, false); err != nil {
			return err
		}
		return missingRow(tx.QueryRow(ctx, `SELECT a.session_id,a.ciphertext FROM aib_cp_commands c
            JOIN aib_cp_workspaces w ON w.id=c.workspace_id AND w.pending_command_id=c.id
            JOIN aib_cp_sessions s ON s.id=c.record#>>'{command,payload,workspaceArchiveSessionId}'
                AND s.workspace_id=w.id AND s.machine_id=w.machine_id AND s.project_id=w.project_id
            JOIN aib_cp_session_archives a ON a.session_id=s.id AND NOT a.native_only
            WHERE c.id=$1 AND c.machine_id=$2 AND c.instance_id=$3 AND c.kind IN ('workspace_prepare','workspace_derive')
                AND c.result IS NULL AND NOT c.retired AND w.needs_rebuild AND NOT w.deleted`,
			commandID, node.MachineID, node.InstanceID).Scan(&id, &sealed))
	})
	if err != nil {
		return nil, err
	}
	return r.openArchive(id, sealed)
}
