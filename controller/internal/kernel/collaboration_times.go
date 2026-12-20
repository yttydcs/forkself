package kernel

import (
	"context"
	"time"

	"github.com/jackc/pgx/v5"
)

// Detail already has every task, submission and review under the same Case
// lock. Fetch their timestamps together without expanding the compact views
// or changing the records used to send task and review notices.
func boardTimes(ctx context.Context, tx pgx.Tx, d *BoardDetail) error {
	rows, err := tx.Query(ctx, `
 select 'task',id,created_at from aib_work_tasks where case_id=$1
 union all select 'submission',id,created_at from aib_work_submissions where case_id=$1
 union all select 'review',id,decided_at from aib_work_reviews where case_id=$1 and decided_at is not null
 union all select kind,subject_id,max(recorded_at) from aib_work_events
 where case_id=$1 and kind in ('task.assign','task.claim','task.cancel','case.cancel','review.reassigned')
 group by kind,subject_id`, d.Case.ID)
	if err != nil {
		return err
	}
	defer rows.Close()
	tasks := make(map[string]*BoardTask, len(d.Tasks))
	submissions := make(map[string]*BoardSubmission, len(d.Submissions))
	reviews := make(map[string]*BoardReview, len(d.Reviews))
	for i := range d.Tasks {
		tasks[d.Tasks[i].ID] = &d.Tasks[i]
	}
	for i := range d.Submissions {
		submissions[d.Submissions[i].ID] = &d.Submissions[i]
	}
	for i := range d.Reviews {
		reviews[d.Reviews[i].ID] = &d.Reviews[i]
	}
	canceled := map[string]time.Time{}
	for rows.Next() {
		var kind, id string
		var at time.Time
		if err := rows.Scan(&kind, &id, &at); err != nil {
			return err
		}
		switch kind {
		case "task":
			tasks[id].CreatedAt = at
		case "submission":
			submissions[id].CreatedAt = at
			latestTime(&tasks[submissions[id].TaskID].UpdatedAt, at)
		case "review", "review.reassigned":
			if r := reviews[id]; r != nil {
				latestTime(&r.UpdatedAt, at)
				latestTime(&tasks[r.TaskID].UpdatedAt, at)
			}
		case "task.assign", "task.claim":
			if t := tasks[id]; t != nil {
				latestTime(&t.UpdatedAt, at)
			}
		case "task.cancel", "case.cancel":
			canceled[id] = at
		}
	}
	if err := rows.Err(); err != nil {
		return err
	}
	// A repair is resolved by a later submission of its parent task and
	// the decision for its original review requirement, not by its author.
	type decision struct{ submission, key string }
	decisions := make(map[decision]time.Time, len(reviews))
	for _, r := range reviews {
		if r.Status == "approved" || r.Status == "changes_requested" {
			decisions[decision{r.SubmissionID, r.Key}] = r.UpdatedAt
		}
	}
	for _, s := range submissions {
		for _, id := range s.Resolves {
			t := tasks[id]
			if t == nil {
				continue
			}
			if origin := reviews[t.OriginReviewID]; origin != nil && origin.TaskID == s.TaskID {
				latestTime(&t.UpdatedAt, s.CreatedAt)
				latestTime(&t.UpdatedAt, decisions[decision{s.ID, origin.Key}])
			}
		}
	}
	for _, t := range tasks {
		if t.State != "canceled" {
			continue
		}
		id := t.ID
		if r := reviews[t.OriginReviewID]; r != nil {
			id = r.TaskID
		}
		if at, ok := canceled[id]; ok {
			t.UpdatedAt = at
		} else {
			t.UpdatedAt = canceled[d.Case.ID]
		}
	}
	return nil
}

func latestTime(dst *time.Time, at time.Time) {
	if at.After(*dst) {
		*dst = at
	}
}
