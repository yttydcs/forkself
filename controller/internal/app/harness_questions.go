package app

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/capabilities/messaging"
	"github.com/yttydcs/forkself/controller/internal/control/sessions"
	"github.com/yttydcs/forkself/controller/internal/pgutil"
)

// Walk the actual delegation links. Unavailable ancestors can be skipped,
// but a broken account or project boundary ends the chain.
const questionAncestors = `WITH RECURSIVE chain(id,parent,path) AS (
 SELECT child.id,child.parent_session_id,ARRAY[child.id] FROM aib_cp_sessions child
 WHERE child.id=i.subject_id AND child.project_id=i.project_id AND child.owner_id=i.owner_id
 AND child.meta->>'openHarnessQuestion'=i.request_ref
 AND child.archived_at IS NULL AND child.status NOT IN ('closed','closing','error','interrupted')
 AND (i.project_id='' OR EXISTS (SELECT FROM aib_cp_project_members pm WHERE pm.project_id=i.project_id AND pm.user_id=i.owner_id AND pm.role<>'viewer'))
 AND (i.work_case_id='' OR EXISTS (SELECT FROM aib_work_cases w JOIN aib_work_sessions ws ON ws.case_id=w.id
   WHERE w.id=i.work_case_id AND w.project_id=i.project_id AND w.status IN ('open','active') AND ws.session_id=i.subject_id))
 UNION ALL
 SELECT p.id,p.parent_session_id,c.path||p.id FROM chain c JOIN aib_cp_sessions p ON p.id=c.parent
 WHERE p.project_id=i.project_id AND p.owner_id=i.owner_id AND NOT p.id=ANY(c.path)
)
SELECT s.id FROM chain c JOIN aib_cp_sessions s ON s.id=c.id
 WHERE s.id<>i.subject_id AND ` + eligibleWorkSession + `
 AND s.meta#>>'{session,capabilities,prompt}'='true'
 AND s.meta#>>'{session,accountFailureHold}' IS DISTINCT FROM 'true'`

const currentParent = questionAncestors + `
 AND s.id=i.details->>'parentSessionId'
 AND EXISTS(SELECT FROM aib_cp_session_receipts b WHERE b.session_id=s.id AND b.kind='inbox'
    AND b.receipt_id='parent_'||i.id)`

const missingParentResponder = ` FROM aib_interactions i
 WHERE i.status='open' AND i.case_owner_reply AND i.case_stage='parent_session'
 AND (i.expires_at IS NULL OR i.expires_at>$1)
 AND NOT EXISTS (` + currentParent + `)`

func lockHarnessQuestion(ctx context.Context, tx pgx.Tx, item messaging.MessageInteraction) (bool, error) {
	var live bool
	err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT FROM aib_cp_sessions
 WHERE id=$1 AND owner_id=$2 AND project_id=$3 AND meta->>'openHarnessQuestion'=$4
 AND archived_at IS NULL AND status NOT IN ('closed','closing','error','interrupted') FOR UPDATE)`,
		item.SubjectID, item.OwnerID, item.ProjectID, item.RequestRef).Scan(&live)
	return live, err
}

func handledByParent(item messaging.MessageInteraction, session string) bool {
	parents, _ := item.Details["handledBy"].([]any)
	for _, id := range parents {
		if id == session {
			return true
		}
	}
	return false
}

func (m *messagePorts) handleParentQuestion(ctx context.Context, tx pgx.Tx, item messaging.MessageInteraction) (bool, error) {
	return m.enqueueQuestionParent(ctx, tx, item, true)
}

func (m *messagePorts) enqueueQuestionParent(ctx context.Context, tx pgx.Tx, item messaging.MessageInteraction, first bool) (bool, error) {
	if !item.IsHarnessQuestion() || !item.CaseOwnerReply || item.CaseStage != "parent_session" {
		return false, nil
	}
	if item.NativeQuestionID() != "" {
		blocked, err := sessions.NativeQuestionHoldsOnlySlot(ctx, tx, item.SubjectID, "")
		if err != nil || blocked {
			return false, err
		}
	}
	var target string
	err := tx.QueryRow(ctx, `SELECT p.id FROM aib_interactions i CROSS JOIN LATERAL (`+questionAncestors+`
 AND CASE WHEN $2 THEN c.path[2]=i.details->>'parentSessionId'
          ELSE (i.details->>'parentSessionId')=ANY(c.path) END
 AND NOT EXISTS(SELECT FROM aib_cp_session_receipts b WHERE b.session_id=s.id AND b.kind='inbox' AND b.receipt_id='parent_'||i.id)
 ORDER BY cardinality(c.path) LIMIT 1 FOR UPDATE OF s
 ) p WHERE i.id=$1 AND i.status='open' AND i.case_stage='parent_session'`, item.ID, first).Scan(&target)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	attrs, err := json.Marshal(workInteractionRef{ParentQuestionID: item.ID})
	if err != nil {
		return false, err
	}
	entry := sessions.InboxEntry{Kind: "message", Source: "messaging", SenderUserID: item.OwnerID, Attributes: attrs,
		Text: fmt.Sprintf("下级会话 %s 提交了问题 %s。", item.SubjectID, item.ID) + questionInstructions(item)}
	_, changes, err := m.app.control.Sessions.EnqueueInboxTx(ctx, tx, target, "parent_"+item.ID, entry, m.config.Now())
	if err != nil {
		return false, err
	}
	// This array records actual deliveries, not untrusted tool arguments.
	var handled []any
	err = tx.QueryRow(ctx, `UPDATE aib_interactions SET details=details || jsonb_build_object(
 'parentSessionId',$2::text,'handledBy',coalesce(details->'handledBy','[]'::jsonb)||jsonb_build_array($2::text))
 WHERE id=$1 RETURNING details->'handledBy'`, item.ID, target).Scan(&handled)
	if err != nil {
		return false, err
	}
	item.Details["parentSessionId"], item.Details["handledBy"] = target, handled
	pgutil.AfterCommit(ctx, func() { m.app.control.Publish(changes) })
	return true, nil
}

func currentParentQuestion(ctx context.Context, db pgutil.DB, id, parent, envelope string, now time.Time) (bool, error) {
	var live bool
	err := db.QueryRow(ctx, `SELECT EXISTS(SELECT FROM aib_interactions i
 WHERE i.id=$1 AND i.status='open' AND i.case_owner_reply AND i.case_stage='parent_session'
 AND (i.expires_at IS NULL OR i.expires_at>$4) AND i.details->>'parentSessionId'=$2
 AND EXISTS(`+currentParent+`)
 AND ($3='' OR EXISTS(SELECT FROM aib_cp_session_receipts b WHERE b.session_id=$2
    AND b.kind='inbox' AND b.receipt_id='parent_'||i.id AND b.entity_id=$3)))`,
		id, parent, envelope, now).Scan(&live)
	return live, err
}

func (m *messagePorts) handleQuestionSuperseded(ctx context.Context, tx pgx.Tx, item messaging.MessageInteraction, now time.Time) error {
	if !item.CaseOwnerReply || !item.IsHarnessQuestion() {
		return nil
	}
	return m.notifyQuestionResolved(ctx, tx, item, "", now)
}

// Roles can change while a question is pending. Delivery receipts identify
// actual handlers even if the Case has since been assigned to someone else.
const priorQuestionHandler = `(EXISTS (
 SELECT FROM aib_cp_session_receipts b WHERE b.session_id=s.id AND b.kind='inbox'
   AND b.receipt_id='parent_'||$1)
 OR EXISTS (SELECT FROM aib_event_deliveries d JOIN aib_cp_session_receipts b
   ON b.kind='inbox' AND b.session_id=s.id AND b.receipt_id=d.id AND b.entity_id=d.result_ref
   WHERE d.interaction_id=$1 AND d.target_kind IN ('case_owner','project_coordinator') AND d.status='succeeded'))`

func (m *messagePorts) notifyQuestionResolved(ctx context.Context, tx pgx.Tx, item messaging.MessageInteraction, responder string, now time.Time) error {
	rows, err := tx.Query(ctx, `SELECT s.id FROM aib_cp_sessions s WHERE s.owner_id=$2 AND s.project_id=$3
 AND s.id<>$4 AND s.id<>$5 AND `+eligibleWorkSession+` AND `+priorQuestionHandler+`
 ORDER BY s.id FOR UPDATE OF s`, item.ID, item.OwnerID, item.ProjectID, item.SubjectID, responder)
	if err != nil {
		return err
	}
	recipients, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		return err
	}
	for _, target := range recipients {
		entry := sessions.InboxEntry{Kind: "message", Source: "messaging", SenderUserID: item.OwnerID,
			Text: "问题 " + item.ID + " 已结束，无需重复处理。"}
		_, changes, err := m.app.control.Sessions.EnqueueInboxTx(ctx, tx, target, "answered_"+item.ID, entry, now)
		if err != nil {
			return err
		}
		pgutil.AfterCommit(ctx, func() { m.app.control.Publish(changes) })
	}
	return nil
}
