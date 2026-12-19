package app

import (
	"context"
	"encoding/json"
	"time"
)

// One snapshot keeps membership, progress and the bounded activity feed consistent.
// A failed review creates repair tasks. Only the original work counts towards progress.
func (p *casePorts) workOverview(ctx context.Context, user string, since, now time.Time) (json.RawMessage, error) {
	var result json.RawMessage
	err := p.app.state.QueryRow(ctx, `
WITH visible AS (
    SELECT c.project_id, c.id, c.title, c.status, c.updated_at
    FROM aib_cp_project_members m JOIN aib_work_cases c ON c.project_id=m.project_id
    WHERE m.user_id=$1 AND c.status<>'canceled'
), tasks AS (
    SELECT c.project_id, t.case_id, t.id, t.title, t.state, t.current_submission_id
    FROM visible c JOIN aib_work_tasks t ON t.case_id=c.id
    WHERE t.origin_review_id IS NULL AND t.state<>'canceled'
), active AS (
    SELECT DISTINCT ON (c.project_id) c.project_id, c.id, c.title, c.updated_at,
           count(*) OVER project AS case_count,
           sum(count(t.id)) OVER project AS task_count,
           sum(count(t.id) FILTER (WHERE t.state='done')) OVER project AS done_count
    FROM visible c LEFT JOIN tasks t ON t.case_id=c.id
    WHERE c.status IN ('active','open')
    GROUP BY c.project_id, c.id, c.title, c.status, c.updated_at
    WINDOW project AS (PARTITION BY c.project_id)
    ORDER BY c.project_id, (c.status='active') DESC, c.updated_at DESC, c.id
), finished AS (
    SELECT t.project_id, t.case_id, t.id, t.title,
           CASE WHEN s.requirements='[]'::jsonb THEN s.created_at ELSE max(r.decided_at) END AS completed_at
    FROM tasks t
    JOIN aib_work_submissions s ON (s.case_id,s.task_id,s.id)=(t.case_id,t.id,t.current_submission_id)
    LEFT JOIN aib_work_reviews r ON (r.case_id,r.task_id,r.submission_id)=(s.case_id,s.task_id,s.id)
                                AND r.status='approved'
    WHERE t.state='done'
    GROUP BY t.project_id, t.case_id, t.id, t.title, s.case_id, s.task_id, s.id
), latest AS (
    SELECT DISTINCT ON (f.project_id) f.project_id, f.case_id, f.title, f.completed_at
    FROM finished f JOIN active a ON a.project_id=f.project_id
    WHERE f.completed_at<=$3
    ORDER BY f.project_id, f.completed_at DESC, f.case_id, f.id
), recent AS (
    SELECT f.*, count(*) OVER () AS total
    FROM finished f WHERE f.completed_at BETWEEN $2 AND $3
    ORDER BY f.completed_at DESC, f.case_id, f.id
    LIMIT 200
)
SELECT json_build_object(
    'projects', coalesce((SELECT json_agg(json_strip_nulls(json_build_object(
        'projectId', a.project_id, 'caseId', a.id, 'title', a.title, 'doneCount', a.done_count,
        'taskCount', a.task_count, 'caseCount', a.case_count,
        'latest', CASE WHEN l.case_id IS NOT NULL THEN json_build_object(
            'caseId', l.case_id, 'title', l.title, 'completedAt', l.completed_at) END
    )) ORDER BY a.updated_at DESC, a.project_id)
    FROM active a LEFT JOIN latest l ON l.project_id=a.project_id), '[]'::json),
    'completed', coalesce(json_agg(json_build_object(
        'projectId', project_id, 'caseId', case_id, 'title', title, 'completedAt', completed_at
    ) ORDER BY completed_at DESC, case_id, id), '[]'::json),
    'total', coalesce(max(total),0)
) FROM recent`, user, since, now).Scan(&result)
	return result, err
}
