package controlhttp

import (
	"context"
	"encoding/json"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/api"
	"github.com/yttydcs/forkself/controller/internal/contract"
	"github.com/yttydcs/forkself/controller/internal/control/workspaces"
)

// Checkout takes no Git URL or path from the caller. Use the current project's
// manifest and the exact workspace in which the caller's session was opened.
func (h *Handler) forkRuntimeCheckout(w http.ResponseWriter, r *http.Request, raw []byte) {
	if err := decode(raw, &struct{}{}); err != nil {
		api.WriteError(w, err)
		return
	}
	secret := bearer(r)
	source, err := h.Control.Sessions.Runtime(r.Context(), secret)
	if err != nil {
		api.WriteError(w, err)
		return
	}
	if source.ProjectID == "" || source.WorkspaceID == "" || source.Worktree || source.CaseRole == "reviewer" || source.ResidentScope == "system" || source.AutomationScopes != nil || source.CaseExecution != nil {
		api.WriteError(w, problem(403, "RUNTIME_SCOPE_DENIED", "Checkout requires a writable project session in its main workspace."))
		return
	}
	authorize := h.authorizeRuntimeWorkspace(secret, source.ProjectID, source.OwnerID)
	res, err := h.mutation.Execute(r.Context(), r, "runtime:"+source.ID, raw, h.now(), func(ctx context.Context, tx pgx.Tx) error {
		current, err := h.Control.Sessions.RuntimeTx(ctx, tx, secret, true)
		if err != nil {
			return err
		}
		if current.ID != source.ID || current.WorkspaceID != source.WorkspaceID || current.Target() != source.Target() || current.Cwd != source.Cwd || current.Worktree || current.CaseRole == "reviewer" {
			return missing()
		}
		return nil
	}, func(ctx context.Context) (int, any, error) {
		repo := h.Control.Workspaces
		item, err := repo.Get(ctx, source.WorkspaceID, authorize)
		if err != nil {
			return 0, nil, err
		}
		if item.MachineID != source.MachineID || item.Status != "ready" || item.NeedsRebuild || item.Kind != "main" || item.HasGit {
			return 0, nil, problem(409, "WORKSPACE_NOT_EMPTY", "Choose an empty, ready main workspace. Use Git directly for an existing checkout.")
		}
		target := source.Target()
		node, err := h.Control.Fleet.Machine(ctx, source.OwnerID, target.MachineID, h.now())
		if err != nil {
			return 0, nil, err
		}
		if !node.Online || !node.WorkspaceRuntime || node.InstanceID != target.InstanceID {
			return 0, nil, problem(409, "MACHINE_UNAVAILABLE", "The workspace Node is unavailable.")
		}
		if !node.WorkspaceExchange {
			return 0, nil, problem(409, "NODE_UPDATE_REQUIRED", "Update the current Node to enable explicit workspace checkout.")
		}
		path, valid := contract.MachinePath(item.Path, node.OS == "windows")
		cwd, current := contract.MachinePath(source.Cwd, node.OS == "windows")
		if !valid || !current || cwd != path {
			return 0, nil, problem(403, "PROJECT_DIRECTORY_DENIED", "Checkout requires the current session's workspace directory.")
		}
		manifest, err := h.Control.Identity.CheckoutManifest(ctx, source.OwnerID, source.ProjectID)
		if err != nil {
			return 0, nil, err
		}
		if manifest == nil || manifest.PrimaryRemoteURL == "" && len(manifest.Subrepos) == 0 {
			return 0, nil, invalid("Configure the project repository manifest first.")
		}
		cmd, err := repo.Queue(ctx, workspaces.Request{
			WorkspaceID: item.ID, Target: workspaces.Node{MachineID: node.ID, InstanceID: node.InstanceID},
			Version: item.Version, Kind: workspaces.Prepare,
			Payload: map[string]any{"explicitCheckout": true, "repoManifest": manifest},
		}, authorize, h.now())
		if err != nil {
			return 0, nil, err
		}
		h.changes(r.WithContext(ctx), contract.CommittedChanges{{Kind: "workspace", ID: contract.EntityID(item.ID), MachineID: contract.EntityID(node.ID)}})
		return 200, map[string]string{"commandId": cmd.ID}, nil
	})
	if err != nil {
		api.WriteError(w, err)
		return
	}
	var receipt struct {
		CommandID string `json:"commandId"`
	}
	if err := json.Unmarshal(res.Body, &receipt); err != nil {
		api.WriteError(w, err)
		return
	}
	const timeout = 5 * time.Minute
	_ = http.NewResponseController(w).SetWriteDeadline(time.Now().Add(timeout + 5*time.Second))
	if _, err := h.waitAuthorizedWorkspace(r, authorize, receipt.CommandID, timeout); err != nil {
		api.WriteError(w, err)
		return
	}
	h.runtimeWorkspace(w, r)
}
