package sessions

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/contract"
)

const (
	intentContinue = "continue"
	intentWait     = "wait"
	intentStop     = "stop"
	recoveryKind   = "node_recovery"
)

func (s *Session) beginInstruction(recovery bool) {
	s.Status, s.turnStarted = "running", false
	s.ConversationStart, s.autoReply = 0, false
	s.WorkIntent, s.recoveryAttempt = intentContinue, recovery
}

// PendingRecovery is true until the continuation is dispatched or canceled.
func (s Session) PendingRecovery() bool {
	return s.recoveryAttempt && s.WorkIntent == intentContinue && (s.Status == "idle" || s.Status == "opening")
}

// A dispatched command can be marked running before the Harness accepts it.
// Only a confirmed turn may be continued, once per original instruction.
// Cluster Workers may restore an older archive into a fresh native thread.
// That path cannot guarantee that the interrupted turn is in its history.
func (s Session) canResumeWork() bool {
	return s.Status == "running" && s.WorkIntent == intentContinue && s.turnStarted && !s.recoveryAttempt &&
		s.NativeSessionID != "" && s.Capabilities.Resume && s.Capabilities.Prompt &&
		s.ConfigState != "unknown" && !s.AccountFailureHold && !s.WorktreeCleaned && s.CaseExecution == nil &&
		s.WorkerMachineID == ""
}

func restartAllowed(ctx context.Context, tx pgx.Tx, s Session) (bool, error) {
	var allowed bool
	err := tx.QueryRow(ctx, `SELECT NOT EXISTS(SELECT FROM aib_cp_session_permissions WHERE session_id=$1)
 AND NOT EXISTS(SELECT FROM aib_cp_session_account_switches WHERE session_id=$1 AND status='pending')
 AND ($3='' OR EXISTS(SELECT FROM aib_cp_work_schedule
   WHERE case_id=$3 AND session_id=$1 AND project_id=$4 AND status IN ('open','active','paused')))
 AND NOT EXISTS(SELECT FROM aib_cp_commands WHERE session_id=$1 AND session_epoch=$2
   AND kind IN ('interrupt','close','steer') AND result IS NULL AND NOT retired)`, s.ID, s.ExecutionEpoch, s.ActiveWorkCaseID, s.ProjectID).Scan(&allowed)
	return allowed, err
}

// The original command may have changed external state. Use a separate
// system notification, never a copy of the command, its tools or its grants.
func (r *Repository) enqueueRecovery(ctx context.Context, tx pgx.Tx, s Session, updated bool, now time.Time) error {
	reason := "执行设备上的 Node 已重新启动"
	if updated {
		reason = "执行设备上的 Node 已更新并重新启动"
	}
	entry := InboxEntry{
		Kind: recoveryKind, Source: "system", SenderName: "平台通知",
		Text: reason + "，上一轮执行中断。请先检查原会话和实际工作结果，再继续未完成的任务。不要重复已完成的操作。若无法确认有副作用的操作是否已执行，请先核实，无法核实时暂停并请求确认。原有审批不能代替新的授权。",
	}
	if s.ActiveWorkCaseID != "" {
		// Retain the original Case so its pause state and budget still apply.
		entry.Source = "work_case"
		attr, err := json.Marshal(map[string]string{"workCaseId": s.ActiveWorkCaseID})
		if err != nil {
			return err
		}
		entry.Attributes = attr
	}
	key := fmt.Sprintf("restart_%d", s.ExecutionEpoch)
	_, _, err := r.EnqueueInboxTx(ctx, tx, s.ID, key, entry, now)
	return err
}

// Called under the same machine lock as update admission. Control actions
// such as cancellation and closing must still be accepted during a download.
func NodeUpdatingTx(ctx context.Context, tx pgx.Tx, machine string) (bool, error) {
	var updating bool
	err := tx.QueryRow(ctx, `SELECT coalesce(record#>>'{machine,updateStatus}','') IN ('pending','downloading','restarting')
 FROM aib_cp_machines WHERE id=$1 AND NOT revoked FOR SHARE`, machine).Scan(&updating)
	return updating, missingRow(err)
}

func nodeUpdatingError() error {
	return conflict("NODE_UPDATING", "The execution Node is updating. Wait for it to reconnect before starting new work.")
}

// Revoked access must not leave an automatic wake armed for a later grant.
func denyRecovery(ctx context.Context, tx pgx.Tx, previous Session, now time.Time) (contract.CommittedChanges, error) {
	s, err := readSession(ctx, tx, previous.ID, true)
	if err != nil || s.Version != previous.Version || !s.recoveryAttempt || s.Status != "idle" || s.ArchivedAt != nil {
		return nil, err
	}
	return interrupt(ctx, tx, &s, "recovery_denied", "Automatic recovery stopped. Check the session owner, workspace access and native history before resuming.", now)
}

func removePendingRecovery(ctx context.Context, tx pgx.Tx, id string) error {
	_, err := tx.Exec(ctx, `DELETE FROM aib_cp_session_inbox WHERE session_id=$1 AND command_id IS NULL AND record->>'kind'='node_recovery'`, id)
	return err
}

func cancelPendingRecovery(ctx context.Context, tx pgx.Tx, s *Session, source string, now time.Time) (contract.CommittedChanges, error) {
	if err := removePendingRecovery(ctx, tx, s.ID); err != nil {
		return nil, err
	}
	s.WorkIntent, s.recoveryAttempt = intentStop, false
	kind, actor, title := "session.turn.canceled", "user", "Session turn canceled"
	if source != "" {
		kind, actor, title = "session.turn.interrupted", "session", "Session turn interrupted"
	}
	details := map[string]any{"actor": actor, "reason": "recovery_canceled"}
	if source != "" {
		details["actorSessionId"] = source
	}
	if err := queueMessageChange(ctx, tx, *s, newID("evt_"), kind, map[string]any{"title": title, "details": details}, now); err != nil {
		return nil, err
	}
	return sessionChanges(*s), saveSession(ctx, tx, *s, now)
}
