package app

import (
	"context"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/contract"
	"github.com/yttydcs/forkself/controller/internal/control/sessions"
	"github.com/yttydcs/forkself/controller/internal/pgutil"
)

// Match the order used by the inline approval path: lock the current session,
// resolve its pending decision, then take the per-owner grant lock. This makes
// an edit in Settings and an answer on another device a single decision.
func (m *messagePorts) updateSessionGrant(ctx context.Context, tx pgx.Tx, owner string, t grantSubject, activeID string, change grantEdit, now time.Time, issuer *sessions.Session) error {
	var live bool
	if activeID != "" {
		err := tx.QueryRow(ctx, `SELECT status NOT IN ('closed','closing','error','interrupted') AND archived_at IS NULL
    FROM aib_cp_sessions WHERE id=$1 AND owner_id=$2 AND project_id=$3 FOR UPDATE`, activeID, owner, t.ProjectID).Scan(&live)
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
	}
	var pendingID string
	err := tx.QueryRow(ctx, `WITH pending AS (
 UPDATE aib_interactions SET status='superseded',version=version+1,updated_at=$6
 WHERE owner_id=$1 AND project_id=$2 AND subject_kind='session' AND event_type=$3 AND status='open'
 AND (($4='session' AND subject_id=$5 AND details->>'requesterResidentId'='')
   OR ($4='resident' AND details->>'requesterResidentId'=$5))
 AND ((details->>'configurationAction'='access' AND (coalesce(details->>'capability','automation_config')=$7 OR ($7='platform.admin' AND $8<>'revoke')))
   OR (details->>'configurationAction'='route' AND $7='automation_config' AND $8='revoke'))
 RETURNING id,subject_id,details
 )
 SELECT coalesce(max(p.id),'') FROM pending p
 JOIN aib_cp_sessions s ON s.id=p.subject_id AND s.resident_epoch::text=p.details->>'requesterEpoch'
 WHERE s.id=$9 AND p.details->>'configurationAction'='access'
 AND (coalesce(s.resident_id,'')='' OR EXISTS(SELECT FROM aib_cp_resident_agents a
     WHERE a.id=s.resident_id AND a.active_session_id=s.id AND a.epoch=s.resident_epoch AND a.record->>'enabled'='true'))`,
		owner, t.ProjectID, sessionConfigurationEvent, t.Kind, t.ID, now, change.Capability, change.Mode, activeID).Scan(&pendingID)
	if err != nil {
		return err
	}
	if err := editGrant(ctx, tx, owner, t, change.Capability, change.Mode, now, nil, issuer); err != nil {
		return err
	}
	var changes contract.CommittedChanges
	if live && pendingID != "" {
		cap, _ := findCapability(change.Capability)
		message := "「" + cap.Name + "」已授权。请用 forkself automation permissions 核对当前授权范围和期限，继续之前的工作。"
		if change.Mode == "revoke" {
			message = "「" + cap.Name + "」的授权申请已取消，请勿重复申请。"
		}
		_, changes, err = m.app.control.Sessions.EnqueueInboxTx(ctx, tx, activeID, "interaction_"+pendingID, sessions.InboxEntry{Kind: "message", Source: "interaction:" + pendingID, Text: message}, now)
		if err != nil {
			return err
		}
	}
	pgutil.AfterCommit(ctx, func() { m.app.control.Publish(append(changes, questionChange(owner)...)) })
	return nil
}
