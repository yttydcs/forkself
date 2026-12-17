package workspaces

import (
	"context"
	"errors"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/contract"
	"github.com/yttydcs/forkself/controller/internal/pgutil"
)

// Runtime replicas may provision a new Node only for the sole owner of a
// private project. Shared projects can use explicitly bound directories.
const privateProject = `SELECT EXISTS(SELECT 1 FROM aib_cp_projects p WHERE p.id=$1 AND p.owner_id=$2
    AND EXISTS(SELECT 1 FROM aib_cp_project_members WHERE project_id=$1 AND user_id=$2 AND role='owner')
    AND NOT EXISTS(SELECT 1 FROM aib_cp_project_members WHERE project_id=$1 AND user_id<>$2))`

func (r *Repository) CanProvision(ctx context.Context, user, project string) (bool, error) {
	var allowed bool
	err := pgutil.Executor(ctx, r.pool).QueryRow(ctx, privateProject, project, user).Scan(&allowed)
	return allowed, err
}

type Logical struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	Kind string `json:"kind"`
}

func (r *Repository) Logical(ctx context.Context, user, project string) ([]Logical, error) {
	rows, err := pgutil.Executor(ctx, r.pool).Query(ctx, `SELECT id,name,kind FROM aib_cp_logical_workspaces
    WHERE project_id=$1 AND EXISTS(SELECT 1 FROM aib_cp_project_members WHERE project_id=$1 AND user_id=$2)
    ORDER BY kind='main' DESC,created_at,id`, project, user)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowToStructByPos[Logical])
}

func (r *Repository) ReplicaTx(ctx context.Context, tx pgx.Tx, project, id string) (Record, error) {
	return readWorkspace(tx.QueryRow(ctx, `SELECT `+workspaceColumns+` FROM aib_cp_workspaces WHERE project_id=$1 AND id=$2 AND NOT deleted FOR SHARE`, project, id))
}

// BindClusterReplicaTx returns the locked workspace and whether its storage is ephemeral.
func (r *Repository) BindClusterReplicaTx(ctx context.Context, tx pgx.Tx, id, project, cluster string, target Node) (Record, bool, error) {
	w, err := read(ctx, tx, id, true)
	if err != nil {
		return Record{}, false, err
	}
	if w.MachineID != cluster || w.ProjectID != project || w.Status != "ready" || w.NeedsRebuild || w.PendingCommandID != "" {
		return Record{}, false, conflict("WORKSPACE_CHANGED", "The cluster workspace is no longer ready.")
	}
	var ephemeral bool
	if err := tx.QueryRow(ctx, `SELECT record#>>'{machine,clusterConfig,workspaceStorage}' <> 'pvc'
		FROM aib_cp_machines WHERE id=$1`, cluster).Scan(&ephemeral); err != nil {
		return Record{}, false, err
	}
	// Empty replicas have no prepare command to establish ephemeral worker affinity.
	if w.AutoDirectory && ephemeral {
		tag, err := tx.Exec(ctx, `UPDATE aib_cp_workspaces SET worker_machine_id=$2,worker_instance_id=$3
			WHERE id=$1 AND (worker_machine_id IS NULL OR (worker_machine_id=$2 AND worker_instance_id=$3))`,
			id, target.MachineID, target.InstanceID)
		if err != nil {
			return Record{}, false, err
		}
		if tag.RowsAffected() != 1 {
			return Record{}, false, conflict("WORKSPACE_CHANGED", "The ephemeral workspace moved to another worker.")
		}
	}
	return w, ephemeral, nil
}

// CreateReplicaTx is called with the project write lock after checking for an
// existing physical replica. The directory itself is created on first Node open.
func (r *Repository) CreateReplicaTx(ctx context.Context, tx pgx.Tx, user, project, machine, logical, workspaceID, locationID string, now time.Time) (Record, error) {
	if pgutil.CurrentTransaction(ctx, r.pool) != tx || !contract.EntityID(project).Valid() || logical == "" {
		return Record{}, invalid("Automatic workspaces require a project transaction and a logical workspace.")
	}
	var root, name, kind string
	var windows bool
	err := tx.QueryRow(ctx, `SELECT m.record#>>'{machine,roots,0}',m.record#>>'{machine,os}'='windows',l.name,l.kind
        FROM aib_cp_machines m JOIN aib_cp_logical_workspaces l ON l.project_id=$1 AND l.id=$4
        WHERE m.id=$3 AND m.owner_id=$2 AND NOT m.revoked AND m.cluster_id IS NULL
        AND coalesce(m.record#>>'{machine,roots,0}','')<>'' AND (`+privateProject+`) FOR UPDATE OF m`,
		project, user, machine, logical).Scan(&root, &windows, &name, &kind)
	if errors.Is(err, pgx.ErrNoRows) {
		return Record{}, contract.NewProblem(403, "WORKSPACE_BIND_DENIED", "Bind a workspace on the target machine before delegating this project.")
	}
	if err != nil {
		return Record{}, err
	}

	separator := "/"
	if windows {
		separator = "\\"
	}
	directory := strings.Join([]string{strings.TrimRight(root, "/\\"), ".forkself", "projects", project}, separator)
	path := strings.Join([]string{directory, "workspaces", workspaceID}, separator)
	if !contract.MachinePathWithin(path, root, windows) {
		return Record{}, invalid("Configure a valid allowed Node root before delegating.")
	}
	// Never repurpose a user-attached directory for another logical workspace.
	var oldID, oldDir string
	err = tx.QueryRow(ctx, `SELECT id,record->>'autoRoot' FROM aib_cp_locations
        WHERE project_id=$1 AND machine_id=$2 AND record->>'autoDirectory'='true' FOR UPDATE`, project, machine).Scan(&oldID, &oldDir)
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		_, err = tx.Exec(ctx, `INSERT INTO aib_cp_locations(id,project_id,machine_id,record,updated_at)
        VALUES($1,$2,$3,jsonb_build_object('id',$1::text,'projectId',$2::text,'machineId',$3::text,'autoRoot',$4::text,
            'autoDirectory',true,'createdAt',$5::timestamptz),$5)`,
			locationID, project, machine, directory, now)
		if err != nil {
			return Record{}, err
		}
	case err != nil:
		return Record{}, err
	case !sameDirectory(oldDir, directory, windows):
		return Record{}, conflict("WORKSPACE_ROOT_CHANGED", "The automatic Location root changed. Check the machine's allowed roots.")
	default:
		locationID = oldID
	}
	w := Record{OwnerID: user, AutoDirectory: true, Workspace: Workspace{
		ID: workspaceID, ProjectID: project, LogicalWorkspaceID: logical, Name: name, Kind: "main", MachineID: machine,
		Path: path, SourceLocationID: locationID, IsDefault: kind == "main",
	}}
	return r.CreateLocation(ctx, w, func(_ context.Context, _ pgx.Tx, s Scope, _ bool) error {
		if s != w.scope() {
			return missing()
		}
		return nil
	}, now)
}
