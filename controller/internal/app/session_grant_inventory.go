package app

import (
	"context"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/control/sessions"
)

// A delegated grant is usable only while every link back to an administrator's
// direct grant is live. Resolve the chain for both access and the Settings view.
const liveGrantsSQL = `WITH RECURSIVE eligible AS (
 SELECT g.* FROM aib_cp_session_capabilities g
 JOIN aib_cp_users u ON u.id=g.owner_id
 WHERE g.owner_id=$1 AND g.granted_by=$1 AND (g.expires_at IS NULL OR g.expires_at>$2)
 AND (u.is_site_admin OR (g.parent_grant_id IS NULL AND g.capability NOT LIKE 'platform.%'))
 AND (g.project_id='' OR EXISTS (SELECT FROM aib_cp_project_members m
    WHERE m.project_id=g.project_id AND m.user_id=g.owner_id AND m.role IN ('owner','admin','editor')))
 AND ((g.subject_kind='session' AND EXISTS (SELECT FROM aib_cp_sessions s WHERE s.id=g.subject_id
    AND s.owner_id=g.owner_id AND s.project_id=g.project_id AND coalesce(s.resident_id,'')=''
    AND s.archived_at IS NULL AND s.status NOT IN ('closing','closed')))
  OR (g.subject_kind='resident' AND EXISTS (SELECT FROM aib_cp_resident_agents a WHERE a.id=g.subject_id
    AND a.owner_id=g.owner_id AND a.project_id=g.project_id AND coalesce(a.record->>'runtimeWorkspaceId','')=''
    AND (g.bound_session_id='' OR (a.active_session_id=g.bound_session_id AND a.epoch=g.bound_epoch)))))
 ),
 live_grants AS (
 SELECT * FROM eligible WHERE parent_grant_id IS NULL
 UNION ALL
 SELECT g.* FROM eligible g JOIN live_grants p ON p.grant_id=g.parent_grant_id AND p.capability='platform.admin'
 WHERE p.subject_kind='session' OR EXISTS (SELECT FROM aib_cp_resident_agents a WHERE a.id=p.subject_id AND a.record->>'enabled'='true')
 ) `

func (m *messagePorts) grantInventory(ctx context.Context, tx pgx.Tx, owner string, admin bool, now time.Time, issuer *sessions.Session) (any, error) {
	caps := make([]sessionCapability, 0, len(capabilityCatalog))
	for _, c := range capabilityCatalog {
		if !c.Platform || admin {
			caps = append(caps, c)
		}
	}
	if issuer == nil || sessionScriptsEligible(*issuer) {
		project := ""
		if issuer != nil {
			project = issuer.ProjectID
		}
		scriptCaps, err := projectScriptCapabilities(ctx, tx, owner, project)
		if err != nil {
			return nil, err
		}
		caps = append(caps, scriptCaps...)
	}
	rows, err := tx.Query(ctx, `SELECT kind,id,coalesce(nullif(name,''),id),project_id FROM (
 SELECT 'session' AS kind,id,meta#>>'{session,title}' AS name,project_id,updated_at
 FROM aib_cp_sessions WHERE owner_id=$1 AND coalesce(resident_id,'')='' AND status NOT IN ('closed','closing') AND archived_at IS NULL
 AND NOT (meta->'session' ? 'caseExecution') AND coalesce(meta#>>'{session,caseRole}','')<>'reviewer'
 AND coalesce(meta#>>'{session,automationTargetScope}','')<>'global'
 AND (project_id='' OR coalesce(meta#>>'{session,automationTargetScope}','')<>'personal')
 AND (NOT (meta ? 'automationScopes') OR meta->'automationScopes'='["automation_config"]'::jsonb)
 UNION ALL
 SELECT 'resident',id,record->>'name',project_id,updated_at FROM aib_cp_resident_agents
 WHERE owner_id=$1 AND record->>'scope' IN ('personal','project') AND coalesce(record->>'runtimeWorkspaceId','')=''
 ) targets WHERE project_id='' OR EXISTS (SELECT FROM aib_cp_project_members p WHERE p.project_id=targets.project_id AND p.user_id=$1 AND p.role IN ('owner','admin','editor'))
 ORDER BY kind,updated_at DESC,id`, owner)
	if err != nil {
		return nil, err
	}
	targets, err := pgx.CollectRows(rows, pgx.RowToStructByPos[grantSubject])
	if err != nil {
		return nil, err
	}
	rows, err = tx.Query(ctx, liveGrantsSQL+`SELECT subject_kind,subject_id,capability,CASE WHEN expires_at IS NULL THEN 'always' ELSE 'hour' END,'grant',delegated_by,expires_at
 FROM live_grants
 UNION ALL
 SELECT 'resident',id,'automation_config','always','resident','',NULL FROM aib_cp_resident_agents WHERE owner_id=$1 AND record->'automationScopes' ? 'automation_config'
 UNION ALL
 SELECT 'session',id,'automation_config','always','session','',NULL FROM aib_cp_sessions WHERE owner_id=$1 AND meta->'automationScopes'='["automation_config"]'::jsonb
 ORDER BY 1,2,3,5`, owner, now)
	if err != nil {
		return nil, err
	}
	list, err := pgx.CollectRows(rows, pgx.RowToStructByPos[sessionGrant])
	if err != nil {
		return nil, err
	}
	visible := map[[2]string]bool{}
	for _, t := range targets {
		visible[[2]string{t.Kind, t.ID}] = true
	}
	grants := make([]sessionGrant, 0, len(list))
	visibleCaps := make(map[string]bool, len(caps))
	for _, c := range caps {
		visibleCaps[c.ID] = true
	}
	for _, g := range list {
		if visibleCaps[g.Capability] && visible[[2]string{g.Kind, g.ID}] {
			grants = append(grants, g)
		}
	}
	return map[string]any{"subjects": targets, "capabilities": caps, "grants": grants}, nil
}
