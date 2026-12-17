package kernel

import (
	"context"
	"strings"

	"github.com/jackc/pgx/v5"
)

func (w *workChange) task(id string) (BoardTask, error) {
	for _, t := range w.Tasks {
		if t.ID == id {
			return t, nil
		}
	}
	return BoardTask{}, missing()
}

func (w *workChange) review(id string) (BoardReview, error) {
	for _, r := range w.Reviews {
		if r.ID == id {
			return r, nil
		}
	}
	return BoardReview{}, missing()
}

func (w *workChange) ready(ids []string) (bool, error) {
	states := make(map[string]string, len(w.Tasks))
	for _, t := range w.Tasks {
		// A finding can reopen during a later revision. Depend on its parent instead.
		if t.OriginReviewID == "" {
			states[t.ID] = t.State
		}
	}
	seen := make(map[string]bool)
	ready := true
	for _, id := range ids {
		if seen[id] || states[id] == "" || states[id] == "canceled" {
			return false, invalid("Use distinct non-canceled tasks from this case as prerequisites; depend on the parent task for review findings")
		}
		seen[id] = true
		ready = ready && states[id] == "done"
	}
	return ready, nil
}

func taskParticipants(in WorkTaskCreate) ([]string, error) {
	if !workText(in.Title, 256) || len(in.Acceptance) > 32000 || len(in.Reviewers) > 128 || len(in.DependsOn) > 256 {
		return nil, invalid("Invalid task title, acceptance, reviewers or dependencies")
	}
	ids := []string{in.AssigneeSessionID}
	seen := map[string]bool{}
	for _, r := range in.Reviewers {
		if !workText(r.Key, 128) || strings.TrimSpace(r.Key) != r.Key || seen[r.Key] || !workText(r.SessionID, 256) {
			return nil, invalid("Each reviewer needs a distinct key and a session")
		}
		if r.SessionID == in.AssigneeSessionID {
			return nil, invalid("The assignee cannot review their own submission")
		}
		seen[r.Key] = true
		ids = append(ids, r.SessionID)
	}
	return ids, nil
}

func (s Collaboration) TaskTx(ctx context.Context, tx pgx.Tx, a Actor, id string, in WorkTaskCreate) (BoardDetail, error) {
	ids, e := taskParticipants(in)
	if e != nil {
		return BoardDetail{}, e
	}
	w, e := s.lock(ctx, tx, a, id, ids...)
	if e != nil {
		return BoardDetail{}, e
	}
	if !w.manager {
		return BoardDetail{}, forbidden()
	}
	if w.Case.Status == "paused" {
		return BoardDetail{}, conflict("Case is paused")
	}
	// Edges only point from a freshly generated ID to existing tasks. This makes cycles impossible.
	if len(in.DependsOn) > 0 {
		rows, err := tx.Query(ctx, `select id,state from aib_work_tasks where case_id=$1 and id=any($2) and origin_review_id is null`, id, in.DependsOn)
		if err != nil {
			return BoardDetail{}, err
		}
		w.Tasks, err = pgx.CollectRows(rows, func(r pgx.CollectableRow) (BoardTask, error) {
			var task BoardTask
			err := r.Scan(&task.ID, &task.State)
			return task, err
		})
		if err != nil {
			return BoardDetail{}, err
		}
	}
	ready, e := w.ready(in.DependsOn)
	if e != nil {
		return BoardDetail{}, e
	}
	if e = w.join(ids...); e != nil {
		return BoardDetail{}, e
	}
	taskID := newID("task_")
	state := "open"
	notices := map[string]workNotice{}
	if in.AssigneeSessionID != "" {
		if !ready {
			return BoardDetail{}, conflict("Wait for prerequisites before assignment")
		}
		state = "working"
		if in.AssigneeSessionID != a.SessionID {
			notices[in.AssigneeSessionID] = workNotice{kind: "task_assigned", task: taskID, payload: in}
		}
	}
	if in.Reviewers == nil {
		in.Reviewers = []WorkReviewer{}
	}
	if e = w.exec(`insert into aib_work_tasks(case_id,id,title,acceptance,assignee_session_id,state,reviewers)
 values($1,$2,$3,$4,nullif($5,''),$6,$7)`, id, taskID, in.Title, in.Acceptance, in.AssigneeSessionID, state, in.Reviewers); e != nil {
		return BoardDetail{}, e
	}
	if len(in.DependsOn) > 0 {
		if e = w.exec(`insert into aib_work_dependencies(case_id,task_id,prerequisite_id) select $1,$2,unnest($3::text[])`, id, taskID, in.DependsOn); e != nil {
			return BoardDetail{}, e
		}
	}
	return w.finish("task.created", taskID, in, notices)
}

func (w *workChange) clearTaskNotices(taskID string) error {
	return w.exec(`update aib_work_notices set status='superseded' where case_id=$1 and task_id=$2 and status in ('pending','sent')`, w.Case.ID, taskID)
}

func (w *workChange) supersede(taskID string) error {
	if e := w.clearTaskNotices(taskID); e != nil {
		return e
	}
	return w.exec(`update aib_work_reviews set status='superseded' where case_id=$1 and task_id=$2 and status='pending'`, w.Case.ID, taskID)
}

func (s Collaboration) ManageTaskTx(ctx context.Context, tx pgx.Tx, a Actor, id, taskID string, in WorkTaskManage) (BoardDetail, error) {
	w, e := s.lockTask(ctx, tx, a, id, taskID, "", in.SessionID)
	if e != nil {
		return BoardDetail{}, e
	}
	if w.Case.Status == "paused" {
		return BoardDetail{}, conflict("Case is paused")
	}
	t, e := w.task(taskID)
	if e != nil {
		return BoardDetail{}, e
	}
	if t.Version != in.ExpectedVersion || t.State == "done" || t.State == "canceled" {
		return BoardDetail{}, conflict("Task closed or changed; refresh before assignment")
	}
	if in.Action != "claim" && !w.manager {
		return BoardDetail{}, forbidden()
	}
	notices := map[string]workNotice{}
	switch in.Action {
	case "claim", "assign":
		if in.Action == "claim" {
			if !w.member(a.SessionID) || in.SessionID != "" && in.SessionID != a.SessionID {
				return BoardDetail{}, forbidden()
			}
			if t.State != "open" {
				return BoardDetail{}, conflict("Task is already assigned")
			}
			in.SessionID = a.SessionID
		}
		if in.SessionID == "" || in.SessionID == t.AssigneeSessionID {
			return BoardDetail{}, invalid("Choose a new assignee")
		}
		ready, e := w.ready(t.DependsOn)
		if e != nil {
			return BoardDetail{}, e
		}
		if !ready {
			return BoardDetail{}, conflict("Task prerequisites incomplete")
		}
		for _, r := range t.Reviewers {
			if in.SessionID == r.SessionID {
				return BoardDetail{}, invalid("A required reviewer cannot take this task")
			}
		}
		if t.OriginReviewID != "" {
			r, e := w.review(t.OriginReviewID)
			if e != nil {
				return BoardDetail{}, e
			}
			parent, e := w.task(r.TaskID)
			if e != nil {
				return BoardDetail{}, e
			}
			if t.State == "in_review" {
				return BoardDetail{}, conflict("A repair under review cannot be transferred")
			}
			for _, reviewer := range parent.Reviewers {
				if reviewer.SessionID == in.SessionID {
					return BoardDetail{}, invalid("A required reviewer cannot take a repair")
				}
			}
		}
		if e = w.join(in.SessionID); e != nil {
			return BoardDetail{}, e
		}
		if t.CurrentSubmissionID != "" {
			if e = w.transferRepairs(t, in.SessionID); e != nil {
				return BoardDetail{}, e
			}
		}
		t.AssigneeSessionID = in.SessionID
		t.State = "working"
		if t.CurrentSubmissionID != "" {
			t.State = "changes_requested"
		}
		if in.SessionID != a.SessionID {
			notices[in.SessionID] = workNotice{kind: "task_assigned", task: taskID, payload: in}
		}
	case "cancel":
		if t.OriginReviewID != "" {
			return BoardDetail{}, conflict("Review findings can only close through re-review or parent cancellation")
		}
		var depended bool
		if e = tx.QueryRow(ctx, `select exists(select from aib_work_dependencies x join aib_work_tasks t on t.case_id=x.case_id and t.id=x.task_id
 where x.case_id=$1 and x.prerequisite_id=$2 and t.state<>'canceled')`, id, taskID).Scan(&depended); e != nil {
			return BoardDetail{}, e
		}
		if depended {
			return BoardDetail{}, conflict("Cancel dependent tasks first")
		}
		if e = w.exec(`update aib_work_tasks set state='canceled',version=version+1 where case_id=$1 and origin_review_id in
 (select id from aib_work_reviews where case_id=$1 and task_id=$2) and state not in ('done','canceled')`, id, taskID); e != nil {
			return BoardDetail{}, e
		}
		if e = w.clearRepairNotices(taskID, ""); e != nil {
			return BoardDetail{}, e
		}
		t.State = "canceled"
	default:
		return BoardDetail{}, invalid("Unknown task action")
	}
	if e = w.supersede(taskID); e != nil {
		return BoardDetail{}, e
	}
	if e = w.exec(`update aib_work_tasks set state=$3,assignee_session_id=nullif($4,''),version=version+1 where case_id=$1 and id=$2`, id, taskID, t.State, t.AssigneeSessionID); e != nil {
		return BoardDetail{}, e
	}
	return w.finish("task."+in.Action, taskID, in, notices)
}

func (w *workChange) completed(t BoardTask, notices map[string]workNotice) error {
	// Notify once even when one completion unblocks several tasks.
	var ready []string
	if e := w.tx.QueryRow(w.ctx, `select array(select d.task_id from aib_work_dependencies d
 join aib_work_tasks t on t.case_id=d.case_id and t.id=d.task_id
 where d.case_id=$1 and d.prerequisite_id=$2 and t.state='open'
 and not exists(select from aib_work_dependencies x join aib_work_tasks p on p.case_id=x.case_id and p.id=x.prerequisite_id
 where x.case_id=d.case_id and x.task_id=d.task_id and p.state<>'done') order by d.task_id)`, w.Case.ID, t.ID).Scan(&ready); e != nil {
		return e
	}
	kind := "task_completed"
	if len(ready) > 0 {
		kind = "dependencies_ready"
	}
	notices[w.Case.OwnerSessionID] = workNotice{kind: kind, task: t.ID, submission: t.CurrentSubmissionID, payload: object{"taskId": t.ID, "readyTaskIds": ready}}
	return nil
}

// Invalidate reminders to the previous integrator. Independently delegated repair
// assignments survive an integrator change but not cancellation of the parent.
func (w *workChange) clearRepairNotices(taskID, recipient string) error {
	return w.exec(`update aib_work_notices n set status='superseded'
 from aib_work_tasks f join aib_work_reviews r on r.case_id=f.case_id and r.id=f.origin_review_id
 where n.case_id=$1 and f.case_id=n.case_id and n.task_id=f.id and r.task_id=$2
 and n.status in ('pending','sent') and ($3='' or n.recipient_session_id=$3)`, w.Case.ID, taskID, recipient)
}

func (w *workChange) transferRepairs(t BoardTask, next string) error {
	if e := w.clearRepairNotices(t.ID, t.AssigneeSessionID); e != nil {
		return e
	}
	return w.exec(`update aib_work_tasks f set assignee_session_id=$4,state='working',version=f.version+1
 from aib_work_reviews r where f.case_id=$1 and r.case_id=f.case_id and r.id=f.origin_review_id and r.task_id=$2
 and f.assignee_session_id=$3 and f.current_submission_id is null and f.state in ('working','in_review')`,
		w.Case.ID, t.ID, t.AssigneeSessionID, next)
}
