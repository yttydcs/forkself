package kernel

import (
	"context"
	"time"

	"github.com/jackc/pgx/v5"
)

type TaskUsagePage struct {
	Tasks           []TaskUsageRow `json:"tasks"`
	TaskCount       int            `json:"taskCount"`
	CompletedCount  int            `json:"completedCount"`
	SubmissionCount int            `json:"submissionCount"`
	ReworkCount     int            `json:"reworkCount"`
}

type TaskUsageRow struct {
	TaskID            string     `json:"taskId"`
	CaseID            string     `json:"caseId"`
	Title             string     `json:"title"`
	State             string     `json:"state"`
	AssigneeSessionID string     `json:"assigneeSessionId,omitempty"`
	DurationMs        *int64     `json:"durationMs"`
	WaitMs            *int64     `json:"waitMs"`
	SubmissionCount   int        `json:"submissionCount"`
	ReworkCount       int        `json:"reworkCount"`
	CompletedAt       *time.Time `json:"completedAt,omitempty"`
}

// ReadTaskUsage reads main tasks for an already authorized project. Duration
// measures elapsed lifecycle time in [since, until), including review waits.
// This is wall-clock time, including idle periods. The assignee and state
// reflect the current board, even for historical time ranges.
func ReadTaskUsage(ctx context.Context, tx pgx.Tx, projectID, caseID string, since, until time.Time, limit, offset int) (TaskUsagePage, error) {
	var out TaskUsagePage
	if projectID == "" || !since.Before(until) || limit < 0 || offset < 0 {
		return out, invalid("Supply a project, an increasing time range and nonnegative pagination")
	}
	err := tx.QueryRow(ctx, taskUsageQuery, projectID, caseID, since, until, limit, offset).Scan(
		&out.TaskCount, &out.CompletedCount, &out.SubmissionCount, &out.ReworkCount, &out.Tasks)
	if err != nil {
		return TaskUsagePage{}, err
	}
	for i := range out.Tasks {
		if at := out.Tasks[i].CompletedAt; at != nil {
			*at = at.UTC()
		}
	}
	return out, nil
}

// ReadCompletionCounts groups the same final main-task completions by Case
// or UTC day. The caller must authorize access to the project first.
func ReadCompletionCounts(ctx context.Context, tx pgx.Tx, projectID, caseID string, since, until time.Time, group string) (map[string]int, error) {
	if projectID == "" || !since.Before(until) || group != "cases" && group != "days" {
		return nil, invalid("Supply a project, an increasing time range and group by cases or days")
	}
	rows, err := tx.Query(ctx, completionCountsQuery, projectID, caseID, since, until, group)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	counts := make(map[string]int)
	for rows.Next() {
		var key string
		var n int
		if err := rows.Scan(&key, &n); err != nil {
			return nil, err
		}
		counts[key] = n
	}
	return counts, rows.Err()
}

// Collapse parallel reviews to one row per submission before counting. Each
// rejected revision starts one rework cycle at the first request for changes.
// A repair is already represented by the corresponding parent revision.
const taskUsageRevisions = `
with cases as (
 select id from aib_work_cases where project_id=$1 and ($2='' or id=$2)
), tasks as (
 select t.case_id,t.id,t.title,t.state,t.assignee_session_id,t.created_at,t.current_submission_id
 from cases c join aib_work_tasks t on t.case_id=c.id
 where t.origin_review_id is null and t.created_at<least($4::timestamptz,statement_timestamp())
), revisions as (
 select s.case_id,s.task_id,s.id,s.revision,s.created_at,s.requirements<>'[]'::jsonb as reviewed,
   case when s.requirements='[]'::jsonb then s.created_at
        when count(r.decided_at) filter(where r.status='approved')=jsonb_array_length(s.requirements)
        then max(r.decided_at) end as accepted_at,
   min(r.decided_at) filter(where r.status='changes_requested') as rejected_at,
   bool_or(r.status='superseded') as superseded,
   count(r.id)=jsonb_array_length(s.requirements)
     and bool_and(r.status in ('pending','superseded') or r.decided_at is not null) as known
 from tasks t join aib_work_submissions s on (s.case_id,s.task_id)=(t.case_id,t.id)
 left join aib_work_reviews r on (r.case_id,r.task_id,r.submission_id)=(s.case_id,s.task_id,s.id)
 group by s.case_id,s.task_id,s.id
)`

const completionCountsQuery = taskUsageRevisions + `
select case when $5='cases' then t.case_id else to_char(r.accepted_at at time zone 'UTC','YYYY-MM-DD') end,count(*)
from tasks t join revisions r on (r.case_id,r.task_id,r.id)=(t.case_id,t.id,t.current_submission_id)
where t.state='done' and r.accepted_at>=$3 and r.accepted_at<$4
group by 1`

// Limit before computing review waits. Replacing a submission, transferring
// the task or canceling it stops pending reviews without recording decided_at.
// Preserve null if a closed interval cannot be reconstructed.
const taskUsageQuery = taskUsageRevisions + `, events as (
 select e.case_id,e.subject_id,e.kind,e.recorded_at from cases c join aib_work_events e on e.case_id=c.id
 where e.kind in ('task.assign','task.cancel','case.cancel')
), canceled as (
 select case_id,subject_id,min(recorded_at) as at from events where kind in ('task.cancel','case.cancel')
 group by case_id,subject_id
), totals as (
 select case_id,task_id,count(*) filter(where created_at>=$3 and created_at<$4) as submissions,
   count(*) filter(where rejected_at>=$3 and rejected_at<$4) as reworks
 from revisions group by case_id,task_id
), lifetimes as (
 select t.*,coalesce(n.submissions,0) as submissions,coalesce(n.reworks,0) as reworks,
   case t.state when 'done' then r.accepted_at when 'canceled' then least(tc.at,cc.at)
        else statement_timestamp() end as ended_at
 from tasks t left join totals n on (n.case_id,n.task_id)=(t.case_id,t.id)
 left join revisions r on (r.case_id,r.task_id,r.id)=(t.case_id,t.id,t.current_submission_id)
 left join canceled tc on tc.case_id=t.case_id and tc.subject_id=t.id
 left join canceled cc on cc.case_id=t.case_id and cc.subject_id=t.case_id
), period as (
 select *,case when state='done' and ended_at<$4 then ended_at end as completed_at,
   case when ended_at>=created_at
        then floor(extract(epoch from least(ended_at,$4)-greatest(created_at,$3))*1000)::bigint end as duration_ms
 from lifetimes where ended_at>=$3 or (ended_at is null and (created_at>=$3 or submissions>0 or reworks>0))
), page as (
 select * from period order by duration_ms desc nulls last,case_id,id limit $5 offset $6
), timeline as (
 select *,lead(at) over(partition by case_id,task_id order by at,revision) as replaced_at
 from (
   select r.case_id,r.task_id,r.id,r.created_at as at,r.revision
   from revisions r join page p on (p.case_id,p.id)=(r.case_id,r.task_id)
   union all
   select e.case_id,e.subject_id,null,e.recorded_at,0
   from events e join page p on (p.case_id,p.id)=(e.case_id,e.subject_id) where e.kind='task.assign'
 ) changes
), waits as (
 select r.case_id,r.task_id,
   case when bool_and(r.known and (not r.superseded or r.rejected_at is not null or x.replaced_at is not null or p.state='canceled'))
        then floor(extract(epoch from sum(greatest(interval '0',
          least(r.rejected_at,r.accepted_at,x.replaced_at,p.ended_at,$4)-greatest(r.created_at,$3))))*1000)::bigint end as wait_ms
 from timeline x join revisions r using(case_id,task_id,id)
 join page p on (p.case_id,p.id)=(r.case_id,r.task_id)
 where r.reviewed and r.created_at<$4 group by r.case_id,r.task_id
), details as (
 select p.id as "taskId",p.case_id as "caseId",p.title,p.state,p.assignee_session_id as "assigneeSessionId",
   p.duration_ms as "durationMs",case when p.duration_ms is null then null when w.task_id is null then 0 else w.wait_ms end as "waitMs",
   p.submissions as "submissionCount",p.reworks as "reworkCount",p.completed_at as "completedAt"
 from page p left join waits w on (w.case_id,w.task_id)=(p.case_id,p.id)
)
select count(*),count(completed_at),coalesce(sum(submissions),0),coalesce(sum(reworks),0),
 coalesce((select json_agg(d order by d."durationMs" desc nulls last,d."caseId",d."taskId") from details d),'[]'::json)
from period`
