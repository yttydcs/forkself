package app

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/capabilities/messaging"
	"github.com/yttydcs/forkself/controller/internal/contract"
	"github.com/yttydcs/forkself/controller/internal/control/sessions"
	"github.com/yttydcs/forkself/controller/internal/pgutil"
)

// Reuse the session outbox recovery pass. Elapsed time, queued inbox entries,
// turn budgets and idle sessions never change who owns a decision.
const missingCaseResponder = ` FROM aib_interactions i
 JOIN aib_work_cases c ON c.id=i.work_case_id AND c.project_id=i.project_id AND c.status IN ('open','active')
 JOIN aib_cp_projects p ON p.id=i.project_id
 JOIN aib_cp_project_members pm ON pm.project_id=p.id AND pm.user_id=i.owner_id AND pm.role<>'viewer'
 WHERE i.status='open' AND i.case_owner_reply AND i.case_stage IN ('case_owner','project_coordinator')
 AND (i.expires_at IS NULL OR i.expires_at>$1)
 AND NOT EXISTS (
 SELECT 1 FROM aib_event_deliveries d
 JOIN aib_route_targets t ON t.id=d.route_target_id AND t.enabled AND NOT t.paused_auth AND t.target_kind=i.case_stage
 JOIN aib_message_routes r ON r.id=t.route_id AND r.enabled AND r.delivery_class='interaction'
 WHERE d.interaction_id=i.id AND d.interaction_id<>'' AND d.target_kind=i.case_stage
 AND (d.status IN ('pending','delivering') OR d.status='succeeded' AND EXISTS (
 SELECT 1 FROM aib_cp_session_receipts b JOIN aib_cp_sessions s ON s.id=b.session_id
 WHERE b.kind='inbox' AND b.receipt_id=d.id AND b.entity_id=d.result_ref
 AND s.owner_id=i.owner_id AND s.project_id=i.project_id AND ` + eligibleWorkSession + `
 AND ((i.case_stage='case_owner' AND s.id=c.owner_session_id
 AND EXISTS(SELECT 1 FROM aib_work_sessions w WHERE w.case_id=c.id AND w.session_id=s.id))
 OR (i.case_stage='project_coordinator' AND s.id=(` + coordinatorSessionSQL + `))))))`

func (m *messagePorts) reconcileCaseRequests(ctx context.Context) error {
	rows, err := m.app.state.Query(ctx, `SELECT id,case_stage FROM (
 SELECT i.id,i.case_stage,i.updated_at`+missingCaseResponder+`
 UNION ALL SELECT i.id,i.case_stage,i.updated_at`+missingParentResponder+`
 ) pending ORDER BY updated_at,id LIMIT 48`, m.config.Now())
	if err != nil {
		return err
	}
	type request struct{ ID, Stage string }
	requests, err := pgx.CollectRows(rows, pgx.RowToStructByPos[request])
	if err != nil {
		return err
	}
	for _, req := range requests {
		_, _, err = m.advanceCase(ctx, req.ID, req.Stage, sessions.Session{}, "", "")
		if err != nil {
			return err
		}
	}
	return nil
}

func (m *messagePorts) escalateCase(ctx context.Context, source sessions.Session, id, reason, key string) (int, any, error) {
	if !strings.HasPrefix(id, "intr_") || !contract.EntityID(id).Valid() || reason == "" || len(reason) > 8000 || key == "" || len(key) > 256 {
		return 0, nil, contract.NewProblem(400, "INVALID_REQUEST", "Provide an interaction ID, an escalation reason up to 8000 bytes and an idempotency key.")
	}
	return m.advanceCase(ctx, id, "", source, reason, key)
}

// Serialize handoff and reply on the same open interaction. Only release the
// next recipient through the original event in the transaction changing stage.
func (m *messagePorts) advanceCase(ctx context.Context, id, missingStage string, actor sessions.Session, reason, key string) (int, any, error) {
	var result any
	err := pgutil.WithTransaction(ctx, m.app.state, func(ctx context.Context, tx pgx.Tx) error {
		item, err := messaging.ScanMessageInteraction(tx.QueryRow(ctx, "SELECT "+messaging.InteractionFields+" FROM aib_interactions WHERE id=$1 FOR UPDATE", id))
		if errors.Is(err, pgx.ErrNoRows) {
			return messagingDenied()
		}
		if err != nil {
			return err
		}
		automatic := missingStage != ""
		if !automatic {
			if actor.OwnerID != item.OwnerID || actor.ProjectID != item.ProjectID || actor.ID == "" {
				return messagingDenied()
			}
			key = fmt.Sprintf("%x", sha256.Sum256([]byte(id+"\x00"+actor.ID+"\x00case_escalate\x00"+key)))
			var old string
			err = tx.QueryRow(ctx, "SELECT detail FROM aib_interaction_responses WHERE idempotency_key=$1 AND interaction_id=$2 AND actor_user_id=$3 AND via_kind='case_escalate'", key, id, actor.OwnerID).Scan(&old)
			if err == nil {
				if old != reason {
					return contract.NewProblem(409, "IDEMPOTENCY_CONFLICT", "This key was already used with another reason.")
				}
				result = map[string]any{"interaction": item, "outcome": "escalated", "replayed": true}
				return nil
			}
			if !errors.Is(err, pgx.ErrNoRows) {
				return err
			}
		}
		now := m.config.Now()
		if item.Status != "open" || item.ExpiresAt != nil && !item.ExpiresAt.After(now) {
			if automatic {
				return nil
			}
			return contract.NewProblem(409, "INTERACTION_CLOSED", "This question is no longer open.")
		}
		if automatic {
			if item.CaseStage != missingStage {
				return nil
			}
			var stillMissing bool
			missing := missingCaseResponder
			if item.CaseStage == "parent_session" {
				missing = missingParentResponder
			}
			if err := tx.QueryRow(ctx, "SELECT EXISTS(SELECT 1"+missing+" AND i.id=$2)", now, id).Scan(&stillMissing); err != nil || !stillMissing {
				return err
			}
		} else {
			if err := lockMessagingScope(ctx, tx, actor.OwnerID, item.Scope, item.ProjectID); err != nil {
				return err
			}
			if err := authorizeCaseAnswer(ctx, tx, messaging.ResponseIdentity{UserID: actor.OwnerID, CaseOwnerSessionID: actor.ID}, item); err != nil {
				return err
			}
		}
		publishChange := func() {
			if item.EventType == "agent.question" {
				pgutil.AfterCommit(ctx, func() { m.app.control.Publish(questionChange(item.OwnerID)) })
			}
		}
		expire := func() error {
			if err := m.handleQuestionSuperseded(ctx, tx, item, now); err != nil {
				return err
			}
			publishChange()
			return messaging.UpdateMessageInteraction(ctx, tx, item.ID, "expired", messaging.InteractionResolution{Via: "system", ResolvedAt: now})
		}
		if item.IsHarnessQuestion() {
			live, err := lockHarnessQuestion(ctx, tx, item)
			if err != nil {
				return err
			}
			if !live {
				if automatic {
					return expire()
				}
				return contract.NewProblem(409, "INTERACTION_CLOSED", "The originating session has moved on.")
			}
		}
		var owner string
		if item.WorkCaseID != "" {
			err = tx.QueryRow(ctx, activeQuestionCase+" FOR SHARE OF c", item.WorkCaseID, item.ProjectID, item.SubjectID, item.OwnerID).Scan(&owner)
			if errors.Is(err, pgx.ErrNoRows) {
				if automatic {
					return expire()
				}
				return contract.NewProblem(409, "INTERACTION_CLOSED", "The originating Case is no longer active.")
			}
			if err != nil {
				return err
			}
		} else if !item.IsHarnessQuestion() {
			return messagingDenied()
		}
		old := item.CaseStage
		via := "case_escalate"
		if automatic {
			via = "case_unavailable"
			reason = item.EscalationReason
		}
		item.EscalationReason = reason
		switch old {
		case "parent_session":
			if !item.IsHarnessQuestion() {
				return messagingDenied()
			}
			sent, err := m.enqueueQuestionParent(ctx, tx, item, false)
			if err != nil {
				return err
			}
			if !sent {
				item.CaseStage = "human"
				if item.WorkCaseID != "" {
					item.CaseStage = "case_owner"
					if owner == "" || owner == item.SubjectID || handledByParent(item, owner) {
						item.CaseStage = "project_coordinator"
					}
				}
			}
		case "case_owner":
			item.CaseStage = "project_coordinator"
		case "project_coordinator":
			item.CaseStage = "human"
		default:
			return messagingDenied()
		}
		if item.IsHarnessQuestion() && item.CaseStage == "project_coordinator" {
			coordinator, err := projectCoordinator(ctx, tx, item.ProjectID)
			if err != nil {
				return err
			}
			if coordinator == "" || coordinator == item.SubjectID || handledByParent(item, coordinator) || old == "case_owner" && coordinator == owner {
				item.CaseStage = "human"
			}
		}
		if err := m.store.RecordInteractionResponse(ctx, tx, id, key, actor.OwnerID, via, old, "escalated", reason); err != nil {
			return err
		}
		item.UpdatedAt = now
		item.Version++
		if _, err := tx.Exec(ctx, `UPDATE aib_interactions SET case_stage=$2,escalation_reason=$3,version=version+1,updated_at=$4 WHERE id=$1`, id, item.CaseStage, reason, now); err != nil {
			return err
		}
		if err := messaging.RecordQuestionHandoff(ctx, tx, item, now); err != nil {
			return err
		}
		if item.WorkCaseID != "" && item.CaseStage != "parent_session" {
			if err := m.store.ForwardCaseTx(ctx, tx, item); err != nil {
				return err
			}
		}
		pgutil.AfterCommit(ctx, m.store.Signal)
		publishChange()
		result = map[string]any{"interaction": item, "outcome": "escalated"}
		return nil
	})
	return 200, result, err
}
