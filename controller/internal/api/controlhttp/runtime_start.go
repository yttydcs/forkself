package controlhttp

import (
	"context"
	"encoding/json"
	"net/http"
	"slices"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/api"
	"github.com/yttydcs/forkself/controller/internal/contract"
	"github.com/yttydcs/forkself/controller/internal/control/fleet"
	"github.com/yttydcs/forkself/controller/internal/control/sessions"
	"github.com/yttydcs/forkself/controller/internal/control/workspaces"
)

type delegatedStart struct {
	MachineID        string            `json:"machineId"`
	ProjectID        string            `json:"projectId"`
	WorkspaceID      string            `json:"workspaceId"`
	HarnessID        string            `json:"harnessId"`
	Cwd              string            `json:"cwd"`
	Title            string            `json:"title"`
	Prompt           string            `json:"prompt"`
	ModelID          string            `json:"modelId"`
	ConfigOptions    map[string]string `json:"configOptions"`
	Watch            *bool             `json:"watch"`
	Worktree         bool              `json:"worktree"`
	TaskKey          string            `json:"taskKey"`
	UncommittedPatch string            `json:"uncommittedPatch"`
}

// Approval follows a normal delegation only within one concrete execution
// scope. A logical replica, a fresh worktree or a virtual cluster is not one.
func inheritDelegatedApproval(parent sessions.Session, child sessions.Start) bool {
	return parent.AutoApprove && parent.ID != "" && child.ParentSessionID == parent.ID &&
		parent.OwnerID != "" && child.OwnerID == parent.OwnerID &&
		parent.ProjectID != "" && child.ProjectID == parent.ProjectID &&
		parent.MachineID != "" && child.MachineID == parent.MachineID &&
		parent.InstanceID != "" && child.Target.InstanceID == parent.InstanceID &&
		parent.WorkerMachineID == "" && !child.DeferredCluster &&
		parent.WorkspaceID != "" && child.WorkspaceID == parent.WorkspaceID &&
		parent.Cwd != "" && child.Details.Cwd == parent.Cwd && !parent.Worktree && !child.Details.Worktree &&
		parent.AutomationScopes == nil && parent.AutomationTargetScope == "" && parent.CaseExecution == nil &&
		child.ResidentID == "" && child.Details.CaseExecution == nil && !child.Scheduled
}

func (h *Handler) runtimeStart(w http.ResponseWriter, r *http.Request, raw []byte) {
	actor, err := h.runtimeActor(r)
	if err != nil {
		api.WriteError(w, err)
		return
	}
	var input delegatedStart
	if err := decode(raw, &input); err != nil {
		api.WriteError(w, err)
		return
	}
	if input.UncommittedPatch != "" {
		api.WriteError(w, invalid("Inline patches are unsupported. Share a Git commit or use forkself files send after starting the session."))
		return
	}
	if strings.TrimSpace(input.Prompt) == "" || len(input.Prompt) > 100000 || !contract.EntityID(input.HarnessID).Valid() {
		api.WriteError(w, invalid("Provide a harness and prompt of at most 100000 characters."))
		return
	}
	repo := h.Control.Sessions
	identity := actor.account.Principal.UserID
	if actor.source.ID != "" {
		identity = "runtime:" + actor.source.ID
	}
	var tx pgx.Tx
	out, err := h.mutation.Execute(r.Context(), r, identity, raw, h.now(), func(ctx context.Context, tr pgx.Tx) error {
		tx = tr
		if actor.secret == "" {
			return h.requireScope(ctx, tr, r, actor.account, Account, raw)
		}
		source, err := repo.DelegatingSessionTx(ctx, tr, actor.secret)
		if err != nil {
			return err
		}
		// An explicitly empty grant may not create an ordinary session with
		// default permissions. This does not affect the resident's own timer.
		if source.AutomationScopes != nil && len(*source.AutomationScopes) == 0 {
			return problem(403, "RUNTIME_SCOPE_DENIED", "This credential cannot delegate to another session.")
		}
		if input.ProjectID != "" && input.ProjectID != source.ProjectID || source.DelegationDepth >= 4 || source.ResidentScope == "system" {
			return problem(403, "RUNTIME_SCOPE_DENIED", "This credential cannot delegate outside its execution scope.")
		}
		actor.source = source
		return nil
	}, func(ctx context.Context) (int, any, error) {
		source := actor.source
		user := actor.account.Principal.UserID
		if source.ID != "" {
			user = source.OwnerID
			input.ProjectID = source.ProjectID
		}
		var workspace workspaces.Record
		if input.ProjectID != "" {
			scope := source
			scope.ProjectID, scope.OwnerID = input.ProjectID, user
			w, err := h.resolveRuntimeWorkspace(ctx, tx, scope, input.MachineID, input.WorkspaceID, input.Cwd, source.ID != "" && !input.Worktree)
			if err != nil {
				return 0, nil, err
			}
			workspace = w
			input.MachineID, input.WorkspaceID, input.Cwd = w.MachineID, w.ID, w.Path
		} else if input.MachineID == "" {
			input.MachineID = source.MachineID
		}
		machine, err := h.runtimeMachine(ctx, user, input.MachineID)
		if err != nil {
			return 0, nil, err
		}
		if !targetOnline(machine) {
			return 0, nil, problem(409, "MACHINE_OFFLINE", "The selected Node is offline.")
		}
		cluster := machine.Kind == "kubernetes_cluster"
		if err := machine.CheckOpenHarness(input.HarnessID); err != nil {
			return 0, nil, err
		}
		if source.ID != "" && input.ModelID != "" && !cluster {
			catalogs, err := h.Control.Fleet.DelegationCatalogs(ctx, []string{machine.ID}, input.HarnessID)
			if err != nil {
				return 0, nil, err
			}
			catalog := catalogs[machine.ID]
			if catalog.State == "cached" && catalog.ModelSelection && !slices.ContainsFunc(catalog.Models, func(m fleet.DelegationModel) bool { return m.ID == input.ModelID }) {
				return 0, nil, problem(409, "MODEL_UNAVAILABLE", "Model missing from this machine's catalog. Check forkself session targets --inspect "+input.HarnessID+" --format json or refresh the catalog. Specify effort separately with --option KEY=VALUE.")
			}
		}
		if input.ProjectID == "" {
			if input.WorkspaceID != "" {
				return 0, nil, invalid("Only project sessions can select a workspace by ID.")
			}
			if machine.ID == source.MachineID {
				input.WorkspaceID = source.WorkspaceID
				if input.Cwd == "" {
					input.Cwd = source.Cwd
				}
			} else if input.Cwd == "" && machine.OwnerID == user && len(machine.Roots) > 0 {
				input.Cwd = machine.Roots[0]
			}
		}
		endpoint := ""
		if machine.AIBRuntime {
			endpoint = machine.ControllerURL
			if endpoint == "" {
				endpoint = h.security.publicOrigin
			}
			if endpoint == "" {
				return 0, nil, invalid("The Node must report controllerUrl before using the session runtime.")
			}
		}
		id := newID("session_")
		path, origin := "", ""
		if input.Worktree {
			if !machine.AIBRuntime {
				return 0, nil, problem(409, "WORKTREE_UNAVAILABLE", "The Node does not advertise worktree support.")
			}
			if workspace.AutoDirectory && !workspace.HasGit {
				return 0, nil, problem(409, "WORKTREE_UNAVAILABLE", "Initialize the remote Git repository explicitly before requesting a worktree.")
			}
			path, origin = machine.WorktreePath(input.Cwd, id, len(workspace.BootstrapManifest) > 0), input.Cwd
		}
		start := sessions.Start{ID: id, DeferredCluster: cluster, OwnerID: user, ProjectID: input.ProjectID, HarnessID: input.HarnessID, MachineID: machine.ID, WorkspaceID: input.WorkspaceID,
			ParentSessionID: source.ID, ExpectedWorktreePath: path, RuntimeEndpoint: endpoint,
			Target:      sessions.Instance{MachineID: machine.ID, InstanceID: machine.InstanceID},
			Details:     sessions.Details{Cwd: input.Cwd, Title: input.Title, ModelID: input.ModelID, ConfigOptions: input.ConfigOptions, Worktree: input.Worktree, WorktreeSourceCwd: origin, RoutedCrossMachine: source.ID != "" && machine.ID != source.MachineID},
			OpenPayload: map[string]any{"cwd": input.Cwd, "harnessId": input.HarnessID, "projectId": input.ProjectID, "modelId": input.ModelID, "configOptions": input.ConfigOptions, "worktree": input.Worktree},
		}
		var value sessions.Session
		if actor.secret != "" {
			start.Details.DelegationDepth = source.DelegationDepth + 1
			if inheritDelegatedApproval(source, start) {
				start.Details.AutoApprove = true
				start.OpenPayload["autoApprove"] = true
			}
			value, err = h.Control.StartAutomation(ctx, start, h.now())
		} else {
			value, err = h.Control.StartSession(ctx, actor.account.Principal, start, h.now())
		}
		if err != nil {
			return 0, nil, err
		}
		envelope := sessions.InboxEntry{Kind: "message", SenderUserID: user, Source: "delegation", Text: input.Prompt}
		if caseID := value.ActiveWorkCaseID; caseID != "" {
			if h.JoinWorkDelegate == nil {
				return 0, nil, problem(503, "WORK_STORE_UNAVAILABLE", "Case delegation is unavailable.")
			}
			if err := h.JoinWorkDelegate(ctx, tx, source.ProjectID, user, caseID, source.ID, value.ID); err != nil {
				return 0, nil, err
			}
			envelope.Source = "work_case"
			envelope.Attributes, err = json.Marshal(map[string]string{"workCaseId": caseID})
			if err != nil {
				return 0, nil, err
			}
		}
		entry, change, err := repo.EnqueueInboxTx(ctx, tx, value.ID, digest([]byte(identity+"\n"+r.Header.Get("Idempotency-Key"))), envelope, h.now())
		if err != nil {
			return 0, nil, err
		}
		h.changes(r.WithContext(ctx), change)
		watched := source.ID != "" && (input.Watch == nil || *input.Watch)
		if watched {
			err = repo.PutWatchTx(ctx, tx, value.ID, sessions.Watch{WatcherSessionID: source.ID, CreatedAt: h.now()})
			if err != nil {
				return 0, nil, err
			}
		}
		response := map[string]any{"session": value, "watching": watched, "envelopeId": entry.ID}
		if cluster {
			response["queued"] = true
			response["hint"] = "Waiting for an available cluster worker. End this turn to release capacity."
		}
		if workspace.ID != "" {
			response["logicalWorkspaceId"] = workspace.LogicalWorkspaceID
			if workspace.AutoDirectory {
				response["autoDirectory"] = true
			}
		}
		if value.Hibernated && value.ActiveWorkCaseID != "" {
			response["queued"] = true
			response["hint"] = "Waiting for a Session slot. End this turn to release it. Use session watch to receive the result."
		}
		return 201, response, nil
	})
	respond(w, out.Status, out.Body, err)
}
