package kernel

import (
	"context"
	"time"

	"github.com/jackc/pgx/v5"
)

type BoardActivity struct {
	ID        string    `json:"id"`
	CaseID    string    `json:"caseId"`
	CaseTitle string    `json:"caseTitle"`
	Kind      string    `json:"kind"`
	Title     string    `json:"title"`
	At        time.Time `json:"at"`
	TaskID    string    `json:"taskId,omitempty"`
	SessionID string    `json:"sessionId,omitempty"`
}

func webBoardReader(a Actor) bool {
	return !a.Runtime && a.Via == "web" && a.UserID != "" && a.SessionID == ""
}

// ProjectBoardTx adds a recent activity preview to the signed-in user's
// full board. Runtime and token callers still get only their board data.
func (s Collaboration) ProjectBoardTx(ctx context.Context, tx pgx.Tx, a Actor, project string) ([]BoardCase, []BoardActivity, error) {
	cases, err := s.BoardTx(ctx, tx, a, project)
	if err != nil || !webBoardReader(a) {
		return cases, nil, err
	}
	if len(cases) == 0 {
		return cases, []BoardActivity{}, nil
	}
	// BoardTx orders the Cases by last update. At READ COMMITTED a new
	// Case or a later revision can arrive between the board and preview.
	n := min(len(cases), 100)
	ids, versions := make([]string, n), make([]int64, n)
	for i, c := range cases[:n] {
		ids[i], versions[i] = c.ID, c.Version
	}
	recent, err := workRows[BoardActivity](ctx, tx, recentBoardActivity, project, ids, versions)
	return cases, recent, err
}

// Limit the preview at both indexed lookups (project/Case and
// Case/sequence) before joining task data. Never select event payloads,
// artifact references, review summaries or private messages.
const recentBoardActivity = `
with recent_cases as (
 select c.id,c.title from unnest($2::text[],$3::bigint[]) b(id,version)
 join aib_work_cases c on c.project_id=$1 and c.id=b.id and c.version=b.version
), events as materialized (
 select c.id,c.title,e.seq,e.kind,e.subject_id,e.actor_session_id,e.recorded_at
 from recent_cases c cross join lateral (
   select seq,kind,subject_id,actor_session_id,recorded_at from aib_work_events
   where case_id=c.id order by seq desc limit 64
 ) e where e.kind in ('case.created','case.pause','case.resume','case.cancel','case.finalize',
   'task.submitted','review.approved','review.changes_requested')
 order by e.recorded_at desc,c.id,e.seq desc limit 64
), decisions as materialized (
 select e.*,r.task_id,r.submission_id,r.requirement_key,t.title as task_title,t.current_submission_id,t.state
 from events e join aib_work_reviews r on r.case_id=e.id and r.id=e.subject_id
 join aib_work_tasks t on t.case_id=e.id and t.id=r.task_id
 where e.kind in ('review.approved','review.changes_requested')
), completions as (
 select distinct on (id,task_id) * from decisions
 where kind='review.approved' and state='done' and current_submission_id=submission_id
 order by id,task_id,seq desc
), repairs as (
 select distinct on (d.id,f.id) d.id,d.title,d.seq,d.actor_session_id,d.recorded_at,f.id as task_id,f.title as task_title
 from decisions d join aib_work_submissions s on s.case_id=d.id and s.task_id=d.task_id and s.id=d.submission_id
 cross join lateral unnest(s.resolves) fix(id)
 join aib_work_tasks f on f.case_id=d.id and f.id=fix.id and f.state='done'
 join aib_work_reviews origin on origin.case_id=d.id and origin.id=f.origin_review_id
 and origin.task_id=d.task_id and origin.requirement_key=d.requirement_key
 order by d.id,f.id,d.seq desc
), activities(case_id,case_title,seq,kind,title,at,task_id,session_id) as (
 select id,title,seq,kind,title,recorded_at,'',actor_session_id from events where kind like 'case.%'
 union all
 select e.id,e.title,e.seq,case when t.origin_review_id is null and t.state='done' and t.reviewers='[]'::jsonb
   then 'task.completed' else 'task.submitted' end,t.title,e.recorded_at,t.id,e.actor_session_id
 from events e join aib_work_tasks t on t.case_id=e.id and t.id=e.subject_id where e.kind='task.submitted'
 union all
 select id,title,seq,kind,task_title,recorded_at,task_id,actor_session_id from decisions where kind='review.changes_requested'
 union all
 select id,title,seq,'task.accepted',task_title,recorded_at,task_id,actor_session_id from completions
 union all
 select id,title,seq,'task.fixed',task_title,recorded_at,task_id,actor_session_id from repairs
)
select case_id||':'||seq||':'||task_id,case_id,case_title,kind,title,at,task_id,session_id
from activities order by at desc,case_id,seq desc,kind,task_id limit 20`
