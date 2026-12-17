package kernel

import (
	"context"
	"strings"

	"github.com/jackc/pgx/v5"
)

// BoardPageTx reads in stable ID order without expanding membership.
// Filtering runs before pagination and searches the unabridged objective.
func (s Collaboration) BoardPageTx(ctx context.Context, tx pgx.Tx, a Actor, project, after, status, query string, limit int) ([]BoardCase, string, error) {
	if _, err := s.Access.AuthorizeWorkTx(ctx, tx, a, project, false); err != nil {
		return nil, "", err
	}
	if limit < 1 || limit > 100 || len(after) > 256 || len(query) > 1024 {
		return nil, "", invalid("Use limit 1..100, a case ID cursor and at most 1024 search bytes")
	}
	switch status {
	case "", "open", "active", "paused", "succeeded", "canceled":
	default:
		return nil, "", invalid("Unknown case status")
	}
	cases, err := workRows[BoardCase](ctx, tx, caseFields+`null::text[],
 (select count(*) from aib_work_tasks where case_id=c.id),
 (select count(*) from aib_work_tasks where case_id=c.id and state='done'),0,0,'',c.updated_at
 from aib_work_cases c where c.project_id=$1 and c.id>$2 and ($3='' or c.status=$3)
 and ($4='' or strpos(lower(c.id||' '||c.title||' '||c.objective),lower($4))>0)
 order by c.id limit $5`, project, after, status, strings.TrimSpace(query), limit+1)
	if err != nil {
		return nil, "", err
	}
	for i := range cases {
		if objective := []rune(cases[i].Objective); len(objective) > 512 {
			cases[i].Objective = string(objective[:512]) + "…"
		}
	}
	if len(cases) > limit {
		return cases[:limit], cases[limit-1].ID, nil
	}
	return cases, "", nil
}

// FocusQuery requests a bounded working set. Mine is always derived from the
// authenticated session, never from another session ID supplied by a caller.
type FocusQuery struct {
	View, TaskID, After string
	Limit               int
	session             string
}

func (s Collaboration) FocusTx(ctx context.Context, tx pgx.Tx, a Actor, id string, q FocusQuery) (BoardDetail, error) {
	switch q.View {
	case "summary":
	case "task":
		if !workText(q.TaskID, 256) {
			return BoardDetail{}, invalid("Provide the task ID")
		}
	case "mine":
		if !a.Runtime || a.SessionID == "" {
			return BoardDetail{}, forbidden()
		}
		q.session = a.SessionID
	case "ready", "tasks":
	default:
		return BoardDetail{}, invalid("Use summary, mine, ready, tasks or task")
	}
	if (q.View != "task" && q.TaskID != "") || q.Limit < 1 || q.Limit > 100 || len(q.After) > 256 || q.View == "summary" && q.After != "" {
		return BoardDetail{}, invalid("Use limit 1..100 and a cursor only for task lists")
	}
	var project string
	if e := tx.QueryRow(ctx, `select project_id from aib_work_cases where id=$1`, id).Scan(&project); e != nil {
		return BoardDetail{}, workMissing(e)
	}
	if _, e := s.Access.AuthorizeWorkTx(ctx, tx, a, project, false); e != nil {
		return BoardDetail{}, e
	}
	if _, e := tx.Exec(ctx, `select id from aib_work_cases where id=$1 for share`, id); e != nil {
		return BoardDetail{}, e
	}
	return workFocus(ctx, tx, id, q)
}

func caseHeader(ctx context.Context, tx pgx.Tx, id string, counts bool) (BoardCase, error) {
	totals := "0,0"
	if counts {
		totals = `(select count(*) from aib_work_tasks where case_id=c.id),
 (select count(*) from aib_work_tasks where case_id=c.id and state='done')`
	}
	cases, e := workRows[BoardCase](ctx, tx, caseFields+"null::text[],"+totals+`,0,0,'',c.updated_at from aib_work_cases c where c.id=$1`, id)
	if e != nil {
		return BoardCase{}, e
	}
	if len(cases) == 0 {
		return BoardCase{}, missing()
	}
	return cases[0], nil
}

func workFocus(ctx context.Context, tx pgx.Tx, id string, q FocusQuery) (BoardDetail, error) {
	d := BoardDetail{Partial: true, Sessions: []BoardSession{}, Tasks: []BoardTask{}, Reviews: []BoardReview{}, Submissions: []BoardSubmission{}}
	var e error
	d.Case, e = caseHeader(ctx, tx, id, true)
	if e != nil || q.View == "summary" {
		return d, e
	}
	if q.View == "task" {
		d.Tasks, e = workRows[BoardTask](ctx, tx, `select id,title,acceptance,coalesce(assignee_session_id,''),version,state,
    array(select prerequisite_id from aib_work_dependencies where case_id=$1 and task_id=$2 order by prerequisite_id),
    coalesce(current_submission_id,''),coalesce(origin_review_id,''),reviewers from aib_work_tasks where case_id=$1 and id=$2`, id, q.TaskID)
		if e != nil {
			return d, e
		}
		if len(d.Tasks) == 0 {
			return d, missing()
		}
		if origin := d.Tasks[0].OriginReviewID; origin != "" {
			if e = tx.QueryRow(ctx, `select task_id from aib_work_reviews where case_id=$1 and id=$2`, id, origin).Scan(&d.ParentTaskID); e != nil {
				return d, e
			}
		}
		sub := d.Tasks[0].CurrentSubmissionID
		if sub == "" {
			return d, nil
		}
		// Earlier rounds can leave findings open. Page their IDs independently
		// of the current review so an integrator can collect every repair.
		d.Findings, e = workRows[BoardTask](ctx, tx, `select f.id,f.title,'',coalesce(f.assignee_session_id,''),f.version,f.state,
 null::text[],coalesce(f.current_submission_id,''),f.origin_review_id,'[]'::jsonb
 from aib_work_reviews r join aib_work_tasks f on f.case_id=r.case_id and f.origin_review_id=r.id
 where r.case_id=$1 and r.task_id=$2 and f.id>$3 order by f.id limit $4`, id, q.TaskID, q.After, q.Limit+1)
		if e != nil {
			return d, e
		}
		if len(d.Findings) > q.Limit {
			d.Findings = d.Findings[:q.Limit]
			d.Next = d.Findings[q.Limit-1].ID
		}
		d.Submissions, e = workRows[BoardSubmission](ctx, tx, `select id,task_id,revision,artifact_ref,summary,submitted_by,resolves
 from aib_work_submissions where case_id=$1 and task_id=$2 and id=$3`, id, q.TaskID, sub)
		if e != nil {
			return d, e
		}
		// A single submission may have up to 128 lengthy review summaries.
		d.Reviews, e = workRows[BoardReview](ctx, tx, `select id,task_id,submission_id,requirement_key,original_session_id,assigned_session_id,assignment_rev,status,left(summary,2049)
 from aib_work_reviews where case_id=$1 and task_id=$2 and submission_id=$3 order by requirement_key`, id, q.TaskID, sub)
		for i, r := range d.Reviews {
			if text := []rune(r.Summary); len(text) > 2048 {
				d.SummariesShortened = true
				d.Reviews[i].Summary = string(text[:2048]) + "…"
			}
		}
		return d, e
	}
	// Keyset pagination avoids materializing the full task list or sending
	// acceptance criteria, reviewer arrays and all revisions for every row.
	query := `select t.id,t.title,'',coalesce(t.assignee_session_id,''),t.version,t.state,
 null::text[],coalesce(t.current_submission_id,''),coalesce(t.origin_review_id,''),'[]'::jsonb
 from aib_work_tasks t where t.case_id=$1 and t.id>$2`
	args := []any{id, q.After, q.Limit + 1}
	switch q.View {
	case "mine":
		query += ` and t.id in (
 select id from aib_work_tasks where case_id=$1 and assignee_session_id=$4 and id>$2 and state in ('working','changes_requested')
 union
 select r.task_id from aib_work_reviews r join aib_work_tasks a
 on a.case_id=r.case_id and a.id=r.task_id and a.current_submission_id=r.submission_id
 where r.case_id=$1 and r.assigned_session_id=$4 and r.task_id>$2 and r.status='pending')`
		args = append(args, q.session)
	case "ready":
		query += ` and t.state='open' and t.assignee_session_id is null and not exists (
   select from aib_work_dependencies x join aib_work_tasks p on p.case_id=x.case_id and p.id=x.prerequisite_id
   where x.case_id=t.case_id and x.task_id=t.id and p.state<>'done')`
	}
	d.Tasks, e = workRows[BoardTask](ctx, tx, query+" order by t.id limit $3", args...)
	if len(d.Tasks) > q.Limit {
		d.Tasks = d.Tasks[:q.Limit]
		d.Next = d.Tasks[len(d.Tasks)-1].ID
	}
	return d, e
}
