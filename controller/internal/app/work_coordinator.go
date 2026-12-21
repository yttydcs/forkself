package app

import (
	"context"
	"errors"
	"slices"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/capabilities/messaging"
	"github.com/yttydcs/forkself/controller/internal/contract"
	"github.com/yttydcs/forkself/controller/internal/control/fleet"
	"github.com/yttydcs/forkself/controller/internal/control/sessions"
	"github.com/yttydcs/forkself/controller/internal/pgutil"
)

func defaultCoordinatorID(project string) string { return "agt_case_default_" + project }

// The caller holds the project lock. Create the slot, open command and first
// inbox entry in one transaction so a failed admission leaves no empty root.
func (m *messagePorts) openDefaultCoordinator(ctx context.Context, tx pgx.Tx, in messaging.DeliveryInput) (target, skipped string, err error) {
	item := in.Interaction
	id := defaultCoordinatorID(item.ProjectID)
	var configured bool
	err = tx.QueryRow(ctx, `SELECT EXISTS(SELECT FROM aib_cp_resident_agents
 WHERE project_id=$1 AND record->>'scope'='project' AND record->>'roleKind'='router'
 AND coalesce(record->>'parentAgentId','')='')
 OR EXISTS(SELECT FROM aib_cp_resident_message_changes WHERE change_id=$2)`,
		item.ProjectID, "resident_deleted_"+id).Scan(&configured)
	if err != nil {
		return "", "", err
	}
	if configured {
		return "", "The project coordinator is paused, deleted or unassigned. Check the project's Resident settings.", nil
	}

	now := m.config.Now()
	// Lock the decision against simultaneous replies and route edits before
	// spending a slot. A project member's Case cannot provision an owner agent.
	var pending bool
	err = tx.QueryRow(ctx, `SELECT EXISTS(SELECT FROM aib_interactions i
 JOIN aib_work_cases c ON c.id=i.work_case_id AND c.project_id=i.project_id AND c.created_by=i.owner_id
 JOIN aib_message_routes r ON r.id=$2 AND r.enabled AND r.project_id=i.project_id AND r.owner_id=i.owner_id AND r.delivery_class='interaction'
 JOIN aib_route_targets t ON t.id=$3 AND t.route_id=r.id AND t.target_kind='project_coordinator' AND t.enabled AND NOT t.paused_auth AND t.authorized_by=i.owner_id
 WHERE i.id=$1 AND i.status='open' AND (i.expires_at IS NULL OR i.expires_at>$4)
 AND (i.interaction_kind='agent' OR EXISTS(SELECT FROM aib_cp_session_permissions WHERE session_id=i.subject_id AND request_id=i.request_ref))
 FOR SHARE OF i,r,t)`, item.ID, in.Route.ID, in.Delivery.RouteTargetID, now).Scan(&pending)
	if err != nil {
		return "", "", err
	}
	if !pending {
		return "", "Only pending requests on the project owner's own Cases can start the default coordinator.", nil
	}

	cp := m.app.control
	source, err := cp.Sessions.OwnedTx(ctx, tx, item.OwnerID, item.SubjectID)
	if err != nil {
		return "", "", err
	}
	if source.ProjectID != item.ProjectID || source.AutomationScopes != nil || source.WorkerMachineID != "" || source.WorkspaceID == "" {
		return "", "Configure a project coordinator. The source session cannot supply an independent Resident workspace.", nil
	}
	machine, err := cp.Fleet.LockOwnedHarnessTx(ctx, tx, item.OwnerID, source.MachineID, source.HarnessID, now)
	if err != nil {
		var problem *contract.Problem
		if errors.As(err, &problem) && (problem.Code == "NOT_FOUND" || problem.Code == "MACHINE_OFFLINE" || problem.Code == "HARNESS_UNAVAILABLE") {
			return "", "The coordinator requires the owner's online Node and the source session's available Harness.", nil
		}
		return "", "", err
	}
	endpoint := machine.ControllerURL
	if endpoint == "" {
		endpoint = m.config.PublicOrigin
	}
	if !machine.AIBRuntime || endpoint == "" || source.InstanceID != machine.InstanceID {
		return "", "The coordinator requires an active source Node with a configured session runtime.", nil
	}
	// Refresh the execution fields under lock. Token and status updates on a
	// busy source can change its version without invalidating the workspace.
	var cwd, workspace, model string
	err = tx.QueryRow(ctx, `SELECT w.path,w.id,coalesce(s.meta#>>'{session,modelId}','') FROM aib_cp_workspaces w
 JOIN aib_cp_sessions s ON s.workspace_id=w.id AND s.machine_id=w.machine_id AND s.project_id=w.project_id
 WHERE s.id=$1 AND s.owner_id=$2 AND s.project_id=$3 AND s.machine_id=$4 AND s.instance_id=$5 AND s.harness_id=$6
 AND s.worker_machine_id IS NULL AND s.meta->'automationScopes' IS NULL
 AND w.status='ready' AND NOT w.deleted AND NOT w.needs_rebuild AND w.pending_command_id IS NULL AND w.worker_machine_id IS NULL
 AND `+eligibleWorkSession+` FOR SHARE OF w,s`, source.ID, item.OwnerID, item.ProjectID,
		machine.ID, machine.InstanceID, source.HarnessID).Scan(&cwd, &workspace, &model)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return "", "", err
	}
	windows := machine.OS == "windows"
	if err != nil || !slices.ContainsFunc(machine.Roots, func(root string) bool { return contract.MachinePathWithin(cwd, root, windows) }) {
		return "", "Choose a ready project workspace within the owner's Node roots for the coordinator.", nil
	}
	if model != "" {
		// The current session is the authority on Nodes without a catalog.
		// Never substitute another model if the Node has withdrawn this one.
		instance := fleet.Instance{MachineID: machine.ID, InstanceID: machine.InstanceID}
		if _, _, err := cp.Fleet.CaseChoicesTx(ctx, tx, instance, source.HarnessID, model, ""); err != nil {
			var problem *contract.Problem
			if errors.As(err, &problem) && problem.Code == "MODEL_UNAVAILABLE" {
				return "", "The source model is unavailable. Configure a project coordinator with a current model.", nil
			}
			return "", "", err
		}
	}
	// Use only this session's execution identity. Do not copy approval,
	// device, provider configuration or automation grants into the new role.
	details := sessions.ResidentDetails{Name: "项目总控", RoleKind: "router", Enabled: true, SortOrder: 1000000,
		Description: "跟进项目里尚未处理的 Case 问题和权限请求，不代替用户审批。",
		Cwd:         cwd, HarnessID: source.HarnessID, ModelID: model}
	agent, _, err := cp.Sessions.CreateResidentTx(ctx, tx, sessions.Resident{ID: id, Scope: "project",
		ProjectID: item.ProjectID, OwnerID: item.OwnerID, MachineID: machine.ID, Details: details}, now)
	if err != nil {
		return "", "", err
	}
	out, err := cp.Sessions.RolloverTx(ctx, tx, sessions.Rollover{
		AgentID: agent.ID, OwnerID: agent.OwnerID, ExpectedEpoch: agent.Epoch, Target: source.Target(),
		WorkspaceID: workspace, RuntimeEndpoint: endpoint,
		OpenPayload: map[string]any{"projectId": item.ProjectID, "cwd": cwd, "scopeCwd": cwd, "title": details.Name,
			"harnessId": details.HarnessID, "modelId": details.ModelID, "autoApprove": false},
	}, now)
	if err != nil {
		// Keep the due reminder pending while the existing inbox workers
		// wait for a background slot. The enclosing transaction rolls back.
		var problem *contract.Problem
		if errors.As(err, &problem) && (problem.Code == "SESSION_BUDGET" || problem.Code == "NO_CAPACITY" || problem.Code == "ACCOUNT_BUSY") {
			return "", "", messaging.ErrInboxBackpressure
		}
		return "", "", err
	}
	pgutil.AfterCommit(ctx, func() { cp.Publish(out.Changes) })
	return out.Session.ID, "", nil
}
