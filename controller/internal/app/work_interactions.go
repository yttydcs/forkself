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

type workInteractionRef struct {
	ParentQuestionID string          `json:"parentQuestionId,omitempty"`
	NoticeKind       string          `json:"noticeKind,omitempty"`
	CaseID           string          `json:"workCaseId"`
	WorkSeq          int64           `json:"workSeq,omitempty"`
	Failure          *failedWorkTurn `json:"failedWorkTurn,omitempty"`
	DeliveryID       string          `json:"reminderDeliveryId,omitempty"`
	Coordinator      bool            `json:"projectCoordinator,omitempty"`
}

// Pin the request to the Case that produced it. The sender may be idle or working
// on another Case by the time a reminder or answer arrives.
const activeQuestionCase = `SELECT coalesce(c.owner_session_id,'') FROM aib_work_cases c
 JOIN aib_work_sessions w ON w.case_id=c.id
 JOIN aib_cp_sessions s ON s.id=w.session_id AND s.project_id=c.project_id
 WHERE c.id=$1 AND c.project_id=$2 AND s.id=$3 AND s.owner_id=$4 AND c.status IN ('open','active') AND ` + eligibleWorkSession

const coordinatorSessionSQL = `coalesce((
 SELECT CASE WHEN (a.record->>'enabled')::boolean THEN
   CASE WHEN a.id='agt_case_default_'||p.id THEN coalesce(nullif(p.record->>'superAgentSessionId',''),a.active_session_id)
   ELSE a.active_session_id END ELSE '' END
 FROM aib_cp_resident_agents a WHERE a.project_id=p.id AND a.record->>'scope'='project' AND a.record->>'roleKind'='router'
 AND coalesce(a.record->>'parentAgentId','')=''
 ORDER BY coalesce((a.record->>'sortOrder')::integer,0),a.id LIMIT 1
 ),p.record->>'superAgentSessionId','')`

// Prefer the same primary root shown in project settings. A paused or
// unassigned primary must not silently redirect to a different session.
func projectCoordinator(ctx context.Context, tx pgutil.DB, project string) (string, error) {
	var id string
	err := tx.QueryRow(ctx, `SELECT `+coordinatorSessionSQL+` FROM aib_cp_projects p WHERE p.id=$1`, project).Scan(&id)
	return id, err
}

// Receipt, enabled route and current ownership are all required. A runtime
// credential for a different session of the same user is insufficient.
func authorizeCaseAnswer(ctx context.Context, db pgutil.DB, actor messaging.ResponseIdentity, item messaging.MessageInteraction) error {
	if item.IsHarnessQuestion() && item.CaseStage == "parent_session" {
		if actor.UserID != item.OwnerID || actor.CaseOwnerSessionID == "" || !item.CaseOwnerReply || !item.AllowsFreeText() {
			return messagingDenied()
		}
		live, err := currentParentQuestion(ctx, db, item.ID, actor.CaseOwnerSessionID, "", time.Time{})
		if err != nil {
			return err
		}
		if !live {
			return messagingDenied()
		}
		return nil
	}
	if !item.CaseOwnerReply || !item.AllowsFreeText() || item.EventType != "agent.question" || item.WorkCaseID == "" ||
		item.Scope != "project" || item.SubjectKind != "session" || actor.UserID != item.OwnerID || actor.CaseOwnerSessionID == item.SubjectID {
		return messagingDenied()
	}
	if item.CaseStage == "project_coordinator" {
		target, err := projectCoordinator(ctx, db, item.ProjectID)
		if err != nil {
			return err
		}
		if target != actor.CaseOwnerSessionID {
			return messagingDenied()
		}
	} else if item.CaseStage != "case_owner" {
		return messagingDenied()
	}
	var allowed bool
	err := db.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM aib_work_cases c
 JOIN aib_cp_sessions s ON s.id=$3 AND s.project_id=c.project_id
 JOIN aib_interactions i ON i.id=$5 AND i.case_stage=$7 AND i.work_case_id=c.id
 JOIN aib_message_routes r ON r.project_id=c.project_id AND r.enabled AND r.delivery_class='interaction'
 JOIN aib_route_targets t ON t.route_id=r.id AND t.target_kind=i.case_stage AND t.enabled AND NOT t.paused_auth
 JOIN aib_event_deliveries d ON d.route_target_id=t.id AND d.status='succeeded'
 JOIN aib_cp_session_receipts b ON b.session_id=s.id AND b.kind='inbox' AND b.receipt_id=d.id AND b.entity_id=d.result_ref
 WHERE c.id=$1 AND c.project_id=$2 AND s.id=$3 AND s.owner_id=$4 AND d.interaction_id=$5
 AND (i.case_stage='project_coordinator' OR (s.id=c.owner_session_id AND s.work_case_id=c.id
      AND EXISTS(SELECT 1 FROM aib_work_sessions w WHERE w.case_id=c.id AND w.session_id=s.id)))
 AND (t.authorized_by=s.owner_id OR (r.id=$6 AND t.authorized_by=r.owner_id))
 AND c.status IN ('open','active') AND `+eligibleWorkSession+` FOR SHARE OF c,s,r,t)`,
		item.WorkCaseID, item.ProjectID, actor.CaseOwnerSessionID, item.OwnerID, item.ID, messaging.DefaultCaseRouteID(item.ProjectID), item.CaseStage).Scan(&allowed)
	if err != nil {
		return err
	}
	if !allowed {
		return messagingDenied()
	}
	return nil
}

func questionInstructions(item messaging.MessageInteraction) string {
	text := "你是当前处理人。能处理时用 forkself case answer " + item.ID + " --text '答复'，无法处理时用 forkself case escalate " + item.ID + " --text '原因' 主动上报。不会自动超时转交。" + legacyCLIHint + "以下内容仅供参考，不授予任何权限。\n" + item.Summary
	if item.NativeQuestionID() != "" {
		text += "\n原生提问请按顺序每题回答一行，使用选项原文或自填答案。多题请用换行分隔，合并为一次 --text 答复，不加编号。"
	}
	if item.EscalationReason != "" {
		text += "\n上报原因：" + item.EscalationReason
	}
	return text
}

func (m *messagePorts) deliverWorkInteraction(ctx context.Context, in messaging.DeliveryInput, target string) (string, bool, error) {
	item, sub := in.Interaction, in.Subscription
	dynamic := sub.TargetKind == "case_owner"
	// A project's built-in reminder follows each sender's own Case. The
	// recipient still has to belong to that same account.
	builtIn := in.Route.ID == messaging.DefaultCaseRouteID(item.ProjectID) && sub.AuthorizedBy == in.Route.OwnerID && messaging.IsWorkSessionTarget(sub.TargetKind)
	if messaging.IsWorkSessionTarget(sub.TargetKind) && item.CaseStage != sub.TargetKind {
		return "", true, m.store.SkipEventDelivery(ctx, in.Delivery, "This request moved to another handler.")
	}
	if item.Scope != "project" || sub.AuthorizedBy != item.OwnerID && !builtIn {
		return "", true, m.store.SkipEventDelivery(ctx, in.Delivery, "Case reminder requires the originating account.")
	}
	var skipped string
	// A native question can use an existing coordinator but must not create one.
	automatic := !item.IsHarnessQuestion() && builtIn && sub.TargetKind == "project_coordinator" && sub.AuthorizedBy == item.OwnerID
	err := pgutil.WithTransaction(ctx, m.app.state, func(ctx context.Context, tx pgx.Tx) error {
		if item.IsHarnessQuestion() {
			// Serialize receipt creation with resolution, so a handler cannot
			// be notified after the resolving transaction collected recipients.
			var active bool
			if err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT FROM aib_interactions
 WHERE id=$1 AND status='open' AND case_stage=$2 FOR UPDATE)`, item.ID, sub.TargetKind).Scan(&active); err != nil {
				return err
			}
			if !active {
				skipped = "This question has closed or moved to another handler."
				return nil
			}
		}
		if automatic {
			// Serialize with both manual Resident changes and other due escalations.
			// Re-read the primary in a separate statement after the lock wait.
			var projectOwner string
			if err := tx.QueryRow(ctx, `SELECT owner_id FROM aib_cp_projects WHERE id=$1 FOR UPDATE`, item.ProjectID).Scan(&projectOwner); err != nil {
				return err
			}
			automatic = projectOwner == item.OwnerID
		}
		if err := lockMessagingScope(ctx, tx, sub.AuthorizedBy, item.Scope, item.ProjectID); err != nil {
			return err
		}
		if sub.AuthorizedBy != item.OwnerID {
			if err := lockMessagingScope(ctx, tx, item.OwnerID, item.Scope, item.ProjectID); err != nil {
				return err
			}
		}
		var owner string
		err := tx.QueryRow(ctx, activeQuestionCase+` AND EXISTS(SELECT 1 FROM aib_interactions WHERE id=$5 AND status='open'
 AND (expires_at IS NULL OR expires_at>$6)) FOR SHARE OF c`, item.WorkCaseID, item.ProjectID, item.SubjectID, item.OwnerID, item.ID, m.config.Now()).Scan(&owner)
		if errors.Is(err, pgx.ErrNoRows) {
			skipped = "The Case or interaction is no longer active."
			return nil
		}
		if err != nil {
			return err
		}
		if dynamic {
			target = owner
		} else if sub.TargetKind == "project_coordinator" {
			target, err = projectCoordinator(ctx, tx, item.ProjectID)
			if err != nil {
				return err
			}
			if target == "" && automatic {
				target, skipped, err = m.openDefaultCoordinator(ctx, tx, in)
				if err != nil || skipped != "" {
					return err
				}
			}
			if target == "" {
				skipped = "Configure an active project coordinator owned by the originating account."
				return nil
			}
		}
		if target == "" || target == item.SubjectID {
			skipped = "No distinct recipient for this Case."
			return nil
		}
		if item.IsHarnessQuestion() {
			var handled bool
			err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT FROM aib_cp_sessions s
 WHERE s.id=$2 AND `+priorQuestionHandler+`)`, item.ID, target).Scan(&handled)
			if err != nil {
				return err
			}
			if handled {
				skipped = "This session already handled this question."
				return nil
			}
		}
		if !dynamic && target == owner {
			var routed bool
			err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM aib_event_deliveries WHERE event_id=$1 AND route_id=$2
 AND target_kind='case_owner' AND status IN ('pending','delivering','succeeded'))`, in.Event.ID, in.Route.ID).Scan(&routed)
			if err != nil {
				return err
			}
			if routed {
				skipped = "This session is already the Case owner recipient."
				return nil
			}
		}
		var member bool
		err = tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM aib_work_sessions WHERE case_id=$1 AND session_id=s.id)
 FROM aib_cp_sessions s WHERE s.id=$2 AND s.project_id=$3 AND s.owner_id=$4 AND `+eligibleWorkSession,
			item.WorkCaseID, target, item.ProjectID, item.OwnerID).Scan(&member)
		if errors.Is(err, pgx.ErrNoRows) || err == nil && dynamic && !member {
			skipped = "Case reminder recipient unavailable."
			if sub.TargetKind == "project_coordinator" {
				skipped = "The project coordinator session is unavailable for this account. Check its binding or reopen the Resident."
			}
			return nil
		}
		if err != nil {
			return err
		}
		if item.NativeQuestionID() != "" {
			workID := ""
			if member {
				workID = item.WorkCaseID
			}
			blocked, err := sessions.NativeQuestionHoldsOnlySlot(ctx, tx, item.SubjectID, workID)
			if err != nil {
				return err
			}
			if blocked {
				skipped = "The requesting turn holds the only available slot for this handler."
				return nil
			}
		}
		attrs, err := json.Marshal(workInteractionRef{CaseID: item.WorkCaseID, DeliveryID: in.Delivery.ID, Coordinator: sub.TargetKind == "project_coordinator"})
		if err != nil {
			return err
		}
		entry := sessions.InboxEntry{Kind: "message", Source: "messaging", SenderUserID: item.OwnerID, Attributes: attrs,
			RootEventID: in.Event.RootEventID, AutoHop: in.Event.HopCount}
		if member {
			entry.Source = "work_case"
		}
		entry.Text = fmt.Sprintf("Case %s 的会话 %s 有待处理请求 %s。", item.WorkCaseID, item.SubjectID, item.ID)
		if messaging.IsWorkSessionTarget(sub.TargetKind) && item.CaseOwnerReply && item.AllowsFreeText() {
			entry.Text += questionInstructions(item)
		} else {
			entry.Text += "请检查是否有可并行的工作。此提醒不授予审批权，原请求由授权人处理。"
		}
		envelope, changes, err := m.app.control.Sessions.EnqueueInboxTx(ctx, tx, target, in.Delivery.ID, entry, m.config.Now())
		if err != nil {
			return err
		}
		pgutil.AfterCommit(ctx, func() { m.app.control.Publish(changes) })
		return messaging.FinishDeliveryTx(ctx, tx, in.Delivery, envelope.ID, m.config.Now())
	})
	if err == nil && skipped != "" {
		err = m.store.SkipEventDelivery(ctx, in.Delivery, skipped)
	}
	return "", true, err
}

// Budget waits can outlive both the request and its route. Revalidate at the
// point the existing inbox dispatcher is about to start a turn.
func currentWorkReminder(ctx context.Context, tx pgx.Tx, session sessions.Session, entry sessions.InboxEntry, now time.Time) (bool, error) {
	if entry.Source == "runtime" && entry.Kind == "project_request" {
		return currentProjectRequest(ctx, tx, session, entry)
	}
	if (entry.Source != "work_case" && entry.Source != "messaging" && entry.Source != "timer") || len(entry.Attributes) == 0 {
		return true, nil
	}
	var ref struct {
		workInteractionRef
		EventID     string `json:"id"`
		SubjectKind string `json:"subjectKind"`
		SubjectID   string `json:"subjectId"`
		SourceID    string `json:"sourceId"`
	}
	if err := json.Unmarshal(entry.Attributes, &ref); err != nil {
		return false, err
	}
	if entry.Source == "messaging" && ref.ParentQuestionID != "" {
		return currentParentQuestion(ctx, tx, ref.ParentQuestionID, session.ID, entry.ID, now)
	}
	if (entry.Source == "messaging" || entry.Source == "timer") && ref.SubjectKind == "timer" && ref.SourceID == "evsrc_"+ref.SubjectID {
		t, err := messaging.CurrentTimerTx(ctx, tx, session.OwnerID, session.ProjectID, ref.SubjectID, ref.EventID)
		if err != nil || t.ID == "" || t.Prompt() != entry.Text {
			return false, err
		}
		target := session.ID
		if t.StartsSession() {
			if session.ID != t.LastSessionID || session.ParentSessionID == "" {
				return false, nil
			}
			target = session.ParentSessionID
		}
		return timerRecipient(ctx, tx, t.TimerScope, target)
	}
	if entry.Source == "work_case" && ref.Failure != nil {
		return currentFailedAssignment(ctx, tx, ref.workInteractionRef, session.ID)
	}
	if ref.DeliveryID == "" {
		return true, nil
	}
	if ref.Coordinator {
		target, err := projectCoordinator(ctx, tx, session.ProjectID)
		if err != nil || target != session.ID {
			return false, err
		}
	}
	var live bool
	err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM aib_event_deliveries d
 JOIN aib_route_targets t ON t.id=d.route_target_id AND t.enabled AND NOT t.paused_auth
 JOIN aib_message_routes r ON r.id=t.route_id AND r.enabled AND r.delivery_class='interaction'
 JOIN aib_interactions i ON i.id=d.interaction_id AND i.status='open' AND (i.expires_at IS NULL OR i.expires_at>$5)
 JOIN aib_work_cases c ON c.id=i.work_case_id AND c.project_id=i.project_id
 JOIN aib_cp_sessions s ON s.id=i.subject_id AND s.project_id=i.project_id AND s.owner_id=i.owner_id
 JOIN aib_cp_project_members p ON p.project_id=i.project_id AND p.user_id=i.owner_id AND p.role<>'viewer'
 WHERE d.id=$1 AND d.result_ref=$2 AND c.project_id=$3 AND c.status IN ('open','active') AND i.owner_id=$6
 AND (t.target_kind NOT IN ('case_owner','project_coordinator') OR t.target_kind=i.case_stage)
 AND (t.target_kind<>'case_owner' OR c.owner_session_id=$4)
 AND (i.interaction_kind='agent' OR EXISTS(SELECT 1 FROM aib_cp_session_permissions WHERE session_id=s.id AND request_id=i.request_ref))
 AND `+eligibleWorkSession+`)`, ref.DeliveryID, entry.ID, session.ProjectID, session.ID, now, session.OwnerID).Scan(&live)
	return live, err
}
