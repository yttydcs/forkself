package kernel

import (
	"context"
	_ "embed"
	"errors"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
)

//go:embed collaboration.sql
var CollaborationSchema string

const caseFields = `select c.created_by,c.id,c.project_id,c.title,c.objective,c.priority,c.max_sessions,c.status,c.version,
 coalesce(c.owner_session_id,''),coalesce(c.owner_resident_id,''),coalesce(c.source_session_id,''),coalesce(c.workspace_id,''),coalesce(c.parent_case_id,''),`

const boardSelect = caseFields + `
 array(select session_id from aib_work_sessions where case_id=c.id order by joined_at,session_id),` + boardTotals

// Sum all progress indicators in one pass over this Case's tasks. Canceled
// work and repair findings still contribute to the original raw counters.
const boardTotals = `totals.*,0,0,'',c.updated_at from aib_work_cases c
 cross join lateral (select count(*),count(*) filter(where state='done'),
 count(*) filter(where origin_review_id is null and state<>'canceled'),
 count(*) filter(where origin_review_id is null and state='done'),
 count(*) filter(where origin_review_id is not null and state='done')
 from aib_work_tasks where case_id=c.id) totals`

const lockedCaseFields = caseFields + `null::text[],0,0,0,0,0,0,0,'',c.updated_at`

func workRows[T any](ctx context.Context, tx pgx.Tx, q string, args ...any) ([]T, error) {
	rows, e := tx.Query(ctx, q, args...)
	if e != nil {
		return nil, e
	}
	return pgx.CollectRows(rows, pgx.RowToStructByPos[T])
}

func (s Collaboration) BoardTx(ctx context.Context, tx pgx.Tx, a Actor, projectID string) ([]BoardCase, error) {
	if _, e := s.Access.AuthorizeWorkTx(ctx, tx, a, projectID, false); e != nil {
		return nil, e
	}
	return workRows[BoardCase](ctx, tx, boardSelect+" where c.project_id=$1 order by c.updated_at desc,c.id", projectID)
}

func detail(ctx context.Context, tx pgx.Tx, id string) (BoardDetail, error) {
	var d BoardDetail
	cases, e := workRows[BoardCase](ctx, tx, boardSelect+" where c.id=$1", id)
	if e != nil {
		return d, e
	}
	if len(cases) == 0 {
		return d, missing()
	}
	d.Case = cases[0]
	d.Sessions = make([]BoardSession, len(d.Case.SessionIDs))
	for i, sessionID := range d.Case.SessionIDs {
		d.Sessions[i] = BoardSession{SessionID: sessionID}
	}
	d.Tasks, e = workRows[BoardTask](ctx, tx, `select id,title,acceptance,coalesce(assignee_session_id,''),version,state,
 array(select prerequisite_id from aib_work_dependencies where case_id=t.case_id and task_id=t.id order by prerequisite_id),
 coalesce(current_submission_id,''),coalesce(origin_review_id,''),reviewers
 from aib_work_tasks t where case_id=$1 order by created_at,id`, id)
	if e != nil {
		return d, e
	}
	d.Submissions, e = workRows[BoardSubmission](ctx, tx, `select id,task_id,revision,artifact_ref,summary,submitted_by,resolves
 from aib_work_submissions where case_id=$1 order by created_at,id`, id)
	if e != nil {
		return d, e
	}
	d.Reviews, e = workRows[BoardReview](ctx, tx, `select id,task_id,submission_id,requirement_key,original_session_id,assigned_session_id,assignment_rev,status,summary
 from aib_work_reviews where case_id=$1 order by task_id,submission_id,requirement_key`, id)
	return d, e
}

func workMissing(e error) error {
	if errors.Is(e, pgx.ErrNoRows) {
		return missing()
	}
	return e
}

func (s Collaboration) DetailTx(ctx context.Context, tx pgx.Tx, a Actor, id string) (BoardDetail, error) {
	var project string
	if e := tx.QueryRow(ctx, `select project_id from aib_work_cases where id=$1`, id).Scan(&project); e != nil {
		return BoardDetail{}, workMissing(e)
	}
	if _, e := s.Access.AuthorizeWorkTx(ctx, tx, a, project, false); e != nil {
		return BoardDetail{}, e
	}
	// Keep all detail queries on one case revision even with READ COMMITTED.
	if _, e := tx.Exec(ctx, `select id from aib_work_cases where id=$1 for share`, id); e != nil {
		return BoardDetail{}, e
	}
	d, err := detail(ctx, tx, id)
	// The web timeline is read-only. In particular, do not rescan the
	// Case's history while a full mutation result holds the write lock.
	if err == nil && webBoardReader(a) && len(d.Tasks) != 0 {
		err = boardTimes(ctx, tx, &d)
	}
	return d, err
}

// All mutations lock the same case row before examining task and review generations.
// A review never compares the case version: independent reviewers may decide in parallel.
type workChange struct {
	ctx     context.Context
	tx      pgx.Tx
	actor   Actor
	manager bool
	compact bool
	publish WorkPublisher
	BoardDetail
}

func (s Collaboration) authorize(ctx context.Context, tx pgx.Tx, a Actor, project string, targets []string) (bool, error) {
	if !workText(project, 256) || a.UserID == "" || a.Runtime != (a.SessionID != "") {
		return false, forbidden()
	}
	admin, e := s.Access.AuthorizeWorkTx(ctx, tx, a, project, true)
	if e != nil {
		return false, e
	}
	ids := append(slices.Clone(targets), a.SessionID)
	slices.Sort(ids)
	for _, id := range slices.Compact(ids) {
		if id == "" {
			continue
		}
		if !workText(id, 256) {
			return false, invalid("Invalid session ID")
		}
		if e = s.Access.CheckWorkSessionTx(ctx, tx, a, project, id); e != nil {
			return false, e
		}
	}
	return admin, nil
}

func (s Collaboration) lock(ctx context.Context, tx pgx.Tx, a Actor, id string, targets ...string) (*workChange, error) {
	var project, creator string
	if e := tx.QueryRow(ctx, `select project_id from aib_work_cases where id=$1`, id).Scan(&project); e != nil {
		return nil, workMissing(e)
	}
	admin, e := s.authorize(ctx, tx, a, project, targets)
	if e != nil {
		return nil, e
	}
	if e = tx.QueryRow(ctx, `select created_by from aib_work_cases where id=$1 for update`, id).Scan(&creator); e != nil {
		return nil, workMissing(e)
	}
	var d BoardDetail
	d.Case, e = caseHeader(ctx, tx, id, false)
	if e != nil {
		return nil, e
	}
	if d.Case.Status == "canceled" || d.Case.Status == "succeeded" {
		return nil, conflict("Case is closed")
	}
	manager := a.SessionID != "" && a.SessionID == d.Case.OwnerSessionID || a.SessionID == "" && (admin || creator == a.UserID)
	return &workChange{ctx: ctx, tx: tx, actor: a, manager: manager, compact: s.Compact, publish: s.Publish, BoardDetail: d}, nil
}

func (w *workChange) exec(q string, args ...any) error {
	_, e := w.tx.Exec(w.ctx, q, args...)
	return e
}

func (w *workChange) member(id string) bool {
	return id != "" && slices.Contains(w.Sessions, BoardSession{id})
}

func (w *workChange) join(ids ...string) error {
	for _, id := range ids {
		if id == "" || w.member(id) {
			continue
		}
		if e := w.exec(`insert into aib_work_sessions(case_id,session_id) values($1,$2) on conflict do nothing`, w.Case.ID, id); e != nil {
			return e
		}
		w.Sessions = append(w.Sessions, BoardSession{id})
	}
	return nil
}

type workNotice struct {
	kind, task, submission string
	payload                any
}

func (w *workChange) record(kind, subject string, input any, notices map[string]workNotice) error {
	c := w.Case
	if e := w.exec(`update aib_work_cases set version=$2,status=$3,owner_session_id=nullif($4,''),priority=$5,max_sessions=$6,
 owner_resident_id=nullif($7,''),updated_at=clock_timestamp() where id=$1`, c.ID, c.Version+1, c.Status, c.OwnerSessionID, c.Priority, c.MaxSessions, c.OwnerResidentID); e != nil {
		return e
	}
	if e := w.exec(`insert into aib_work_events(case_id,seq,actor_user_id,actor_session_id,kind,subject_id,payload)
 values($1,$2,$3,$4,$5,$6,$7)`, c.ID, c.Version+1, w.actor.UserID, w.actor.SessionID, kind, subject, input); e != nil {
		return e
	}
	var recipients []string
	for id, n := range notices {
		if id == "" {
			continue
		}
		recipients = append(recipients, id)
		if e := w.exec(`insert into aib_work_notices(case_id,seq,recipient_session_id,kind,task_id,submission_id,payload)
 values($1,$2,$3,$4,$5,$6,$7)`, c.ID, c.Version+1, id, n.kind, n.task, n.submission, n.payload); e != nil {
			return e
		}
	}
	if w.publish != nil {
		return w.publish(w.ctx, w.tx, WorkEvent{ProjectID: c.ProjectID, CreatorID: c.CreatorID, CaseID: c.ID, Kind: kind, SubjectID: subject, Seq: c.Version + 1, Recipients: recipients})
	}
	return nil
}

func (w *workChange) finish(kind, subject string, input any, notices map[string]workNotice) (BoardDetail, error) {
	if err := w.record(kind, subject, input, notices); err != nil {
		return BoardDetail{}, err
	}
	c := w.Case
	if w.compact {
		q := FocusQuery{View: "summary", Limit: 25}
		if strings.HasPrefix(kind, "task.") {
			q.View, q.TaskID = "task", subject
		} else if strings.HasPrefix(kind, "review.") {
			q.View = "task"
			if e := w.tx.QueryRow(w.ctx, `select task_id from aib_work_reviews where case_id=$1 and id=$2`, c.ID, subject).Scan(&q.TaskID); e != nil {
				return BoardDetail{}, e
			}
		}
		return workFocus(w.ctx, w.tx, c.ID, q)
	}
	return detail(w.ctx, w.tx, c.ID)
}

func workText(v string, max int) bool {
	return strings.TrimSpace(v) != "" && utf8.RuneCountInString(v) <= max && !strings.ContainsRune(v, 0)
}

func workLimits(priority string, max int) error {
	if !slices.Contains([]string{"P0", "P1", "P2", "P3"}, priority) || max < 0 || max > 128 {
		return invalid("Use priority P0-P3 and maxSessions 0-128 (0 for unlimited)")
	}
	return nil
}

func (s Collaboration) CreateTx(ctx context.Context, tx pgx.Tx, a Actor, in WorkCreate) (BoardDetail, error) {
	if in.Priority == "" {
		in.Priority = "P2"
	}
	if in.MaxSessions == nil {
		maxSessions := 5
		in.MaxSessions = &maxSessions
	}
	if e := workLimits(in.Priority, *in.MaxSessions); e != nil {
		return BoardDetail{}, e
	}
	if !workText(in.Title, 256) || !workText(in.Objective, 32000) {
		return BoardDetail{}, invalid("Case needs a title and objective")
	}
	if in.OwnerResidentID != "" {
		if in.OwnerSessionID != "" {
			return BoardDetail{}, invalid("Choose a session or a resident owner, not both")
		}
		session, e := s.Access.WorkResidentSessionTx(ctx, tx, a, in.ProjectID, in.OwnerResidentID)
		if e != nil {
			return BoardDetail{}, e
		}
		in.OwnerSessionID = session
	} else if in.OwnerSessionID == "" {
		in.OwnerSessionID = a.SessionID
	}
	if _, e := s.authorize(ctx, tx, a, in.ProjectID, []string{in.OwnerSessionID}); e != nil {
		return BoardDetail{}, e
	}
	if in.WorkspaceID != "" {
		if e := s.Access.CheckWorkWorkspaceTx(ctx, tx, a, in.ProjectID, in.WorkspaceID); e != nil {
			return BoardDetail{}, e
		}
	}
	if in.ParentCaseID != "" {
		var state string
		if e := tx.QueryRow(ctx, `select status from aib_work_cases where id=$1 and project_id=$2 for share`, in.ParentCaseID, in.ProjectID).Scan(&state); e != nil {
			return BoardDetail{}, workMissing(e)
		}
		if state != "active" && state != "open" {
			return BoardDetail{}, conflict("Parent case is not active")
		}
	}
	c := BoardCase{ID: newID("case_"), Priority: in.Priority, MaxSessions: *in.MaxSessions, OwnerSessionID: in.OwnerSessionID, OwnerResidentID: in.OwnerResidentID, Status: "open"}
	if c.OwnerSessionID != "" {
		c.Status = "active"
	}
	c.ProjectID, c.CreatorID = in.ProjectID, a.UserID
	w := workChange{ctx: ctx, tx: tx, actor: a, compact: s.Compact, publish: s.Publish, BoardDetail: BoardDetail{Case: c}}
	if e := w.exec(`insert into aib_work_cases(id,project_id,title,objective,priority,max_sessions,status,owner_session_id,source_session_id,workspace_id,parent_case_id,created_by)
 values($1,$2,$3,$4,$5,$6,$7,nullif($8,''),nullif($9,''),nullif($10,''),nullif($11,''),$12)`, c.ID, in.ProjectID, in.Title, in.Objective, c.Priority, c.MaxSessions, c.Status, c.OwnerSessionID, a.SessionID, in.WorkspaceID, in.ParentCaseID, a.UserID); e != nil {
		return BoardDetail{}, e
	}
	if e := w.join(a.SessionID, c.OwnerSessionID); e != nil {
		return BoardDetail{}, e
	}
	notices := map[string]workNotice{}
	if c.OwnerSessionID != a.SessionID {
		notices[c.OwnerSessionID] = workNotice{kind: "owner_assigned", payload: in}
	}
	return w.finish("case.created", c.ID, in, notices)
}

func (s Collaboration) ManageTx(ctx context.Context, tx pgx.Tx, a Actor, id string, in WorkManage) (BoardDetail, error) {
	if in.OwnerResidentID != "" {
		if in.Action != "assign_owner" || in.SessionID != "" {
			return BoardDetail{}, invalid("Use ownerResidentId only for assigning a resident instead of a session")
		}
		var project string
		if e := tx.QueryRow(ctx, `select project_id from aib_work_cases where id=$1`, id).Scan(&project); e != nil {
			return BoardDetail{}, workMissing(e)
		}
		session, e := s.Access.WorkResidentSessionTx(ctx, tx, a, project, in.OwnerResidentID)
		if e != nil {
			return BoardDetail{}, e
		}
		in.SessionID = session
	}
	w, e := s.lock(ctx, tx, a, id, in.SessionID)
	if e != nil {
		return BoardDetail{}, e
	}
	c := &w.Case
	if c.Version != in.ExpectedVersion {
		return BoardDetail{}, conflict("Refresh the case before changing it")
	}
	if in.Action != "configure" && (in.Priority != "" || in.MaxSessions != nil) {
		return BoardDetail{}, invalid("Use configure to change priority and maxSessions")
	}
	if in.Action != "join" && !w.manager {
		return BoardDetail{}, forbidden()
	}
	notices := map[string]workNotice{}
	switch in.Action {
	case "configure":
		if in.Priority == "" && in.MaxSessions == nil {
			return BoardDetail{}, invalid("Specify priority or maxSessions")
		}
		if in.Priority != "" {
			c.Priority = in.Priority
		}
		if in.MaxSessions != nil {
			c.MaxSessions = *in.MaxSessions
		}
		if e = workLimits(c.Priority, c.MaxSessions); e != nil {
			return BoardDetail{}, e
		}
	case "pause":
		if c.Status == "paused" {
			return BoardDetail{}, conflict("Case already paused")
		}
		c.Status = "paused"
	case "resume":
		if c.Status != "paused" {
			return BoardDetail{}, conflict("Case is not paused")
		}
		c.Status = "active"
		if c.OwnerSessionID == "" {
			c.Status = "open"
		}
	case "join", "assign_owner", "add_session":
		if in.Action == "join" {
			if a.SessionID == "" || in.SessionID != "" && in.SessionID != a.SessionID {
				return BoardDetail{}, forbidden()
			}
			in.SessionID = a.SessionID
		}
		if in.SessionID == "" {
			return BoardDetail{}, invalid("Session is required")
		}
		if e = w.join(in.SessionID); e != nil {
			return BoardDetail{}, e
		}
		if in.Action == "assign_owner" || in.Action == "join" && c.OwnerSessionID == "" {
			if e = w.assignOwner(in.SessionID, in.OwnerResidentID); e != nil {
				return BoardDetail{}, e
			}
			if c.OwnerSessionID != a.SessionID {
				notices[c.OwnerSessionID] = workNotice{kind: "owner_assigned", payload: in}
			}
		}
	case "cancel", "finalize":
		if in.Action == "finalize" {
			var hasResult, unfinished bool
			if e = tx.QueryRow(ctx, `select exists(select from aib_work_tasks where case_id=$1 and origin_review_id is null and state='done'),
 exists(select from aib_work_tasks where case_id=$1 and state not in ('done','canceled'))`, id).Scan(&hasResult, &unfinished); e != nil {
				return BoardDetail{}, e
			}
			if c.Status == "paused" || !hasResult {
				return BoardDetail{}, conflict("Need a completed non-repair task on an unpaused case")
			}
			if unfinished {
				return BoardDetail{}, conflict("Unfinished tasks remain")
			}
			c.Status = "succeeded"
		} else {
			c.Status = "canceled"
			if e = w.exec(`update aib_work_tasks set state='canceled',version=version+1 where case_id=$1 and state not in ('done','canceled')`, id); e != nil {
				return BoardDetail{}, e
			}
			if e = w.exec(`update aib_work_reviews set status='superseded' where case_id=$1 and status='pending'`, id); e != nil {
				return BoardDetail{}, e
			}
		}
		if e = w.exec(`update aib_work_notices set status='superseded' where case_id=$1 and status in ('pending','sent')`, id); e != nil {
			return BoardDetail{}, e
		}
	default:
		return BoardDetail{}, invalid("Unknown case action")
	}
	return w.finish("case."+in.Action, id, in, notices)
}

// JoinDelegateTx runs after the child session is inserted in the same transaction.
// Membership does not transfer the parent's ownership, assignment, or review authority.
func (s Collaboration) JoinDelegateTx(ctx context.Context, tx pgx.Tx, projectID, ownerID, caseID, parentID, childID string) error {
	if parentID == "" || childID == "" || parentID == childID || projectID == "" || ownerID == "" {
		return invalid("Invalid delegate identity")
	}
	a := Actor{UserID: ownerID, SessionID: parentID, Runtime: true, Scope: ScopeRef{Scope: "project", ID: projectID}}
	// A delegation adds one participant. Do not rebuild the entire board
	// before and after each insertion during a large fan-out.
	w, e := s.lock(ctx, tx, a, caseID, childID)
	if e != nil {
		return e
	}
	if w.Case.ProjectID != projectID {
		return forbidden()
	}
	var parent, child bool
	if e = tx.QueryRow(ctx, `select exists(select from aib_work_sessions where case_id=$1 and session_id=$2),
 exists(select from aib_work_sessions where case_id=$1 and session_id=$3)`, caseID, parentID, childID).Scan(&parent, &child); e != nil {
		return e
	}
	if !parent {
		return forbidden()
	}
	if w.Case.Status == "paused" {
		return conflict("Case is paused")
	}
	if child {
		return nil
	}
	if e = w.join(childID); e != nil {
		return e
	}
	return w.record("case.delegate", childID, object{"childSessionId": childID}, nil)
}
