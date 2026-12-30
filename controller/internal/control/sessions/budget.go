package sessions

import (
	"context"
	"errors"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/contract"
	"github.com/yttydcs/forkself/controller/internal/pgutil"
)

type Budget struct {
	MaxSessions       int `json:"maxSessions"`
	ForegroundReserve int `json:"foregroundReserve"`
	MaxPerAccount     int `json:"maxPerAccount"`
}

type Limit struct {
	Budget
	DefaultMaxSessions int  `json:"defaultMaxSessions"`
	Configured         bool `json:"configured"`
	Running            int  `json:"running"`
	Queued             int  `json:"queued"`
}

type BudgetStatus struct {
	User    Limit `json:"user"`
	Project Limit `json:"project"`
}

type CaseUsage struct {
	Running     int    `json:"running"`
	Queued      int    `json:"queued"`
	QueueReason string `json:"queueReason,omitempty"`
}

// A blocking tool can occupy the only slot a same-owner, same-project
// responder would need to answer it. Ignore all unrelated running turns:
// temporary contention must never change the question's handler.
func NativeQuestionHoldsOnlySlot(ctx context.Context, tx pgx.Tx, requester, workID string) (bool, error) {
	var blocked bool
	err := tx.QueryRow(ctx, `SELECT EXISTS (
 SELECT FROM aib_cp_session_slots s WHERE s.id=$1 AND (
    EXISTS (SELECT FROM aib_cp_effective_budgets(s.owner_id,s.project_id) b
      WHERE b.max_sessions=1 OR (s.background_turn AND b.max_sessions-b.foreground_reserve=1))
    OR ($2<>'' AND s.work_case_id=$2 AND EXISTS (SELECT FROM aib_cp_work_schedule w
      WHERE w.case_id=$2 AND w.session_id=s.id AND w.max_sessions=1))
 ))`, requester, workID).Scan(&blocked)
	return blocked, err
}

// A project budget spans all members. A personal budget spans all projects.
func (r *Repository) SetBudgetTx(ctx context.Context, tx pgx.Tx, owner, project string, b Budget) error {
	return saveBudgetTx(ctx, tx, owner, project, &b)
}

func (r *Repository) ResetBudgetTx(ctx context.Context, tx pgx.Tx, owner, project string) error {
	return saveBudgetTx(ctx, tx, owner, project, nil)
}

func saveBudgetTx(ctx context.Context, tx pgx.Tx, owner, project string, b *Budget) error {
	scope, id := "user", owner
	if project != "" {
		scope, id = "project", project
	}
	if !contract.EntityID(id).Valid() || b != nil && (b.MaxSessions < 0 || b.MaxSessions > 1024 || b.MaxPerAccount < 0 || b.MaxPerAccount > 1024 || b.ForegroundReserve < 0 || b.ForegroundReserve > max(b.MaxSessions-1, 0)) {
		return invalid("Session and account limits must be 0..1024. Reserve fewer foreground slots than the session limit, or zero when unlimited.")
	}
	if err := pgutil.LockTransactionKey(ctx, tx, "session-budget-"+scope, id); err != nil {
		return err
	}
	if b == nil {
		_, err := tx.Exec(ctx, "DELETE FROM aib_cp_session_budgets WHERE scope=$1 AND scope_id=$2", scope, id)
		return err
	}
	_, err := tx.Exec(ctx, `INSERT INTO aib_cp_session_budgets(scope,scope_id,max_sessions,foreground_reserve,max_per_account)
 VALUES($1,$2,$3,$4,$5) ON CONFLICT(scope,scope_id) DO UPDATE SET max_sessions=$3,foreground_reserve=$4,max_per_account=$5`, scope, id, b.MaxSessions, b.ForegroundReserve, b.MaxPerAccount)
	return err
}

func (r *Repository) Budget(ctx context.Context, owner, project string) (BudgetStatus, error) {
	var out BudgetStatus
	rows, err := pgutil.Executor(ctx, r.pool).Query(ctx, `WITH waiting AS (
  SELECT DISTINCT s.id,s.owner_id,s.project_id FROM aib_cp_session_inbox i JOIN aib_cp_sessions s ON s.id=i.session_id
  WHERE i.command_id IS NULL AND s.archived_at IS NULL AND s.status IN ('idle','opening','running','waiting_permission')
    AND (s.owner_id=$1 OR s.project_id=$2 AND $2<>'')
 )
 SELECT scope,max_sessions,foreground_reserve,max_per_account,default_max,configured,
 (SELECT count(*) FROM aib_cp_session_slots WHERE CASE WHEN scope='user' THEN owner_id=$1 ELSE project_id=$2 END),
 (SELECT count(*) FROM waiting WHERE CASE WHEN scope='user' THEN owner_id=$1 ELSE project_id=$2 END)
 FROM aib_cp_effective_budgets($1,$2)`, owner, project)
	if err != nil {
		return out, err
	}
	defer rows.Close()
	for rows.Next() {
		var scope string
		var l Limit
		if err := rows.Scan(&scope, &l.MaxSessions, &l.ForegroundReserve, &l.MaxPerAccount, &l.DefaultMaxSessions, &l.Configured, &l.Running, &l.Queued); err != nil {
			return out, err
		}
		if scope == "user" {
			out.User = l
		} else {
			out.Project = l
		}
	}
	return out, rows.Err()
}

// Bulk reads must not recount every Case's slots for every queued envelope.
// Keep the canonical reason for exceptional memberships and configured scope
// limits. Admission always checks the full policy again under the scope locks.
const batchInboxSchedule = `(
 SELECT i.id,i.session_id,i.work_id,i.ord,i.priority,s.project_id,s.archived_at,s.status,
        s.meta,s.machine_id,s.worker_machine_id,s.instance_id,s.execution_epoch,s.parent_session_id,s.work_case_id,s.resident_id,s.resident_epoch,
        ub.scope IS NOT NULL OR pb.scope IS NOT NULL AS scope_limited,
        CASE WHEN w.max_sessions>0 THEN w.max_sessions-coalesce(used.n,0)+(own.id IS NOT NULL)::int
             ELSE 0 END AS case_free,
        CASE
          WHEN i.work_id<>'' AND (w.status IS NULL OR w.status NOT IN ('open','active')) THEN i.reason
          WHEN w.max_sessions>0 AND used.n - (own.id IS NOT NULL)::int >= w.max_sessions THEN 'CASE_LIMIT'
          WHEN ub.scope IS NOT NULL OR pb.scope IS NOT NULL THEN i.reason
          ELSE ''
        END AS reason
 FROM aib_cp_inbox_schedule i
 JOIN aib_cp_sessions s ON s.id=i.session_id
 LEFT JOIN aib_cp_work_schedule w ON (w.case_id,w.session_id,w.project_id)=(i.work_id,i.session_id,s.project_id)
 LEFT JOIN (SELECT work_case_id,count(*) AS n FROM aib_cp_session_slots
            WHERE work_case_id<>'' GROUP BY work_case_id) used ON used.work_case_id=w.case_id
 LEFT JOIN aib_cp_session_slots own ON own.id=s.id AND own.work_case_id=w.case_id AND own.work_case_id<>''
 LEFT JOIN aib_cp_session_budgets ub ON ub.scope='user' AND ub.scope_id=s.owner_id
   AND (ub.max_sessions>0 OR ub.max_per_account>0)
 LEFT JOIN aib_cp_session_budgets pb ON pb.scope='project' AND pb.scope_id=s.project_id
   AND (pb.max_sessions>0 OR pb.max_per_account>0)
)`

func (r *Repository) CaseStats(ctx context.Context, project string) (map[string]CaseUsage, error) {
	return r.CaseStatsFor(ctx, project, "")
}

func (r *Repository) CaseStatsFor(ctx context.Context, project, caseID string) (map[string]CaseUsage, error) {
	out := make(map[string]CaseUsage)
	rows, err := pgutil.Executor(ctx, r.pool).Query(ctx, `SELECT work_id,count(*) FILTER(WHERE active),count(DISTINCT sid) FILTER(WHERE NOT active),coalesce(min(nullif(reason,'')),'')
 FROM (
 SELECT work_case_id AS work_id,id AS sid,true AS active,'' AS reason FROM aib_cp_session_slots WHERE project_id=$1 AND work_case_id<>'' AND ($2='' OR work_case_id=$2)
 UNION ALL
 SELECT i.work_id,i.session_id,false,CASE WHEN i.status='idle' OR i.status='opening' AND coalesce((i.meta->>'hibernated')::boolean,false) THEN i.reason ELSE 'SESSION_BUSY' END
 FROM `+batchInboxSchedule+` i
 WHERE i.project_id=$1 AND i.archived_at IS NULL AND i.status IN ('idle','opening','running','waiting_permission') AND i.work_id<>'' AND ($2='' OR i.work_id=$2)
 ) pending GROUP BY work_id`, project, caseID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var id string
		var usage CaseUsage
		if err := rows.Scan(&id, &usage.Running, &usage.Queued, &usage.QueueReason); err != nil {
			return nil, err
		}
		out[id] = usage
	}
	return out, rows.Err()
}

// A turn may outlive its Case. Only a confirmed success releases its
// attribution. Paused, canceled and missing memberships still block admission.
func workCaseSucceeded(ctx context.Context, tx pgx.Tx, projectID, sessionID, caseID string) (bool, error) {
	var done bool
	err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT FROM aib_cp_work_schedule
 WHERE project_id=$1 AND session_id=$2 AND case_id=$3 AND status='succeeded')`, projectID, sessionID, caseID).Scan(&done)
	return done, err
}

// AttachWorkTurnTx attributes an already running creator turn to its new
// Case. It never allocates a second slot, changes the turn's foreground
// reservation, or transfers an active Case turn to a nested Case.
func (r *Repository) AttachWorkTurnTx(ctx context.Context, tx pgx.Tx, sessionID, caseID string) error {
	if !contract.EntityID(sessionID).Valid() || !contract.EntityID(caseID).Valid() {
		return invalid("Invalid work Case or creator session ID.")
	}
	s, err := readSession(ctx, tx, sessionID, true)
	if err != nil {
		return err
	}
	if s.Status != "running" || s.Hibernated || s.ArchivedAt != nil || s.ActiveWorkCaseID == caseID {
		return nil
	}
	if s.ActiveWorkCaseID != "" {
		done, err := workCaseSucceeded(ctx, tx, s.ProjectID, s.ID, s.ActiveWorkCaseID)
		if err != nil || !done {
			return err
		}
	}
	if err := pgutil.LockTransactionKey(ctx, tx, "session-budget-project", s.ProjectID); err != nil {
		return err
	}
	tag, err := tx.Exec(ctx, `UPDATE aib_cp_sessions s SET work_case_id=$2 WHERE s.id=$1 AND EXISTS(
 SELECT FROM aib_cp_work_schedule w WHERE w.session_id=s.id AND w.project_id=s.project_id AND w.case_id=$2
 AND w.status IN ('open','active') AND (w.max_sessions=0 OR w.max_sessions>(SELECT count(*) FROM aib_cp_session_slots WHERE work_case_id=$2))
 )`, sessionID, caseID)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return conflict("CASE_NOT_AVAILABLE", "The creator must belong to an active Case with a free slot.")
	}
	return nil
}

// PruneWorkInboxTx invalidates reminders handed off before a reassignment,
// replacement submission or decision. Match the whole notice identity, never
// a delegated prompt (no workSeq) or a command already bound by dispatch.
// This path locks only inbox rows and never waits on the session afterwards.
func (r *Repository) PruneWorkInboxTx(ctx context.Context, tx pgx.Tx, caseID string) error {
	if !contract.EntityID(caseID).Valid() {
		return invalid("Invalid work Case ID.")
	}
	_, err := tx.Exec(ctx, `DELETE FROM aib_cp_session_inbox i USING aib_cp_obsolete_work n
 WHERE i.command_id IS NULL AND i.record->>'source'='work_case'
 AND i.record#>>'{attributes,workCaseId}'=$1 AND n.case_id=$1 AND n.session_id=i.session_id
 AND n.seq=CASE WHEN i.record->>'source'='work_case' THEN (i.record#>>'{attributes,workSeq}')::bigint END`, caseID)
	return err
}

// ClearWorkInboxTx removes only pending notifications. Bound messages have
// already started and remain linked to the command until its ACK.
func (r *Repository) ClearWorkInboxTx(ctx context.Context, tx pgx.Tx, caseID string) error {
	if !contract.EntityID(caseID).Valid() {
		return invalid("Invalid work Case ID.")
	}
	// Dispatch locks the session before binding inbox rows, so cleanup must
	// take the same order even when a session has several queued Cases.
	if _, err := tx.Exec(ctx, `SELECT s.id FROM aib_cp_sessions s
 WHERE s.work_case_id=$1 AND (s.meta @> '{"recoveryAttempt":true}' OR
   (s.status='opening' AND s.parent_session_id IS NOT NULL AND (s.meta->>'hibernated')::boolean)) AND EXISTS (
 SELECT FROM aib_cp_session_inbox i WHERE i.session_id=s.id AND i.command_id IS NULL
 AND i.record->>'source'='work_case' AND i.record#>>'{attributes,workCaseId}'=$1
 ) ORDER BY s.id FOR UPDATE`, caseID); err != nil {
		return err
	}
	_, err := tx.Exec(ctx, `WITH retired AS (
 DELETE FROM aib_cp_session_inbox WHERE command_id IS NULL
 AND record->>'source'='work_case' AND record#>>'{attributes,workCaseId}'=$1 RETURNING session_id,record->>'kind' AS kind
 )
 UPDATE aib_cp_sessions SET version=version+1,updated_at=now(),
 status=CASE WHEN status='opening' AND (meta->>'hibernated')::boolean THEN 'closed' ELSE status END,
 meta=meta || '{"workIntent":"stop","recoveryAttempt":false}'::jsonb
    || CASE WHEN status='opening' THEN '{"hibernated":false}'::jsonb ELSE '{}'::jsonb END
 WHERE work_case_id=$1 AND (
    (status='opening' AND parent_session_id IS NOT NULL AND (meta->>'hibernated')::boolean AND id IN (SELECT session_id FROM retired))
    OR (meta @> '{"recoveryAttempt":true}' AND id IN (SELECT session_id FROM retired WHERE kind='node_recovery')))`, caseID)
	return err
}

func budgetBlocked(err error) bool {
	var problem *contract.Problem
	return errors.As(err, &problem) && problem.Code == "SESSION_BUDGET"
}

// Deferred opens are continuations too, but their pending Case work must
// still be admitted against the original Case.
func (c Command) resumesCurrentTurn(status string) bool {
	return c.continuation && c.envelope == "" && c.delegatedBy == "" && (status == "running" || status == "waiting_permission")
}

// Lock scopes before counting in a separate READ COMMITTED statement. Even
// absent budgets serialize with concurrent configuration, without a global lock.
func admitTurn(ctx context.Context, tx pgx.Tx, c Command) error {
	var owner, project, work, status string
	var background, automated, held bool
	err := tx.QueryRow(ctx, `SELECT owner_id,project_id,work_case_id,status,background_turn,
 coalesce(meta#>>'{session,accountFailureHold}','')='true',
 resident_id IS NOT NULL OR parent_session_id IS NOT NULL OR coalesce(meta#>>'{session,caseId}','')<>''
 FROM aib_cp_sessions WHERE id=$1`, c.SessionID).Scan(&owner, &project, &work, &status, &background, &held, &automated)
	if err != nil {
		return missingRow(err)
	}
	if held {
		return conflict("SESSION_ACCOUNT_HOLD", "The session owner must send a new message after resolving the account failure.")
	}
	if err := pgutil.LockTransactionKey(ctx, tx, "session-budget-user", owner); err != nil {
		return err
	}
	if project != "" {
		if err := pgutil.LockTransactionKey(ctx, tx, "session-budget-project", project); err != nil {
			return err
		}
	}
	if work != "" && c.resumesCurrentTurn(status) {
		done, err := workCaseSucceeded(ctx, tx, project, c.SessionID, work)
		if err != nil {
			return err
		}
		if done {
			work = ""
		}
	} else if !c.continuation && c.delegatedBy == "" {
		work, background = "", c.Type == "open" && automated
		if c.envelope != "" || c.Type == "open" {
			// A wake must charge the very same Case as the pending inbox turn.
			err = tx.QueryRow(ctx, `SELECT q.work_id,q.background FROM aib_cp_inbox_schedule q JOIN aib_cp_session_inbox i USING(session_id,id)
    WHERE q.session_id=$1 AND ($2='' OR q.id=$2) ORDER BY (i.record->>'kind' IS DISTINCT FROM 'node_recovery'),(q.reason<>''),q.priority,q.ord LIMIT 1`, c.SessionID, c.envelope).Scan(&work, &background)
			if err != nil && (!errors.Is(err, pgx.ErrNoRows) || c.envelope != "") {
				return missingRow(err)
			}
		}
	}
	var reason string
	if err := tx.QueryRow(ctx, `SELECT aib_cp_budget_reason($1,$2,$3,$4)`, c.SessionID, work, background, c.delegatedBy).Scan(&reason); err != nil {
		return err
	}
	if reason != "" {
		return conflict("SESSION_BUDGET", "Session waiting for capacity ("+reason+"). Retry when capacity is available.")
	}
	_, err = tx.Exec(ctx, `UPDATE aib_cp_sessions SET work_case_id=$2,background_turn=$3 WHERE id=$1 AND (work_case_id,background_turn) IS DISTINCT FROM ($2,$3)`, c.SessionID, work, background)
	return err
}
