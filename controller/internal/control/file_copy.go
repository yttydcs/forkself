package control

import (
	"context"
	"crypto/cipher"
	"errors"
	"fmt"
	"io"
	"slices"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/capabilities/storage"
	"github.com/yttydcs/forkself/controller/internal/contract"
	"github.com/yttydcs/forkself/controller/internal/control/sessions"
	"github.com/yttydcs/forkself/controller/internal/control/workspaces"
)

// Resolve a physical directory and pin the relay to the enrolled Node instance.
// An isolated session worktree must never silently transfer its parent's files.
func ResolveFileReplica(ctx context.Context, tx pgx.Tx, w workspaces.Record, source *sessions.Session) (FileReplica, error) {
	r := FileReplica{ID: w.ID, Endpoint: storage.WorkspaceEndpoint{Machine: w.MachineID, Base: w.Path}}
	if w.Status != "ready" || w.NeedsRebuild || w.PendingCommandID != "" {
		return r, contract.NewProblem(409, "WORKSPACE_BUSY", "Choose a ready workspace with no operations in progress.")
	}
	if w.WorkerMachineID != "" {
		r.Endpoint.Machine = w.WorkerMachineID
	} else if source != nil && source.WorkerMachineID != "" {
		r.Endpoint.Machine = source.WorkerMachineID
	} else if source == nil {
		// A PVC-backed workspace can be shared by multiple workers. Use only
		// a live session already mounting this exact replica, never a random pod.
		var worker string
		err := tx.QueryRow(ctx, `SELECT s.worker_machine_id FROM aib_cp_sessions s
			JOIN aib_cp_machines m ON m.id=s.worker_machine_id AND m.instance_id=s.instance_id AND NOT m.revoked
			JOIN aib_cp_machines c ON c.id=m.cluster_id AND c.record#>>'{machine,clusterConfig,workspaceStorage}'='pvc'
			WHERE s.workspace_id=$1 AND s.machine_id=$2 AND m.cluster_id=$2 AND s.archived_at IS NULL
			AND s.status IN ('idle','running','waiting_permission') ORDER BY s.updated_at DESC,s.id LIMIT 1`, w.ID, w.MachineID).Scan(&worker)
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return r, err
		}
		if worker != "" {
			r.Endpoint.Machine = worker
		}
	}
	var osName string
	var exchange bool
	err := tx.QueryRow(ctx, `SELECT m.instance_id,coalesce(m.record#>>'{machine,os}',''),
    coalesce(m.record#>>'{machine,workspaceExchange}'='true',false) FROM aib_cp_machines m
    JOIN aib_cp_workspaces w ON (m.id=w.machine_id OR m.cluster_id=w.machine_id)
    WHERE w.id=$1 AND w.project_id=$2 AND w.machine_id=$3 AND w.version=$4 AND w.path=$5 AND NOT w.deleted AND m.id=$6 AND NOT m.revoked
    AND (w.worker_machine_id IS NULL OR w.worker_machine_id=m.id)`, w.ID, w.ProjectID, w.MachineID, w.Version, w.Path, r.Endpoint.Machine).Scan(&r.Endpoint.Instance, &osName, &exchange)
	if errors.Is(err, pgx.ErrNoRows) {
		return r, contract.NewProblem(409, "WORKSPACE_CHANGED", "Refresh the workspace and machine before transferring files.")
	}
	if err != nil {
		return r, err
	}
	if r.Endpoint.Instance == "" || w.WorkerInstanceID != "" && w.WorkerInstanceID != r.Endpoint.Instance {
		return r, storage.StorageNodeOffline()
	}
	if !exchange {
		return r, contract.NewProblem(409, "NODE_UPDATE_REQUIRED", "Update the workspace Node before comparing or transferring files.")
	}
	r.Windows = osName == "windows"
	if source != nil {
		if source.WorkspaceID != w.ID || source.MachineID != w.MachineID || source.ProjectID != w.ProjectID || source.InstanceID != r.Endpoint.Instance {
			return r, invalidFiles("The source session does not match the live workspace.")
		}
		if source.Worktree {
			if source.WorktreeCleaned || source.WorktreeBranch == "" || source.ExpectedWorktreePath == "" {
				return r, invalidFiles("The session worktree is not ready.")
			}
			r.ID = "worktree:" + source.ID
			r.Endpoint.Base = source.ExpectedWorktreePath
		}
		if !contract.MachinePathWithin(r.Endpoint.Base, source.Cwd, r.Windows) || !contract.MachinePathWithin(source.Cwd, r.Endpoint.Base, r.Windows) {
			return r, invalidFiles("The session directory does not match its workspace.")
		}
	}
	return r, nil
}

type FileExchange struct {
	Relay     WorkspaceRelay
	Tx        pgx.Tx
	Source    sessions.Session
	ReadAsset func(context.Context, string) ([]byte, error)
	Cipher    cipher.AEAD
}

func (x FileExchange) manifest(ctx context.Context, r FileReplica, selection string) ([]storage.WorkspaceFile, int, error) {
	var entries []storage.WorkspaceFile
	var skipped int
	var err error
	if r.Delivery != "" {
		entries, err = x.deliveryManifest(ctx, r.Delivery, selection)
	} else {
		entries, skipped, err = x.Relay.Manifest(ctx, r.Endpoint, selection)
	}
	if err != nil {
		return nil, 0, err
	}
	if err = validateManifest(entries, selection); err != nil {
		return nil, 0, err
	}
	if entries == nil {
		entries = []storage.WorkspaceFile{}
	}
	slices.SortFunc(entries, func(a, b storage.WorkspaceFile) int { return strings.Compare(a.Path, b.Path) })
	return entries, skipped, nil
}

func filePage[T any](all []T, in FileRequest) []T {
	start := min(in.Offset, len(all))
	return all[start:min(start+in.Limit, len(all))]
}

func (x FileExchange) List(ctx context.Context, r FileReplica, in FileRequest) (any, error) {
	entries, skipped, err := x.manifest(ctx, r, in.Path)
	if err != nil {
		return nil, err
	}
	return map[string]any{"entries": filePage(entries, in), "total": len(entries), "offset": in.Offset, "excluded": skipped}, nil
}

func (x FileExchange) read(ctx context.Context, from FileReplica, f storage.WorkspaceFile) (io.ReadCloser, error) {
	if from.Delivery != "" {
		return x.readDelivery(ctx, from.Delivery, f)
	}
	return x.Relay.ReadWorkspace(ctx, from.Endpoint, f)
}

func (x FileExchange) copyFile(ctx context.Context, from, to FileReplica, f storage.WorkspaceFile, expected string) error {
	r, err := x.read(ctx, from, f)
	if err != nil {
		return err
	}
	defer r.Close()
	return x.Relay.WriteWorkspace(ctx, to.Endpoint, f, expected, r)
}

func (x FileExchange) Compare(ctx context.Context, action string, in FileRequest, a, b FileReplica) (any, error) {
	if a.ID == b.ID && b.Delivery == "" {
		return nil, invalidFiles("Select a different workspace copy.")
	}
	first, second := min(a.ID, b.ID), max(a.ID, b.ID)
	project := x.Source.ProjectID
	if action != "diff" {
		// Serialize opposing transfers before taking either manifest.
		if _, err := x.Tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtextextended('file-copy:'||$1,0))`, project+":"+first+":"+second); err != nil {
			return nil, err
		}
	}
	local, lskip, err := x.manifest(ctx, a, in.Path)
	if err != nil {
		return nil, err
	}
	remote, rskip, err := x.manifest(ctx, b, in.Path)
	if err != nil {
		return nil, err
	}
	if in.ExpectedSHA256 != "" && (len(local) != 1 || len(remote) != 1 || local[0].Path != in.Path || remote[0].Path != in.Path) {
		return nil, invalidFiles("The expected hash is valid only for an existing single file on both sides.")
	}
	paths := make([]string, 0, len(local)+len(remote))
	for _, files := range [][]storage.WorkspaceFile{local, remote} {
		for _, f := range files {
			paths = append(paths, f.Path)
		}
	}
	base := map[string]string{}
	rows, err := x.Tx.Query(ctx, `SELECT path,sha256 FROM aib_cp_file_baselines WHERE project_id=$1 AND replica_a=$2 AND replica_b=$3 AND path=ANY($4)`, project, first, second, paths)
	if err != nil {
		return nil, err
	}
	var p, sha string
	if _, err = pgx.ForEachRow(rows, []any{&p, &sha}, func() error { base[p] = sha; return nil }); err != nil {
		return nil, err
	}
	entries, summary, err := compareFiles(local, remote, base, a.Windows || b.Windows)
	if err != nil {
		return nil, err
	}
	if action != "diff" {
		confirmed := map[string]string{}
		for i := range entries {
			d := &entries[i]
			source, target, from, to := d.Local, d.Remote, a, b
			safe := d.Status == "localOnly" || d.Status == "localChanged"
			if action == "pull" {
				source, target, from, to = d.Remote, d.Local, b, a
				safe = d.Status == "remoteOnly" || d.Status == "remoteChanged"
			}
			old := ""
			if target != nil {
				old = target.SHA256
			}
			if in.ExpectedSHA256 != "" {
				if old != strings.ToLower(in.ExpectedSHA256) {
					return nil, contract.NewProblem(409, "FILE_CHANGED", "The destination hash changed. Compare again.")
				}
				safe = true
			}
			if d.Status == "equal" {
				if base[d.Path] != old {
					confirmed[d.Path] = old
				}
				continue
			}
			if !safe {
				if source != nil || d.Status == "conflict" {
					summary.Skipped++
					d.Skipped = true
				}
				continue
			}
			if err = x.copyFile(ctx, from, to, *source, old); err != nil {
				message := fmt.Sprintf("Transfer stopped at %q after %d confirmed files. Compare again.", d.Path, summary.Transferred)
				var cause *contract.Problem
				if errors.As(err, &cause) {
					message += " " + cause.Message
				}
				return nil, &contract.Problem{Status: 409, Code: "COPY_INTERRUPTED", Message: message, Details: map[string]any{"transferred": summary.Transferred}}
			}
			d.Transferred = true
			summary.Transferred++
			summary.BytesTransferred += source.Size
			confirmed[d.Path] = source.SHA256
		}
		if first != second && len(confirmed) > 0 {
			_, err = x.Tx.Exec(ctx, `INSERT INTO aib_cp_file_baselines(project_id,replica_a,replica_b,path,sha256)
            SELECT $1,$2,$3,key,value FROM jsonb_each_text($4::jsonb)
            ON CONFLICT(project_id,replica_a,replica_b,path) DO UPDATE SET sha256=excluded.sha256`, project, first, second, confirmed)
			if err != nil {
				return nil, err
			}
		}
	}
	if in.ChangedOnly {
		entries = slices.DeleteFunc(entries, func(d FileDifference) bool { return d.Status == "equal" })
	}
	out := map[string]any{"summary": summary, "excluded": lskip + rskip, "total": len(entries), "offset": in.Offset}
	if in.Details {
		out["entries"] = filePage(entries, in)
	}
	return out, nil
}
