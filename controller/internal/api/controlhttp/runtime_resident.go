package controlhttp

import (
	"context"
	"net/http"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/api"
	"github.com/yttydcs/forkself/controller/internal/contract"
	"github.com/yttydcs/forkself/controller/internal/control/sessions"
	"github.com/yttydcs/forkself/controller/internal/pgutil"
)

func (h *Handler) registerRuntimeResidents(r api.Registrar) {
	r.HandleHTTP("GET /api/v1/runtime/resident-agents", h.listRuntimeResidents)
	r.Handle("POST /api/v1/runtime/resident-agents/promote", controlJSON, h.promoteRuntimeSession)
	r.Handle("POST /api/v1/runtime/resident-agents", controlJSON, h.mutateRuntimeResident)
	r.Handle("POST /api/v1/runtime/resident-agents/{id}/ensure-session", controlJSON, h.mutateRuntimeResident)
}

func (h *Handler) runtimeResidentSource(ctx context.Context, tx pgx.Tx, secret string) (sessions.Session, error) {
	repo := h.Control.Sessions
	s, err := repo.RuntimeTx(ctx, tx, secret, true)
	if err != nil {
		return sessions.Session{}, err
	}
	if s.ResidentManagement {
		return h.authorizedResidentManager(ctx, tx, s, false)
	}
	// A project configuration session can only manage its own restricted specialists.
	s, err = repo.RuntimeScopeTx(ctx, tx, secret, "automation_config", true)
	if err != nil {
		return sessions.Session{}, err
	}
	denied := problem(403, "RUNTIME_SCOPE_DENIED", "Use a project administrator's project automation configuration session in a ready workspace on an owned Node.")
	if s.AutomationTargetScope != "project" || s.ProjectID == "" || s.WorkspaceID == "" ||
		s.ResidentID != "" || s.ParentSessionID != "" || s.DelegationDepth != 0 || s.WorkerMachineID != "" ||
		s.Worktree || s.CaseID != "" || s.ActiveWorkCaseID != "" {
		return sessions.Session{}, denied
	}
	// RuntimeScopeTx locks project membership. Recheck the active turn and
	// workspace while holding them stable until this operation commits.
	var allowed bool
	err = tx.QueryRow(ctx, `SELECT EXISTS (
 SELECT 1 FROM aib_cp_sessions s
 JOIN aib_cp_project_members p ON p.project_id=s.project_id AND p.user_id=s.owner_id
 JOIN aib_cp_workspaces w ON w.id=s.workspace_id AND w.project_id=s.project_id AND w.machine_id=s.machine_id
 JOIN aib_cp_machines m ON m.id=s.machine_id AND m.owner_id=s.owner_id
 WHERE s.id=$1 AND p.role IN ('owner','admin') AND NOT w.deleted AND w.status='ready' AND NOT w.needs_rebuild
 AND s.archived_at IS NULL AND s.status IN ('opening','idle','running','waiting_permission')
 AND s.work_case_id='' FOR SHARE OF s,w)`, s.ID).Scan(&allowed)
	if err != nil {
		return sessions.Session{}, err
	}
	if !allowed {
		return sessions.Session{}, denied
	}
	return s, nil
}

func canProvisionSpecialist(s sessions.Session) bool {
	return s.ProjectID != "" && s.WorkspaceID != "" && !s.Worktree && s.ActiveWorkCaseID == "" &&
		s.ParentSessionID == "" && s.DelegationDepth == 0 && s.WorkerMachineID == ""
}

func managesRuntimeResident(s sessions.Session, a sessions.Resident) bool {
	d := a.Details
	return canProvisionSpecialist(s) && a.RuntimeWorkspaceID == s.WorkspaceID && a.RuntimeWorkspaceID != "" &&
		a.Scope == "project" && a.ProjectID == s.ProjectID && a.OwnerID == s.OwnerID && a.MachineID == s.MachineID &&
		d.RoleKind == "specialist" && d.ParentAgentID == "" && d.Cwd == s.Cwd && d.HarnessID == s.HarnessID &&
		d.ModelID == s.ModelID && !d.DefaultWorktree && len(d.ConfigOptions) == 0 && len(d.BoundDevices) == 0 &&
		len(d.MemoryLibraryBindings) == 0 && !d.PersonalMemoryWrite &&
		d.AutomationScopes != nil && len(*d.AutomationScopes) == 0
}

func runtimeResidentView(a sessions.Resident, canEnsure bool) any {
	return map[string]any{"id": a.ID, "name": a.Details.Name, "enabled": a.Details.Enabled,
		"activeSessionId": a.ActiveSessionID, "roleKind": a.Details.RoleKind, "projectId": a.ProjectID, "canEnsure": canEnsure && a.Details.Enabled}
}

func (h *Handler) listRuntimeResidents(w http.ResponseWriter, req *http.Request) {
	agents := []any{}
	err := pgutil.WithTransaction(req.Context(), h.mutation.Pool, func(ctx context.Context, tx pgx.Tx) error {
		s, err := h.runtimeResidentSource(ctx, tx, bearer(req))
		if err != nil {
			return err
		}
		list, err := h.Control.Sessions.ListResidents(ctx, sessions.Viewer{UserID: s.OwnerID}, s.ProjectID)
		if err != nil {
			return err
		}
		for _, a := range list {
			managed := managesRuntimeResident(s, a)
			if managed || (s.ResidentManagement && a.OwnerID == s.OwnerID && a.ProjectID == s.ProjectID && a.Scope != "system") {
				agents = append(agents, runtimeResidentView(a, managed))
			}
		}
		return nil
	})
	respond(w, 200, map[string]any{"agents": agents}, err)
}

func (h *Handler) mutateRuntimeResident(w http.ResponseWriter, req *http.Request, raw []byte) {
	repo := h.Control.Sessions
	secret := bearer(req)
	source, err := repo.Runtime(req.Context(), secret)
	if err != nil {
		api.WriteError(w, err)
		return
	}
	id := req.PathValue("id")
	var in struct{ Name, Instructions string }
	if id == "" {
		err = decode(raw, &in)
	} else {
		err = decode(raw, &struct{}{})
	}
	if err != nil {
		api.WriteError(w, err)
		return
	}
	now := h.now()
	var tx pgx.Tx
	result, err := h.mutation.Execute(req.Context(), req, "runtime:"+source.ID, raw, now, func(ctx context.Context, tr pgx.Tx) error {
		tx = tr
		if id != "" {
			// Rollover takes this lock before the resident row. Avoid concurrent
			// ensures both taking a shared lock then trying to upgrade it.
			if _, err := tx.Exec(ctx, `SELECT id FROM aib_cp_machines WHERE id=$1 FOR UPDATE`, source.MachineID); err != nil {
				return err
			}
		}
		var err error
		source, err = h.runtimeResidentSource(ctx, tx, secret)
		if err == nil && !canProvisionSpecialist(source) {
			return problem(403, "RUNTIME_SCOPE_DENIED", "Create or open a specialist from an authorized top-level project conversation in a ready workspace outside an active Case turn.")
		}
		return err
	}, func(ctx context.Context) (int, any, error) {
		machine, err := h.residentMachine(ctx, source.OwnerID, source.MachineID, source.Cwd, now)
		if err != nil {
			return 0, nil, err
		}
		if id == "" {
			d := sessions.ResidentDetails{Name: strings.TrimSpace(in.Name), Instructions: strings.TrimSpace(in.Instructions),
				Enabled: true, RoleKind: "specialist", Cwd: source.Cwd, ModelID: source.ModelID, HarnessID: source.HarnessID, AutomationScopes: &[]string{}}
			if d.Instructions == "" {
				return 0, nil, invalid("Provide a specialist assignment.")
			}
			if err := h.validateResidentDetails(ctx, tx, "", source.OwnerID, "project", source.ProjectID, d); err != nil {
				return 0, nil, err
			}
			agent, changes, err := repo.CreateResidentTx(ctx, tx, sessions.Resident{Scope: "project", OwnerID: source.OwnerID,
				ProjectID: source.ProjectID, MachineID: source.MachineID, RuntimeWorkspaceID: source.WorkspaceID, Details: d}, now)
			if err != nil {
				return 0, nil, err
			}
			h.changes(req.WithContext(ctx), changes)
			return 201, map[string]any{"agent": runtimeResidentView(agent, true)}, nil
		}
		if !strings.HasPrefix(id, "agt_") || !contract.EntityID(id).Valid() {
			return 0, nil, invalid("Provide a resident ID.")
		}
		agent, err := repo.LockResident(ctx, tx, id)
		if err != nil {
			return 0, nil, err
		}
		if !managesRuntimeResident(source, agent) {
			return 0, nil, missing()
		}
		if !agent.Details.Enabled {
			return 0, nil, problem(409, "AGENT_DISABLED", "The specialist is disabled.")
		}
		if agent.ActiveSessionID != "" {
			current, err := repo.RuntimeTargetTx(ctx, tx, source, agent.ActiveSessionID)
			if err != nil {
				return 0, nil, err
			}
			if current.ArchivedAt == nil && current.Status != "closed" && current.Status != "error" && current.Status != "interrupted" {
				if current.ResidentID != id || current.ResidentEpoch != agent.Epoch || current.DelegationDepth != 1 ||
					current.WorkspaceID != source.WorkspaceID || current.MachineID != source.MachineID || current.Cwd != source.Cwd ||
					current.HarnessID != source.HarnessID || current.ModelID != source.ModelID || current.AutoApprove ||
					current.AutomationScopes == nil || len(*current.AutomationScopes) != 0 {
					return 0, nil, missing()
				}
				return 200, map[string]any{"agent": runtimeResidentView(agent, true), "sessionId": current.ID, "created": false}, nil
			}
		}
		opened, err := h.openResident(ctx, agent, machine, agent.Epoch, "")
		if err != nil {
			return 0, nil, err
		}
		h.changes(req.WithContext(ctx), opened.Changes)
		return 200, map[string]any{"agent": runtimeResidentView(opened.Resident, true), "sessionId": opened.Session.ID, "created": true}, nil
	})
	respond(w, result.Status, result.Body, err)
}
