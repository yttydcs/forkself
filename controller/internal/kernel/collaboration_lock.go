package kernel

import (
	"context"

	"github.com/jackc/pgx/v5"
)

// Under the Case lock, load the current assignment, its prerequisites and
// findings. Review decisions still see every finding's original requirement,
// without copying unrelated tasks or earlier submission bodies into memory.
func (s Collaboration) lockTask(ctx context.Context, tx pgx.Tx, a Actor, id, taskID, reviewID string, targets ...string) (*workChange, error) {
	w, err := s.lock(ctx, tx, a, id, targets...)
	if err != nil {
		return nil, err
	}
	if reviewID != "" {
		if err = tx.QueryRow(ctx, `select task_id from aib_work_reviews where case_id=$1 and id=$2`, id, reviewID).Scan(&taskID); err != nil {
			return nil, workMissing(err)
		}
	}
	if a.SessionID != "" {
		var member bool
		if err = tx.QueryRow(ctx, `select exists(select from aib_work_sessions where case_id=$1 and session_id=$2)`, id, a.SessionID).Scan(&member); err != nil {
			return nil, err
		}
		if member {
			w.Sessions = []BoardSession{{a.SessionID}}
		}
	}
	w.Tasks, err = workRows[BoardTask](ctx, tx, `with relevant as (
 select $2::text as id
 union select prerequisite_id from aib_work_dependencies where case_id=$1 and task_id=$2
 union select r.task_id from aib_work_tasks t join aib_work_reviews r on r.case_id=t.case_id and r.id=t.origin_review_id where t.case_id=$1 and t.id=$2
 union select f.id from aib_work_reviews r join aib_work_tasks f on f.case_id=r.case_id and f.origin_review_id=r.id where r.case_id=$1 and r.task_id=$2)
 select t.id,t.title,t.acceptance,coalesce(t.assignee_session_id,''),t.version,t.state,
 array(select prerequisite_id from aib_work_dependencies where case_id=t.case_id and task_id=t.id order by prerequisite_id),
 coalesce(t.current_submission_id,''),coalesce(t.origin_review_id,''),t.reviewers
 from relevant join aib_work_tasks t using(id) where t.case_id=$1 order by t.created_at,t.id`, id, taskID)
	if err != nil {
		return nil, err
	}
	task, err := w.task(taskID)
	if err != nil {
		return nil, err
	}
	if task.OriginReviewID == "" && task.CurrentSubmissionID == "" {
		return w, nil
	}
	w.Reviews, err = workRows[BoardReview](ctx, tx, `select id,task_id,submission_id,requirement_key,original_session_id,assigned_session_id,assignment_rev,status,''
 from aib_work_reviews where case_id=$1 and (task_id=$2 or id=$3)`, id, taskID, task.OriginReviewID)
	if err != nil {
		return nil, err
	}
	w.Submissions, err = workRows[BoardSubmission](ctx, tx, `select id,task_id,revision,artifact_ref,summary,submitted_by,resolves
 from aib_work_submissions where case_id=$1 and task_id=$2 order by revision desc limit 1`, id, taskID)
	return w, err
}
