package messaging

import (
	"context"

	"github.com/jackc/pgx/v5"
)

func IsWorkSessionTarget(kind string) bool {
	return kind == "case_owner" || kind == "project_coordinator"
}

func DefaultCaseRouteID(project string) string { return "route_case_default_" + project }

func projectInteractionPolicy() RoutePolicy {
	return RoutePolicy{DelaySessionSeconds: 60, DelayExternalSeconds: 180}
}

// Install a normal editable route. An existing custom route, including a disabled
// one, is an explicit user choice and takes precedence during the initial upgrade.
func (s *Store) InitializeCaseRouteTx(ctx context.Context, tx pgx.Tx, project, owner string) error {
	var configured bool
	err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM aib_message_routes r JOIN aib_route_targets t ON t.route_id=r.id
 WHERE r.project_id=$1 AND r.scope='project' AND t.target_kind IN ('case_owner','project_coordinator'))`, project).Scan(&configured)
	if err != nil || configured {
		return err
	}
	now := s.now()
	rt := MessageRoute{
		ID: DefaultCaseRouteID(project), Scope: "project", ProjectID: project, OwnerID: owner,
		Name: "Case 决策与权限提醒", Description: "跟进未处理的 Case 问题和权限请求。",
		DeliveryClass: "interaction", Enabled: true, Version: 1, CreatedAt: now, UpdatedAt: now,
	}
	rt.Policy, err = NormalizeRoutePolicy(RoutePolicy{})
	if err != nil {
		return err
	}
	sources := []RouteSourceInput{{
		SourceKind: "project_sessions", SourceRef: project,
		EventTypes: []string{"agent.question", "session.permission.requested"},
		Filter:     EventFilterConfig{Equals: map[string]string{"payload.caseInteraction": "true"}},
	}}
	targets := []RouteTargetInput{{TargetKind: "case_owner", TargetID: project}, {TargetKind: "project_coordinator", TargetID: project}}
	rt.Sources, rt.Targets, err = s.routeBindings(ctx, Actor{UserID: owner, Write: true}, rt, MessageRouteInput{Sources: &sources, Targets: &targets}, RouteHooks{})
	if err != nil {
		return err
	}
	return insertRouteTx(ctx, tx, rt)
}

func insertRouteTx(ctx context.Context, tx pgx.Tx, rt MessageRoute) error {
	if err := LockRouteMessageAssets(ctx, tx, rt.Sources, rt.Targets); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `INSERT INTO aib_message_routes
 (id,scope,project_id,owner_id,name,description,delivery_class,enabled,policy,version,created_at,updated_at)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$11)`,
		rt.ID, rt.Scope, rt.ProjectID, rt.OwnerID, rt.Name, rt.Description, rt.DeliveryClass, rt.Enabled, rt.Policy, rt.Version, rt.CreatedAt); err != nil {
		return err
	}
	for _, b := range rt.Sources {
		if _, err := tx.Exec(ctx, `INSERT INTO aib_route_sources
 (id,route_id,source_kind,source_ref,emitter_mode,event_types,severities,filter,created_at)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
			b.ID, rt.ID, b.SourceKind, b.SourceRef, b.EmitterMode, b.EventTypes, b.Severities, b.Filter, b.CreatedAt); err != nil {
			return err
		}
	}
	for _, t := range rt.Targets {
		if _, err := tx.Exec(ctx, `INSERT INTO aib_route_targets
 (id,route_id,target_kind,target_id,target_config,authorized_by,enabled,paused_auth,allowed_scopes,created_at,updated_at)
 VALUES($1,$2,$3,$4,$5,$6,$7,false,$8,$9,$9)`,
			t.ID, rt.ID, t.TargetKind, t.TargetID, t.TargetConfig.Stored(), t.AuthorizedBy, t.Enabled, t.AllowedScopes, t.CreatedAt); err != nil {
			return err
		}
	}
	return nil
}
