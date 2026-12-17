package controlhttp

import (
	"context"
	"errors"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/contract"
	"github.com/yttydcs/forkself/controller/internal/control/fleet"
	"github.com/yttydcs/forkself/controller/internal/control/sessions"
	"github.com/yttydcs/forkself/controller/internal/control/workspaces"
	"github.com/yttydcs/forkself/controller/internal/pgutil"
)

func runtimeMachineID(machines []fleet.Machine, selector string) (string, error) {
	if selector == "" {
		return "", nil
	}
	var id string
	ambiguous := false
	for _, m := range machines {
		if m.ID == selector && !m.Revoked {
			return m.ID, nil
		}
		if !m.Revoked && strings.EqualFold(m.Name, selector) {
			ambiguous = id != ""
			id = m.ID
		}
	}
	if ambiguous {
		return "", problem(409, "MACHINE_AMBIGUOUS", "Several machines have that name. Use the machine ID from session targets.")
	}
	if id == "" {
		return "", missing()
	}
	return id, nil
}

func (h *Handler) runtimeMachine(ctx context.Context, user, selector string) (fleet.Machine, error) {
	m, err := h.Control.Fleet.Machine(ctx, user, selector, h.now())
	var p *contract.Problem
	if errors.As(err, &p) && p.Code == "NOT_FOUND" {
		rows, err := h.Control.Fleet.List(ctx, user, h.now())
		if err != nil {
			return fleet.Machine{}, err
		}
		id, err := runtimeMachineID(rows, selector)
		if err != nil {
			return fleet.Machine{}, err
		}
		return h.Control.Fleet.Machine(ctx, user, id, h.now())
	}
	return m, err
}

func autoWorkspaceEligible(machine fleet.Machine, user string) bool {
	return machine.OwnerID == user && !machine.Revoked && machine.ClusterID == "" &&
		len(machine.Roots) > 0 && machine.WorkspaceRuntime && machine.AIBRuntime &&
		(machine.WorkspaceExchange || machine.Kind == "kubernetes_cluster")
}

func readyReplica(w workspaces.Record) bool {
	return w.Status == "ready" && !w.NeedsRebuild && w.PendingCommandID == ""
}

func targetOnline(m fleet.Machine) bool {
	return !m.Revoked && m.ClusterID == "" && (m.Online || m.Kind == "kubernetes_cluster")
}

// locations and direct bindings can point at the same legacy checkout. Keep the
// current physical identity, or the newest ready record for that exact directory.
func distinctReplicas(ws []workspaces.Record, m fleet.Machine, source string) []workspaces.Record {
	type key struct{ logical, path string }
	seen := map[key]int{}
	var result []workspaces.Record
	for _, w := range ws {
		if w.MachineID != m.ID || !readyReplica(w) || w.AutoDirectory && !m.WorkspaceExchange && m.Kind != "kubernetes_cluster" {
			continue
		}
		cwd, ok := contract.MachinePath(w.Path, m.OS == "windows")
		if !ok {
			continue
		}
		k := key{w.LogicalWorkspaceID, cwd}
		if idx, exists := seen[k]; exists {
			if w.ID == source {
				result[idx] = w
			}
		} else {
			seen[k] = len(result)
			result = append(result, w)
		}
	}
	return result
}

func workspaceDenied() error {
	return problem(403, "PROJECT_DIRECTORY_DENIED", "Choose an authorized project workspace from session targets.")
}

// Access to a project can include unrelated manually attached repositories.
// Do not silently route between two known, distinct checkouts.
func differentRemotes(a, b workspaces.Record) bool {
	left := map[string]string{}
	for _, repo := range a.Repos {
		if repo.RemoteURL != "" {
			left[repo.RelPath] = repo.RemoteURL
		}
	}
	if len(left) == 0 {
		return false
	}
	known := 0
	for _, repo := range b.Repos {
		if repo.RemoteURL == "" {
			continue
		}
		known++
		if left[repo.RelPath] != repo.RemoteURL {
			return true
		}
	}
	return known > 0 && known != len(left)
}

// resolveRuntimeWorkspace is shared by delegation and explicit file operations.
// File operations only address existing replicas. Only a session start may
// materialize a missing directory, and never at a caller-supplied path.
func (h *Handler) resolveRuntimeWorkspace(ctx context.Context, tx pgx.Tx, source sessions.Session, machineID, workspaceID, cwd string, allowCreate bool) (workspaces.Record, error) {
	var zero workspaces.Record
	user, project := source.OwnerID, source.ProjectID
	if project == "" || user == "" {
		return zero, workspaceDenied()
	}
	if allowCreate {
		// Serialize first use against directory bindings and project member edits.
		if err := h.Control.Identity.AuthorizeProjectWriteTx(ctx, tx, user, project); err != nil {
			return zero, err
		}
	}
	repo := h.Control.Workspaces
	spaces, err := repo.List(ctx, user, project)
	if err != nil {
		return zero, err
	}
	var origin, target workspaces.Record
	for _, w := range spaces {
		if w.ID == source.WorkspaceID && w.MachineID == source.MachineID {
			origin = w
		}
		if w.ID == workspaceID {
			target = w
		}
	}
	if source.WorkspaceID != "" && origin.ID == "" {
		return zero, workspaceDenied()
	}
	if machineID == "" {
		machineID = source.MachineID
		if target.ID != "" {
			machineID = target.MachineID
		}
	}
	if machineID == "" {
		return zero, invalid("Choose a machine or a physical workspace.")
	}
	m, err := h.runtimeMachine(ctx, user, machineID)
	if err != nil {
		return zero, err
	}
	if !targetOnline(m) {
		return zero, problem(409, "MACHINE_OFFLINE", "The selected Node is offline.")
	}
	windows := m.OS == "windows"
	var path string
	if cwd != "" {
		var valid bool
		path, valid = contract.MachinePath(cwd, windows)
		if !valid {
			return zero, invalid("Use an absolute path for the target operating system.")
		}
	}
	logical := origin.LogicalWorkspaceID
	if workspaceID != "" && target.ID == "" {
		if !strings.HasPrefix(workspaceID, "lws_") {
			return zero, workspaceDenied()
		}
		logical = workspaceID
	}
	if target.ID == "" && m.ID == origin.MachineID && cwd == "" && origin.LogicalWorkspaceID == logical {
		target = origin
	}
	if target.ID != "" {
		dir, valid := contract.MachinePath(target.Path, windows)
		if target.MachineID != m.ID || !valid || cwd != "" && path != dir {
			return zero, workspaceDenied()
		}
	} else {
		var found bool
		for _, w := range spaces {
			if w.MachineID == m.ID && w.LogicalWorkspaceID == logical {
				found = true
				break
			}
		}
		for _, w := range distinctReplicas(spaces, m, source.WorkspaceID) {
			if cwd != "" {
				dir, _ := contract.MachinePath(w.Path, windows)
				if dir != path {
					continue
				}
			}
			if (cwd == "" || workspaceID != "") && logical != "" && w.LogicalWorkspaceID != logical {
				continue
			}
			if target.ID != "" {
				return zero, problem(409, "WORKSPACE_AMBIGUOUS", "Multiple project workspaces match. Pass --workspace with a physical ID from session targets.")
			}
			target = w
		}
		if target.ID != "" && cwd == "" && differentRemotes(origin, target) {
			return zero, problem(409, "WORKSPACE_REPOSITORY_MISMATCH", "The source and target repositories differ. Select the physical workspace explicitly.")
		}
		if target.ID == "" {
			if cwd != "" || logical == "" {
				return zero, workspaceDenied()
			}
			if found {
				return zero, problem(409, "WORKSPACE_NOT_READY", "The selected workspace is not ready. Wait for preparation or rebuild it.")
			}
			if allowCreate && m.OwnerID == user && !m.WorkspaceExchange && m.Kind != "kubernetes_cluster" {
				return zero, problem(409, "NODE_UPDATE_REQUIRED", "Update the target Node to enable automatic directories, or attach a workspace manually.")
			}
			if !allowCreate || !autoWorkspaceEligible(m, user) {
				return zero, problem(409, "WORKSPACE_REQUIRED", "Bind a project workspace on the target machine first.")
			}
			target, err = repo.CreateReplicaTx(ctx, tx, user, project, m.ID, logical, newID("ws_"), newID("loc_"), h.now())
			if err != nil {
				return zero, err
			}
			pgutil.AfterCommit(ctx, func() {
				h.Control.Publish(contract.CommittedChanges{{Kind: "project", ID: contract.EntityID(project)}, {Kind: "workspace", ID: contract.EntityID(target.ID)}})
			})
		}
	}
	if tx != nil {
		target, err = repo.ReplicaTx(ctx, tx, project, target.ID)
		if err != nil {
			return zero, err
		}
	}
	if !readyReplica(target) {
		return zero, problem(409, "WORKSPACE_NOT_READY", "The selected workspace is not ready. Wait for preparation or rebuild it.")
	}
	return target, nil
}
