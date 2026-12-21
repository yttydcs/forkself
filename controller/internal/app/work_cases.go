package app

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/contract"
	"github.com/yttydcs/forkself/controller/internal/control/sessions"
	"github.com/yttydcs/forkself/controller/internal/kernel"
	"github.com/yttydcs/forkself/controller/internal/pgutil"
)

func (p *casePorts) AuthorizeWorkTx(ctx context.Context, tx pgx.Tx, a kernel.Actor, project string, write bool) (bool, error) {
	if !contract.EntityID(project).Valid() || a.UserID == "" || a.Execution != nil || a.Runtime && (a.Scope.Scope != "project" || a.Scope.ID != project) {
		return false, messagingDenied()
	}
	if a.Runtime && !write {
		if err := p.CheckWorkSessionTx(ctx, tx, a, project, a.SessionID); err != nil {
			return false, err
		}
	}
	if write {
		if err := p.app.control.Identity.AuthorizeProjectWriteTx(ctx, tx, a.UserID, project); err != nil {
			return false, err
		}
	}
	var role string
	err := tx.QueryRow(ctx, "SELECT role FROM aib_cp_project_members WHERE project_id=$1 AND user_id=$2", project, a.UserID).Scan(&role)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, contract.NewProblem(404, "NOT_FOUND", "Project not found.")
	}
	return role == "owner" || role == "admin", err
}

func (p *casePorts) reauthorizeWork(ctx context.Context, tx pgx.Tx, r *http.Request, a kernel.Actor, project string, write bool) (bool, error) {
	admin, err := p.AuthorizeWorkTx(ctx, tx, a, project, write)
	if err != nil {
		return false, err
	}
	if a.Runtime {
		secret := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
		source, err := p.app.control.Sessions.RuntimeTx(ctx, tx, secret, write)
		if err != nil {
			return false, err
		}
		if source.ID != a.SessionID || source.OwnerID != a.UserID || source.ProjectID != project || source.CaseExecution != nil ||
			source.AutomationScopes != nil && !slices.Contains(*source.AutomationScopes, "sessions") {
			return false, messagingDenied()
		}
	}
	return admin, nil
}

const eligibleWorkSession = `s.archived_at IS NULL AND s.status NOT IN ('closed','closing','error','interrupted')
 AND s.meta#>>'{session,caseExecution,caseId}' IS NULL
 AND (s.meta->'automationScopes' IS NULL OR (s.meta->'automationScopes') ? 'sessions')`

func (p *casePorts) WorkResidentSessionTx(ctx context.Context, tx pgx.Tx, a kernel.Actor, project, resident string) (string, error) {
	if !contract.EntityID(resident).Valid() {
		return "", contract.NewProblem(400, "INVALID_ARGUMENT", "Choose a valid project role.")
	}
	// The shared lock keeps the role assignment stable through the Case commit.
	var id string
	err := tx.QueryRow(ctx, `SELECT s.id FROM aib_cp_resident_agents r JOIN aib_cp_sessions s
 ON s.id=r.active_session_id AND s.resident_id=r.id AND s.resident_epoch=r.epoch AND s.project_id=r.project_id AND s.owner_id=r.owner_id
 WHERE r.id=$1 AND r.owner_id=$2 AND r.project_id=$3 AND r.record->>'scope'='project' AND r.record->>'enabled'='true'
 AND `+eligibleWorkSession+` FOR SHARE OF r`, resident, a.UserID, project).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", contract.NewProblem(422, "WORK_RESIDENT_UNAVAILABLE", "Choose an enabled project role you own with an active conversation available for Case work.")
	}
	return id, err
}

func (p *casePorts) CheckWorkSessionTx(ctx context.Context, tx pgx.Tx, a kernel.Actor, project, id string) error {
	// Project membership alone cannot grant control of another user's conversations.
	var valid bool
	err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT FROM aib_cp_sessions s
 WHERE s.id=$1 AND s.project_id=$2 AND s.owner_id=$3 AND `+eligibleWorkSession+`)`, id, project, a.UserID).Scan(&valid)
	if err != nil {
		return err
	}
	if !valid {
		if a.Runtime && a.SessionID == id {
			return messagingDenied()
		}
		return contract.NewProblem(422, "WORK_SESSION_UNAVAILABLE", "Choose your own active or hibernated session in this project.")
	}
	return nil
}

func (p *casePorts) CheckWorkWorkspaceTx(ctx context.Context, tx pgx.Tx, a kernel.Actor, project, id string) error {
	_, err := p.WorkspaceTx(ctx, tx, a, kernel.ScopeRef{Scope: "project", ID: project}, id)
	return err
}

type workNoticeKey struct {
	CaseID    string `json:"workCaseId"`
	Seq       int64  `json:"workSeq"`
	SessionID string `json:"-"`
}

func (p *casePorts) deliverWorkNotices(ctx context.Context) error {
	// Only drain legacy rows or run directly when messaging is disabled.
	rows, err := p.app.state.Query(ctx, `SELECT n.case_id,n.seq,n.recipient_session_id
  FROM aib_work_notices n JOIN aib_work_cases c ON c.id=n.case_id
  WHERE n.status='pending' AND (n.delivery_id='' OR $1) AND n.not_before<=now() AND c.status IN ('open','active')
  ORDER BY n.not_before,n.case_id,n.seq,n.recipient_session_id LIMIT 64`, p.app.messageStore == nil)
	if err != nil {
		return err
	}
	keys, err := pgx.CollectRows(rows, pgx.RowToStructByPos[workNoticeKey])
	if err != nil {
		return err
	}
	var failures error
	for _, key := range keys {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		err := pgutil.WithTransaction(ctx, p.app.state, func(ctx context.Context, tx pgx.Tx) error { return p.queueWorkNotice(ctx, tx, key) })
		if err != nil {
			// A bad recipient must not starve the rest of the delivery queue.
			_, retryErr := p.app.state.Exec(ctx, `UPDATE aib_work_notices SET attempts=attempts+1,
    last_error='delivery_unavailable',not_before=now()+least(300, power(2, least(attempts,8))) * interval '1 second'
    WHERE case_id=$1 AND seq=$2 AND recipient_session_id=$3 AND status='pending'`, key.CaseID, key.Seq, key.SessionID)
			failures = errors.Join(failures, err, retryErr)
		}
	}
	return failures
}

func workNoticeReceipt(key workNoticeKey) string {
	return fmt.Sprintf("work_%x", sha256.Sum256([]byte(fmt.Sprintf("%s/%d/%s", key.CaseID, key.Seq, key.SessionID))))
}

// Completed commands retain their original text after an upgrade. An exact
// match is required before attributing a failed turn to an earlier assignment.
func previousAssignmentText(caseID, task string) string {
	return fmt.Sprintf("项目 Case %s 有新的协作待办（task_assigned）。请先执行 forkself case work %s 读取当前有效的任务、成果和复查分配。仅处理仍分配给本会话的工作，过期或暂停的任务不要执行。 任务 %s。", caseID, caseID, task) + legacyCLIHint
}

func workNoticeText(caseID, kind, task, submission string) string {
	if kind == "task_turn_failed" {
		return fmt.Sprintf("任务 %s 的执行会话在工具失败后结束了本轮，尚未提交成果。请以负责人身份先执行 forkself task show %s --case %s 核对最新进展，确认仍需协助后判断如何继续。不要重放失败的操作、绕过权限或代为审批。", task, task, caseID) + legacyCLIHint
	}
	if kind == "task_completed" || kind == "dependencies_ready" {
		return fmt.Sprintf("项目 Case %s 有任务完成。请用 forkself case summary %s 核对进展，用 forkself case focus %s --view ready 分页查看所有就绪任务，再决定分派或验收。", caseID, caseID, caseID) + legacyCLIHint
	}
	read := "forkself case summary " + caseID
	if task != "" {
		read = "forkself task show " + task + " --case " + caseID
	}
	text := fmt.Sprintf("项目 Case %s 有新的协作待办（%s）。请执行 %s 核对当前分配。仅处理仍分配给本会话的工作，过期或暂停的任务不要执行。", caseID, kind, read)
	if submission != "" {
		text += " 提交 " + submission + "。"
	}
	return text + legacyCLIHint
}

func (p *casePorts) queueWorkNotice(ctx context.Context, tx pgx.Tx, key workNoticeKey) error {
	var kind, task, submission, owner, project string
	var failure *failedWorkTurn
	err := tx.QueryRow(ctx, `SELECT n.kind,n.task_id,n.submission_id,c.project_id,CASE WHEN n.kind='task_turn_failed' THEN n.payload END
 FROM aib_work_notices n JOIN aib_work_cases c ON c.id=n.case_id
 WHERE n.case_id=$1 AND n.seq=$2 AND n.recipient_session_id=$3
 AND n.status='pending' AND c.status IN ('open','active') AND n.not_before<=now() FOR UPDATE OF n SKIP LOCKED`,
		key.CaseID, key.Seq, key.SessionID).Scan(&kind, &task, &submission, &project, &failure)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	finish := func(status, reason string) error {
		_, e := tx.Exec(ctx, `UPDATE aib_work_notices SET status=$4,attempts=attempts+1,last_error=$5
   WHERE case_id=$1 AND seq=$2 AND recipient_session_id=$3`, key.CaseID, key.Seq, key.SessionID, status, reason)
		return e
	}
	err = tx.QueryRow(ctx, `SELECT s.owner_id FROM aib_cp_sessions s
 JOIN aib_cp_project_members m ON m.project_id=s.project_id AND m.user_id=s.owner_id
 JOIN aib_work_sessions w ON w.session_id=s.id AND w.case_id=$1
 WHERE s.id=$2 AND s.project_id=$3 AND m.role<>'viewer' AND `+eligibleWorkSession,
		key.CaseID, key.SessionID, project).Scan(&owner)
	if errors.Is(err, pgx.ErrNoRows) {
		return finish("failed", "recipient_unavailable")
	}
	if err != nil {
		return err
	}
	ref := workInteractionRef{CaseID: key.CaseID, WorkSeq: key.Seq, NoticeKind: kind, Failure: failure}
	if kind == "task_completed" || kind == "dependencies_ready" {
		// Serialize with inbox dispatch. A command that has already been bound
		// may have taken its snapshot, so only merge into an unbound wake-up.
		if _, err = tx.Exec(ctx, "SELECT id FROM aib_cp_sessions WHERE id=$1 FOR UPDATE", key.SessionID); err != nil {
			return err
		}
		var queued bool
		if err = tx.QueryRow(ctx, `SELECT EXISTS (SELECT FROM aib_cp_session_inbox i
 JOIN aib_work_notices n ON n.case_id=$1 AND n.recipient_session_id=i.session_id
 AND n.seq=CASE WHEN i.record->>'source'='work_case' THEN (i.record#>>'{attributes,workSeq}')::bigint END
 WHERE i.session_id=$2 AND i.command_id IS NULL AND i.record->>'source'='work_case'
 AND i.record#>>'{attributes,workCaseId}'=$1 AND n.status='sent' AND n.kind IN ('task_completed','dependencies_ready'))`, key.CaseID, key.SessionID).Scan(&queued); err != nil {
			return err
		}
		if queued {
			return finish("superseded", "coalesced")
		}
	}
	if kind == "task_turn_failed" {
		if failure == nil || failure.TaskID != task || failure.Assignee == "" || failure.ResultSeq <= 0 {
			return errors.New("invalid failed Case assignment reference")
		}
		if current, err := currentFailedAssignment(ctx, tx, ref, key.SessionID); err != nil {
			return err
		} else if !current {
			return finish("superseded", "assignment_changed")
		}
	}
	attrs, err := json.Marshal(ref)
	if err != nil {
		return err
	}
	// The inbox carries a pointer, not authority. A delayed wake-up may have
	// been superseded by another submission, reassignment or cancellation.
	text := workNoticeText(key.CaseID, kind, task, submission)
	receipt := workNoticeReceipt(key)
	_, changes, err := p.app.control.Sessions.EnqueueInboxTx(ctx, tx, key.SessionID, receipt, sessions.InboxEntry{Kind: "message", Source: "work_case", Text: text, SenderUserID: owner, Attributes: attrs}, p.cfg.Now())
	if err != nil {
		var prob *contract.Problem
		if errors.As(err, &prob) && (prob.Code == "SESSION_TERMINAL" || prob.Code == "NOT_FOUND") {
			return finish("failed", "recipient_unavailable")
		}
		return err
	}
	p.publish(ctx, changes)
	return finish("sent", "")
}
