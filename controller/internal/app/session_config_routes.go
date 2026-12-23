package app

import (
	"context"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/capabilities/messaging"
	"github.com/yttydcs/forkself/controller/internal/control/sessions"
	"github.com/yttydcs/forkself/controller/internal/pgutil"
)

type routePreview = messaging.ConversationRoutePreview

func (m *messagePorts) sessionConfigRoute(ctx context.Context, tx pgx.Tx, s sessions.Session, sourceID, residentID, chatID string, apply bool) (routePreview, error) {
	var out routePreview
	scope := messageSessionScope(s)
	if s.OwnerID == "" || scope != "personal" && scope != "project" || (scope == "project") != (s.ProjectID != "") {
		return out, messagingDenied()
	}
	if err := lockMessagingScope(ctx, tx, s.OwnerID, scope, s.ProjectID); err != nil {
		return out, err
	}
	var target messaging.MessageTargetAsset
	var role string
	var updated time.Time
	query := `SELECT owner_id, project_id, record->>'scope', record->>'name', updated_at,
 coalesce((SELECT role FROM aib_cp_project_members WHERE project_id=$2 AND user_id=$4),'')
 FROM aib_cp_resident_agents WHERE id=$1 AND project_id=$2 AND record->>'scope'=$3
 AND (owner_id=$4 OR ($3='project' AND NOT (record ? 'boundSession'))) AND record->>'enabled'='true'`
	if apply {
		query += " FOR SHARE"
	}
	err := tx.QueryRow(ctx, query, residentID, s.ProjectID, scope, s.OwnerID).
		Scan(&target.Owner, &target.Project, &target.Scope, &target.Name, &updated, &role)
	if errors.Is(err, pgx.ErrNoRows) {
		return out, messagingDenied()
	}
	if err != nil {
		return out, err
	}
	roles := map[string]string{s.ProjectID: role}
	actor := messaging.Actor{UserID: s.OwnerID, Write: true, Role: func(scope, owner, project string) string {
		return roleFor(s.OwnerID, false, roles, scope, owner, project)
	}}
	out = routePreview{SourceID: sourceID, ResidentID: residentID, ChatID: chatID, ResidentName: target.Name,
		ResidentUpdatedAt: updated.UTC().Format(time.RFC3339Nano)}
	err = m.store.ConversationRouteTx(ctx, tx, actor, target, &out, apply)
	if err == nil && apply && out.ExistingRouteID == "" {
		pgutil.AfterCommit(ctx, func() { m.store.RefreshConsumerIndexAfterWrite(context.Background()) })
	}
	return out, err
}
