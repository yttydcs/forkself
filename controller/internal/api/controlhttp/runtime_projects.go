package controlhttp

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/api"
	"github.com/yttydcs/forkself/controller/internal/contract"
	"github.com/yttydcs/forkself/controller/internal/control/fleet"
	"github.com/yttydcs/forkself/controller/internal/control/identity"
	"github.com/yttydcs/forkself/controller/internal/control/workspaces"
	"github.com/yttydcs/forkself/controller/internal/pgutil"
)

type runtimeMachineSummary struct {
	ID               string   `json:"id"`
	Name             string   `json:"name"`
	OS               string   `json:"os,omitempty"`
	Kind             string   `json:"kind,omitempty"`
	Online           bool     `json:"online"`
	Roots            []string `json:"roots"`
	WorkspaceProbe   bool     `json:"workspaceProbe"`
	WorkspaceRuntime bool     `json:"workspaceRuntime"`
}

func runtimeActorUserID(a runtimeActor) string {
	if a.secret != "" {
		return a.source.OwnerID
	}
	return a.account.Principal.UserID
}

func (h *Handler) runtimeProjectWorkspaceACL(userID string) workspaces.Authorize {
	return func(ctx context.Context, tx pgx.Tx, scope workspaces.Scope, write bool) error {
		if scope.ProjectID == "" {
			if scope.OwnerID != userID {
				return missing()
			}
			return nil
		}
		if write {
			return h.Control.Identity.AuthorizeProjectWriteTx(ctx, tx, userID, scope.ProjectID)
		}
		var allowed bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM aib_cp_project_members WHERE project_id=$1 AND user_id=$2)`, scope.ProjectID, userID).Scan(&allowed); err != nil {
			return err
		}
		if !allowed {
			return missing()
		}
		return nil
	}
}

func (h *Handler) resolveRuntimeOwnedMachine(ctx context.Context, userID, selector string) (fleet.Machine, error) {
	clean := strings.TrimSpace(selector)
	if clean == "" {
		return fleet.Machine{}, invalid("Provide a machine ID or name.")
	}
	items, err := h.Control.Fleet.List(ctx, userID, h.now())
	if err != nil {
		return fleet.Machine{}, err
	}
	for _, m := range items {
		if !m.Revoked && m.OwnerID == userID && m.ID == clean {
			return m, nil
		}
	}
	var matches []fleet.Machine
	for _, m := range items {
		if !m.Revoked && m.OwnerID == userID && strings.EqualFold(strings.TrimSpace(m.Name), clean) {
			matches = append(matches, m)
		}
	}
	if len(matches) == 1 {
		return matches[0], nil
	}
	if len(matches) > 1 {
		return fleet.Machine{}, invalid("Multiple machines share that name; specify a machine ID.")
	}
	return fleet.Machine{}, missing()
}

func (h *Handler) addRuntimeProjectLocationTx(req *http.Request, userID, projectID string, location identity.Location) (identity.Location, bool, error) {
	ctx := req.Context()
	tx := pgutil.CurrentTransaction(ctx, h.mutation.Pool)
	now := h.now()
	machine, err := h.resolveRuntimeOwnedMachine(ctx, userID, location.MachineID)
	if err != nil {
		return location, false, err
	}
	location.MachineID = machine.ID
	location.Cwd = strings.TrimSpace(location.Cwd)
	location.Name = strings.TrimSpace(location.Name)
	location.Mode = strings.TrimSpace(location.Mode)
	if location.Mode == "" {
		if location.Cwd != "" {
			location.Mode = "attached"
		} else {
			location.Mode = "managed"
		}
	}
	if location.Mode != "attached" && location.Mode != "managed" {
		return location, false, invalid("Location mode must be attached or managed.")
	}
	if location.Mode == "attached" && location.Cwd == "" {
		return location, false, invalid("Attached locations require a directory within the machine roots.")
	}
	location.ProjectID, location.ID, location.CreatedAt = projectID, newID("loc_"), now
	name := location.Name
	if name == "" {
		name = "Main"
	}
	item := workspaces.Record{
		OwnerID: userID,
		Workspace: workspaces.Workspace{
			ID:               newID("ws_"),
			Kind:             "main",
			Name:             name,
			ProjectID:        projectID,
			SourceLocationID: location.ID,
			MachineID:        machine.ID,
		},
	}
	if location.Mode == "managed" {
		if len(machine.Roots) == 0 || machine.Roots[0] == "" {
			return location, false, invalid("Configure a machine root first.")
		}
		p, err := h.Control.Identity.RuntimeProjectTx(ctx, tx, userID, projectID)
		if err != nil {
			return location, false, err
		}
		if p.RepoManifest == nil {
			return location, false, invalid("Configure a project repository manifest first.")
		}
		item.BootstrapManifest, err = json.Marshal(p.RepoManifest)
		if err != nil {
			return location, false, err
		}
		if location.Cwd == "" {
			location.Cwd = strings.TrimRight(machine.Roots[0], "/\\") + "/.aib-managed/" + projectID + "/" + location.ID
			if machine.OS == "windows" {
				location.Cwd = strings.ReplaceAll(location.Cwd, "/", "\\")
			}
		}
	}
	acl := h.runtimeProjectWorkspaceACL(userID)
	for _, root := range machine.Roots {
		if contract.MachinePathWithin(location.Cwd, root, machine.OS == "windows") {
			existing, err := h.Control.Identity.EnsureRuntimeLocationTx(ctx, tx, userID, location, machine.OS == "windows", now)
			if err != nil {
				return location, false, err
			}
			if existing.ID != location.ID {
				return existing, false, nil
			}
			item.Path = location.Cwd
			item, err = h.Control.Workspaces.CreateLocation(ctx, item, acl, now)
			if err != nil {
				return location, false, err
			}
			if location.Mode == "managed" {
				_, err = h.Control.Workspaces.Queue(ctx, workspaces.Request{
					WorkspaceID: item.ID,
					Target:      workspaces.Node{MachineID: machine.ID, InstanceID: machine.InstanceID},
					Version:     item.Version,
					Kind:        workspaces.Prepare,
				}, acl, now)
				if err == nil {
					h.changes(req, contract.CommittedChanges{{Kind: "workspace", ID: contract.EntityID(item.ID), MachineID: contract.EntityID(machine.ID)}})
				}
			} else {
				h.changed(req, "workspace", item.ID)
			}
			return location, true, err
		}
	}
	return location, false, problem(403, "ROOT_DENIED", "Use a directory within the owned Node roots.")
}

func (h *Handler) registerRuntimeProjects(r api.Registrar) {
	ids := h.Control.Identity

	h.platformAccount(r, "GET /api/v1/runtime/projects/machines", Account, false, projectsCapability, func(req *http.Request, a runtimeActor, _ []byte) (int, any, error) {
		userID := runtimeActorUserID(a)
		list, err := h.Control.Fleet.List(req.Context(), userID, h.now())
		if err != nil {
			return 0, nil, err
		}
		out := make([]runtimeMachineSummary, 0, len(list))
		for _, m := range list {
			if m.Revoked || m.OwnerID != userID {
				continue
			}
			roots := m.Roots
			if roots == nil {
				roots = []string{}
			}
			out = append(out, runtimeMachineSummary{
				ID:               m.ID,
				Name:             m.Name,
				OS:               m.OS,
				Kind:             m.Kind,
				Online:           m.Online,
				Roots:            roots,
				WorkspaceProbe:   m.WorkspaceProbe,
				WorkspaceRuntime: m.WorkspaceRuntime,
			})
		}
		return 200, map[string]any{"machines": out}, nil
	})

	r.Handle("POST /api/v1/runtime/projects/probe", controlJSON, func(w http.ResponseWriter, req *http.Request, raw []byte) {
		a, err := h.runtimeActor(req)
		if err != nil {
			api.WriteError(w, err)
			return
		}
		var in struct {
			Machine string `json:"machine"`
			Cwd     string `json:"cwd"`
		}
		if err := decode(raw, &in); err != nil {
			api.WriteError(w, err)
			return
		}
		userID := runtimeActorUserID(a)
		var reauthorize func(context.Context, pgx.Tx) error
		if a.secret != "" {
			reauthorize = h.runtimeAdminCheck(a, projectsCapability, false)
		} else {
			reauthorize = func(ctx context.Context, tx pgx.Tx) error {
				return h.requireScope(ctx, tx, req, a.account, Account, raw)
			}
		}
		if err := pgutil.Transact(req.Context(), h.mutation.Pool, func(tx pgx.Tx) error {
			return reauthorize(req.Context(), tx)
		}); err != nil {
			api.WriteError(w, err)
			return
		}
		machine, err := h.resolveRuntimeOwnedMachine(req.Context(), userID, in.Machine)
		if err != nil {
			api.WriteError(w, err)
			return
		}
		value, err := h.Control.RuntimeWorkspaceProbe(req.Context(), reauthorize, userID, machine.ID, strings.TrimSpace(in.Cwd), h.now())
		respond(w, 200, value, err)
	})

	h.platformAccount(r, "POST /api/v1/runtime/projects", Account, true, projectsCapability, func(req *http.Request, a runtimeActor, raw []byte) (int, any, error) {
		var in struct {
			identity.ProjectConfig
			InitialLocations []identity.Location `json:"initialLocations"`
		}
		if err := decode(raw, &in); err != nil {
			return 0, nil, err
		}
		if len(in.InitialLocations) > 16 {
			return 0, nil, invalid("Bind at most 16 initial locations at once.")
		}
		if in.RepoManifest != nil {
			in.RepoManifest.PrimaryRemoteURL = strings.TrimSpace(in.RepoManifest.PrimaryRemoteURL)
			in.RepoManifest.DefaultBranch = strings.TrimSpace(in.RepoManifest.DefaultBranch)
			if in.RepoManifest.PrimaryRemoteURL == "" && in.RepoManifest.DefaultBranch == "" && len(in.RepoManifest.Subrepos) == 0 {
				in.RepoManifest = nil
			}
		}
		ctx := req.Context()
		userID := runtimeActorUserID(a)
		tx := pgutil.CurrentTransaction(ctx, h.mutation.Pool)
		project, err := ids.CreateRuntimeProjectTx(ctx, tx, userID, in.ProjectConfig, h.now())
		if err != nil {
			return 0, nil, err
		}
		locations := make([]identity.Location, 0, len(in.InitialLocations))
		for _, loc := range in.InitialLocations {
			bound, _, err := h.addRuntimeProjectLocationTx(req, userID, project.ID, loc)
			if err != nil {
				return 0, nil, err
			}
			locations = append(locations, bound)
		}
		if h.InitializeProjectMessages != nil {
			if err := h.InitializeProjectMessages(ctx, project.ID); err != nil {
				return 0, nil, err
			}
		}
		h.changed(req, "project", project.ID)
		return 201, map[string]any{"project": project, "locations": locations}, nil
	})

	h.platformAccount(r, "POST /api/v1/runtime/projects/{id}/locations", Account, true, projectsCapability, func(req *http.Request, a runtimeActor, raw []byte) (int, any, error) {
		var loc identity.Location
		if err := decode(raw, &loc); err != nil {
			return 0, nil, err
		}
		userID := runtimeActorUserID(a)
		projectID := req.PathValue("id")
		bound, created, err := h.addRuntimeProjectLocationTx(req, userID, projectID, loc)
		if err != nil {
			return 0, nil, err
		}
		h.changed(req, "project", projectID)
		status := 200
		if created {
			status = 201
		}
		return status, map[string]any{"location": bound, "created": created}, nil
	})

	h.platformAccount(r, "PATCH /api/v1/runtime/projects/{id}/repo", Account, true, projectsCapability, func(req *http.Request, a runtimeActor, raw []byte) (int, any, error) {
		var in struct {
			RepoManifest *identity.RepoManifest `json:"repoManifest"`
			ClearRepo    bool                   `json:"clearRepo"`
			Description  *string                `json:"description"`
		}
		if err := decode(raw, &in); err != nil {
			return 0, nil, err
		}
		if in.RepoManifest == nil && !in.ClearRepo && in.Description == nil {
			return 0, nil, invalid("Provide repoManifest, clearRepo or description.")
		}
		if in.ClearRepo && in.RepoManifest != nil {
			return 0, nil, invalid("Do not combine repoManifest with clearRepo.")
		}
		ctx := req.Context()
		userID := runtimeActorUserID(a)
		projectID := req.PathValue("id")
		tx := pgutil.CurrentTransaction(ctx, h.mutation.Pool)
		setManifest := in.RepoManifest != nil || in.ClearRepo
		project, err := ids.UpdateRuntimeProjectRepoTx(ctx, tx, userID, projectID, in.RepoManifest, setManifest, in.Description, h.now())
		if err != nil {
			return 0, nil, err
		}
		h.changed(req, "project", projectID)
		return 200, map[string]any{"project": project}, nil
	})

	h.platformAccount(r, "POST /api/v1/runtime/projects/{id}/delete", Account, true, projectsCapability, func(req *http.Request, a runtimeActor, raw []byte) (int, any, error) {
		var in struct {
			ConfirmName string `json:"confirmName"`
		}
		if err := decode(raw, &in); err != nil {
			return 0, nil, err
		}
		ctx := req.Context()
		userID := runtimeActorUserID(a)
		projectID := req.PathValue("id")
		tx := pgutil.CurrentTransaction(ctx, h.mutation.Pool)
		if err := h.Control.DeleteProjectTx(ctx, tx, userID, projectID, in.ConfirmName, h.now()); err != nil {
			return 0, nil, err
		}
		if h.PurgeProjectCapabilities != nil {
			pgutil.AfterCommit(ctx, func() {
				_ = h.PurgeProjectCapabilities(context.Background(), projectID)
			})
		}
		return 200, map[string]any{"deleted": true, "id": projectID}, nil
	})
}
