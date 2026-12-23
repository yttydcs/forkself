package app

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/api"
	"github.com/yttydcs/forkself/controller/internal/api/controlhttp"
	"github.com/yttydcs/forkself/controller/internal/api/messaginghttp"
	"github.com/yttydcs/forkself/controller/internal/capabilities/messaging"
	"github.com/yttydcs/forkself/controller/internal/capabilities/scripts"
	"github.com/yttydcs/forkself/controller/internal/contract"
	"github.com/yttydcs/forkself/controller/internal/control/sessions"
)

func (a *App) registerTimers(workers context.Context, r api.Registrar, h *controlhttp.Handler, mutation api.Mutation, now func() time.Time) {
	timers := messaging.Timers{Store: a.messageStore, NextCron: scripts.NextCronFire, Authorized: timerAuthorized}
	messaginghttp.RegisterTimers(r, messaginghttp.TimerHandler{Timers: timers, Mutation: mutation, Now: now,
		Authorize: func(req *http.Request) (messaging.TimerScope, api.Reauthorize, error) {
			return a.authorizeTimer(req, h)
		}})
	a.start(workers, time.Second, timers.Advance)
}

func timerScope(s sessions.Session) messaging.TimerScope {
	scope := messaging.TimerScope{OwnerID: s.OwnerID, ProjectID: s.ProjectID, TargetKind: "session", TargetID: s.ID}
	if s.ResidentID != "" {
		scope.TargetKind, scope.TargetID = "resident_agent", s.ResidentID
	}
	return scope
}

func (a *App) authorizeTimer(r *http.Request, h *controlhttp.Handler) (messaging.TimerScope, api.Reauthorize, error) {
	var scope messaging.TimerScope
	if project := r.PathValue("projectId"); project != "" || strings.HasPrefix(r.Pattern, r.Method+" /api/v1/my/timers") {
		actor, err := h.Actor(r, "")
		if err != nil {
			return scope, nil, err
		}
		if actor.PAT {
			return scope, nil, messagingDenied()
		}
		scope.OwnerID, scope.ProjectID = actor.Principal.UserID, project
		return scope, func(ctx context.Context, tx pgx.Tx) error {
			if project == "" {
				return lockMessagingScope(ctx, tx, scope.OwnerID, "personal", "")
			}
			return a.control.Identity.AuthorizeProjectWriteTx(ctx, tx, scope.OwnerID, project)
		}, nil
	}
	secret, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	if !ok || len(r.Header.Values("Authorization")) != 1 {
		return scope, nil, messagingDenied()
	}
	repo := a.control.Sessions
	source, err := repo.Runtime(r.Context(), secret)
	if err != nil {
		return scope, nil, err
	}
	if source.CaseExecution != nil || source.ResidentScope == "system" {
		return scope, nil, messagingDenied()
	}
	scope = timerScope(source)
	return scope, func(ctx context.Context, tx pgx.Tx) error {
		current, err := repo.RuntimeTx(ctx, tx, secret, r.Method == http.MethodPost)
		if err != nil {
			return err
		}
		if current.ID != source.ID || timerScope(current) != scope || current.CaseExecution != nil {
			return messagingDenied()
		}
		authorized, err := timerRecipient(ctx, tx, scope, current.ID)
		if err != nil {
			return err
		}
		if !authorized {
			return messagingDenied()
		}
		return nil
	}, nil
}

func timerAuthorized(ctx context.Context, tx pgx.Tx, scope messaging.TimerScope) (bool, error) {
	return timerRecipient(ctx, tx, scope, "")
}

// Mirrors sessions.Resident.sessionScopes. The session's own allowlist is
// checked independently for both role timers and pre-promotion timers.
const residentTimerAccess = `(a.record->'automationScopes' IS NULL OR a.record->'automationScopes' ? 'sessions'
 OR (a.record->>'scope'='project' AND coalesce(a.record->>'runtimeWorkspaceId','')=''
 AND s.parent_session_id IS NULL AND coalesce((s.meta#>>'{session,delegationDepth}')::int,0)=0
 AND a.record->'automationScopes'='["automation_config"]'::jsonb))`

func timerRecipient(ctx context.Context, tx pgx.Tx, scope messaging.TimerScope, current string) (bool, error) {
	if err := lockMessagingScope(ctx, tx, scope.OwnerID, scope.Space(), scope.ProjectID); err != nil {
		var denied *contract.Problem
		if errors.As(err, &denied) && denied.Status == 403 {
			return false, nil
		}
		return false, err
	}
	session := scope.TargetID
	if scope.TargetKind == "resident_agent" {
		// A delegated specialist may schedule itself without receiving the broad
		// sessions grant. Restrict this exception to its own managed workspace.
		err := tx.QueryRow(ctx, `SELECT a.active_session_id FROM aib_cp_resident_agents a
 JOIN aib_cp_sessions s ON s.id=a.active_session_id AND s.resident_id=a.id AND s.owner_id=a.owner_id AND s.project_id=a.project_id
 WHERE a.id=$1 AND a.owner_id=$2 AND a.project_id=$3 AND a.record->>'scope'=$4 AND a.record->>'enabled'='true'
 AND s.archived_at IS NULL AND s.status NOT IN ('closed','closing','error','interrupted') AND s.meta#>>'{session,caseExecution,caseId}' IS NULL
 AND ((`+residentTimerAccess+`
 AND (s.meta->'automationScopes' IS NULL OR s.meta->'automationScopes' ? 'sessions'))
 OR (a.record->>'runtimeWorkspaceId'=s.workspace_id AND s.workspace_id<>'' AND a.record->'automationScopes'='[]'::jsonb AND s.meta->'automationScopes'='[]'::jsonb)
 OR ($4='personal' AND a.record->>'roleKind'='router' AND coalesce(a.record->>'parentAgentId','')=''))`,
			scope.TargetID, scope.OwnerID, scope.ProjectID, scope.Space()).Scan(&session)
		if errors.Is(err, pgx.ErrNoRows) {
			return false, nil
		}
		if err != nil || current != "" && current != session {
			return false, err
		}
		if !scope.StartsSession() {
			return true, nil
		}
	} else if scope.TargetKind != "session" || current != "" && current != session {
		return false, nil
	}
	var eligible bool
	// A pre-promotion timer keeps its original Session target. It never follows
	// the new role on rollover, and disabling the role still stops delivery.
	err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT FROM aib_cp_sessions s WHERE s.id=$1 AND s.owner_id=$2 AND s.project_id=$3
 AND `+eligibleWorkSession+`
 AND (s.resident_id IS NULL OR EXISTS (SELECT FROM aib_cp_resident_agents a WHERE a.id=s.resident_id AND a.active_session_id=s.id
 AND a.owner_id=s.owner_id AND a.project_id=s.project_id AND a.record->>'scope'=$4 AND a.record->>'enabled'='true'
 AND `+residentTimerAccess+`))
 AND (NOT $5::boolean OR (coalesce((s.meta#>>'{session,delegationDepth}')::int,0)<4
 AND coalesce((s.meta#>>'{session,worktree}')::boolean,false)=false
 AND (s.project_id='' OR s.workspace_id<>''))))`, session, scope.OwnerID, scope.ProjectID, scope.Space(), scope.StartsSession()).Scan(&eligible)
	return eligible, err
}
