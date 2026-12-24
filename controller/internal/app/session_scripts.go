package app

import (
	"context"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/api"
	"github.com/yttydcs/forkself/controller/internal/capabilities/scripts"
	"github.com/yttydcs/forkself/controller/internal/contract"
	"github.com/yttydcs/forkself/controller/internal/control/sessions"
	"github.com/yttydcs/forkself/controller/internal/pgutil"
)

func sessionScriptsEligible(s sessions.Session) bool {
	// Protocol executions have their own pinned exec nodes and lease checks.
	return s.ProjectID != "" && configurationEligible(s) &&
		(s.AutomationScopes == nil || contract.AllowsModule(*s.AutomationScopes, "scripts"))
}

func scriptScopeError() error {
	return contract.NewProblem(403, "RUNTIME_SCOPE_DENIED", "Only project script metadata, approved runs, and this Session's own run status, logs and approved cancellations are available.")
}

func (n scriptNode) sessionScript(ctx context.Context, secret string, in scripts.Request, rt scripts.Runtime) (int, any, error) {
	a := n.app
	s, err := a.control.Sessions.Runtime(ctx, secret)
	if err != nil {
		return 0, nil, err
	}
	if s.Hibernated || !sessionScriptsEligible(s) {
		return 0, nil, scriptScopeError()
	}
	for k, values := range in.Query {
		if len(values) != 1 {
			return 0, nil, scriptScopeError()
		}
		switch k {
		case "scope":
			if values[0] != "project" {
				return 0, nil, scriptScopeError()
			}
		case "projectId":
			if values[0] != s.ProjectID {
				return 0, nil, scriptScopeError()
			}
		case "afterSeq":
			if in.Action != "logs" {
				return 0, nil, scriptScopeError()
			}
		default:
			return 0, nil, scriptScopeError()
		}
	}
	switch in.Action {
	case "list", "show":
		items, err := projectScripts(ctx, a.data, s.OwnerID, s.ProjectID, in.ID, false)
		if err != nil {
			return 0, nil, err
		}
		if in.Action == "list" {
			return 200, map[string]any{"scripts": items}, nil
		}
		if len(items) != 1 {
			return 0, nil, contract.NewProblem(404, "NOT_FOUND", "Project script not found.")
		}
		d := items[0]
		capability := scriptRunCapability(d.ID, d.Version)
		canRun := false
		if a.messageStore != nil && (d.MachineID == "" || rt.MachineAllowed(scripts.ScriptDetail{}, s.OwnerID, d.MachineID)) {
			err = pgutil.Transact(ctx, a.state, func(tx pgx.Tx) error {
				var err error
				canRun, err = a.sessionCapabilityAccess(ctx, tx, s, capability, n.cfg.Now())
				return err
			})
			if err != nil {
				return 0, nil, err
			}
		}
		return 200, map[string]any{"script": d, "permissions": map[string]any{
			"canEdit": false, "canRun": canRun, "runCapability": capability, "cancelCapability": scriptCancelCapability(d.ID, d.Version),
		}}, nil
	case "run", "status", "logs", "cancel":
	default:
		return 0, nil, scriptScopeError()
	}
	role, err := a.control.Identity.Role(ctx, s.OwnerID, s.ProjectID)
	if err != nil {
		return 0, nil, err
	}
	// Recheck the live session and serialize grant changes with the mutation.
	authorize := func(ctx context.Context, tx pgx.Tx, scope, project, capability string) (sessions.Session, error) {
		current, err := a.control.Sessions.DelegatingSessionTx(ctx, tx, secret)
		if err != nil {
			return sessions.Session{}, err
		}
		if current.Hibernated || !sessionScriptsEligible(current) || current.ID != s.ID || current.OwnerID != s.OwnerID || current.ProjectID != s.ProjectID || scope != "project" || project != current.ProjectID {
			return sessions.Session{}, scriptScopeError()
		}
		if err := pgutil.LockTransactionKey(ctx, tx, "session-grants", current.OwnerID); err != nil {
			return sessions.Session{}, err
		}
		return current, a.requireSessionCapability(ctx, tx, current, capability, n.cfg.Now())
	}
	actor := scripts.Actor{
		UserID: s.OwnerID, Automated: true, Write: in.Action == "run" || in.Action == "cancel",
		Origin: scripts.Origin{SessionID: s.ID},
		// The process receives no general-purpose platform modules via this grant.
		Scopes: []string{},
		Access: func(scope, _, project string) (string, error) {
			if scope != "project" || project != s.ProjectID {
				return "", contract.NewProblem(404, "NOT_FOUND", "Project script not found.")
			}
			return string(role), nil
		},
		AuthorizeCancelTx: func(ctx context.Context, tx pgx.Tx, run scripts.ScriptRun) error {
			_, err := authorize(ctx, tx, run.Scope, run.ProjectID, scriptCancelCapability(run.ScriptID, run.ScriptVersion))
			return err
		},
		AuthorizeRunTx: func(ctx context.Context, tx pgx.Tx, d scripts.ScriptDetail, machine string) (string, error) {
			current, err := authorize(ctx, tx, d.Scope, d.ProjectID, scriptRunCapability(d.ID, d.Version))
			if err != nil {
				return "", err
			}
			if machine == "" {
				machine = d.MachineID
				if machine == "" {
					machine = current.MachineID
				}
			}
			if err := scriptSessionMachine(ctx, tx, current, d.MachineID, machine); err != nil {
				return "", err
			}
			return machine, nil
		},
	}
	return n.store.Dispatch(ctx, actor, in, api.EntityReplayLedger("scripts.run"))
}

func scriptSessionMachine(ctx context.Context, tx pgx.Tx, s sessions.Session, fixed, machine string) error {
	if machine == "" || (fixed != "" && machine != fixed) {
		return scriptScopeError()
	}
	var allowed bool
	err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT FROM aib_cp_machines m
 WHERE m.id=$1 AND m.owner_id=$2 AND NOT m.revoked AND m.record#>>'{machine,scriptExecution}'='true'
 AND ($4 OR EXISTS(SELECT FROM aib_cp_workspaces WHERE project_id=$3 AND machine_id=m.id AND NOT deleted AND status='ready')
 OR EXISTS(SELECT FROM aib_cp_locations WHERE project_id=$3 AND machine_id=m.id))
 FOR SHARE OF m)`, machine, s.OwnerID, s.ProjectID, fixed != "").Scan(&allowed)
	if err != nil {
		return err
	}
	if !allowed {
		return contract.NewProblem(403, "SCRIPT_MACHINE_FORBIDDEN", "Use the configured script device or an eligible device you own in this project.")
	}
	return nil
}

// A queued run might outlive a temporary grant. Check it again at scheduling
// and before handing the payload to a Node, without persisting any Session token.
func (n scriptNode) sessionScriptStillGranted(ctx context.Context, run scripts.ScriptRun) bool {
	return pgutil.Transact(ctx, n.app.state, func(tx pgx.Tx) error {
		s, err := n.app.control.Sessions.OwnedTx(ctx, tx, run.TriggeredByUser, run.TriggeredBySessionID)
		if err != nil {
			return err
		}
		if !sessionScriptsEligible(s) || run.ProjectID != s.ProjectID || run.Scope != "project" || s.ArchivedAt != nil || s.Status == "closing" || s.Status == "closed" {
			return scriptScopeError()
		}
		var fixed string
		if err := tx.QueryRow(ctx, `SELECT machine_id FROM aib_scripts WHERE id=$1 AND scope='project' AND project_id=$2 AND version=$3`, run.ScriptID, run.ProjectID, run.ScriptVersion).Scan(&fixed); err != nil {
			return err
		}
		if err := scriptSessionMachine(ctx, tx, s, fixed, run.RequestedMachine); err != nil {
			return err
		}
		return n.app.requireSessionCapability(ctx, tx, s, scriptRunCapability(run.ScriptID, run.ScriptVersion), n.cfg.Now())
	}) == nil
}
