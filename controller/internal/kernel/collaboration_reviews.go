package kernel

import (
	"context"

	"github.com/jackc/pgx/v5"
)

// A finding keeps its first review as provenance, even after reassignment or re-opening.
func (w *workChange) findings(taskID string) map[string]string {
	keys := map[string]string{}
	for _, r := range w.Reviews {
		if r.TaskID == taskID {
			keys[r.ID] = r.Key
		}
	}
	findings := map[string]string{}
	for _, t := range w.Tasks {
		if key := keys[t.OriginReviewID]; key != "" {
			findings[t.ID] = key
		}
	}
	return findings
}

func (w *workChange) validateRepairs(task BoardTask, ids []string) (map[string][]BoardTask, error) {
	keys := w.findings(task.ID)
	selected := map[string]bool{}
	grouped := map[string][]BoardTask{}
	for _, id := range ids {
		if selected[id] || keys[id] == "" {
			return nil, invalid("Each resolved task must be a distinct finding of this task")
		}
		selected[id] = true
	}
	for _, fix := range w.Tasks {
		if keys[fix.ID] == "" {
			continue
		}
		if !selected[fix.ID] {
			if fix.State == "in_review" && fix.CurrentSubmissionID == "" {
				if e := w.exec(`update aib_work_tasks set state='working',version=version+1 where case_id=$1 and id=$2`, w.Case.ID, fix.ID); e != nil {
					return nil, e
				}
			}
			continue
		}
		if fix.State == "done" || fix.State == "canceled" || fix.AssigneeSessionID != task.AssigneeSessionID && fix.CurrentSubmissionID == "" {
			return nil, conflict("Resolve only pending repairs; collect another assignee's submission first")
		}
		if e := w.clearTaskNotices(fix.ID); e != nil {
			return nil, e
		}
		if e := w.exec(`update aib_work_tasks set state='in_review',version=version+1 where case_id=$1 and id=$2`, w.Case.ID, fix.ID); e != nil {
			return nil, e
		}
		grouped[keys[fix.ID]] = append(grouped[keys[fix.ID]], fix)
	}
	return grouped, nil
}

func (s Collaboration) SubmitTx(ctx context.Context, tx pgx.Tx, a Actor, id, taskID string, in WorkSubmit) (BoardDetail, error) {
	if !workText(in.ArtifactRef, 2048) || !workText(in.Summary, 32000) {
		return BoardDetail{}, invalid("An artifact reference and submission summary are required")
	}
	w, e := s.lockTask(ctx, tx, a, id, taskID, "")
	if e != nil {
		return BoardDetail{}, e
	}
	t, e := w.task(taskID)
	if e != nil {
		return BoardDetail{}, e
	}
	if !w.member(a.SessionID) || t.AssigneeSessionID != a.SessionID {
		return BoardDetail{}, forbidden()
	}
	if w.Case.Status == "paused" || t.Version != in.ExpectedVersion || t.State != "working" && t.State != "changes_requested" && t.State != "in_review" {
		return BoardDetail{}, conflict("Refresh task assignment and state before submitting")
	}
	if t.OriginReviewID != "" && t.State == "in_review" {
		return BoardDetail{}, conflict("Repair already awaits integration or review")
	}
	grouped, e := w.validateRepairs(t, in.Resolves)
	if e != nil {
		return BoardDetail{}, e
	}
	if e = w.supersede(taskID); e != nil {
		return BoardDetail{}, e
	}
	sub := BoardSubmission{ID: newID("sub_"), TaskID: taskID, Revision: 1, ArtifactRef: in.ArtifactRef, Summary: in.Summary, SubmittedBy: a.SessionID, Resolves: in.Resolves}
	if sub.Resolves == nil {
		sub.Resolves = []string{}
	}
	var previous *BoardSubmission
	for i, p := range w.Submissions {
		if p.TaskID == taskID && p.Revision >= sub.Revision {
			previous = &w.Submissions[i]
			sub.Revision = p.Revision + 1
		}
	}
	// A reference here is immutable user input. It grants neither script verification nor merge authority.
	if e = w.exec(`insert into aib_work_submissions(case_id,task_id,id,revision,artifact_ref,summary,submitted_by,resolves,requirements)
 values($1,$2,$3,$4,$5,$6,$7,$8,$9)`, id, taskID, sub.ID, sub.Revision, in.ArtifactRef, in.Summary, a.SessionID, sub.Resolves, t.Reviewers); e != nil {
		return BoardDetail{}, e
	}
	t.State = "in_review"
	t.CurrentSubmissionID = sub.ID
	notices := map[string]workNotice{}
	switch {
	case t.OriginReviewID != "":
		origin, e := w.review(t.OriginReviewID)
		if e != nil {
			return BoardDetail{}, e
		}
		parent, e := w.task(origin.TaskID)
		if e != nil {
			return BoardDetail{}, e
		}
		notices[parent.AssigneeSessionID] = workNotice{kind: "repair_submitted", task: taskID, submission: sub.ID, payload: sub}
	case len(t.Reviewers) == 0:
		t.State = "done"
	default:
		originals := map[string]string{}
		for _, r := range w.Reviews {
			if r.TaskID == taskID {
				originals[r.Key] = r.OriginalSessionID
			}
		}
		requests := map[string][]object{}
		for _, r := range t.Reviewers {
			if r.SessionID == a.SessionID {
				return BoardDetail{}, forbidden()
			}
			if originals[r.Key] == "" {
				originals[r.Key] = r.SessionID
			}
			rid := newID("review_")
			if e = w.exec(`insert into aib_work_reviews(case_id,task_id,submission_id,id,requirement_key,original_session_id,assigned_session_id,status)
 values($1,$2,$3,$4,$5,$6,$7,'pending')`, id, taskID, sub.ID, rid, r.Key, originals[r.Key], r.SessionID); e != nil {
				return BoardDetail{}, e
			}
			requests[r.SessionID] = append(requests[r.SessionID], object{"reviewId": rid, "key": r.Key, "repairs": grouped[r.Key]})
		}
		for recipient, items := range requests {
			notices[recipient] = workNotice{kind: "review_requested", task: taskID, submission: sub.ID, payload: object{"submission": sub, "previous": previous, "requests": items}}
		}
	}
	if e = w.exec(`update aib_work_tasks set state=$3,current_submission_id=$4,version=version+1 where case_id=$1 and id=$2`, id, taskID, t.State, sub.ID); e != nil {
		return BoardDetail{}, e
	}
	if t.State == "done" {
		if e = w.completed(t, notices); e != nil {
			return BoardDetail{}, e
		}
	}
	return w.finish("task.submitted", taskID, in, notices)
}

func (w *workChange) pending(reviewID string, rev int64) (BoardReview, BoardTask, error) {
	r, e := w.review(reviewID)
	if e != nil {
		return r, BoardTask{}, e
	}
	t, e := w.task(r.TaskID)
	if e != nil {
		return r, t, e
	}
	if w.Case.Status == "paused" || r.Status != "pending" || r.AssignmentRev != rev || r.SubmissionID != t.CurrentSubmissionID || t.State != "in_review" && t.State != "changes_requested" {
		return r, t, conflict("Review replaced, paused or already decided; refresh the case")
	}
	return r, t, nil
}

func (w *workChange) clearReviewNotice(r BoardReview) error {
	return w.exec(`update aib_work_notices set status='superseded'
 where case_id=$1 and task_id=$2 and submission_id=$3 and recipient_session_id=$4 and status in ('pending','sent') and kind='review_requested'
 and not exists(select from aib_work_reviews where case_id=$1 and task_id=$2 and submission_id=$3 and assigned_session_id=$4 and status='pending')`, w.Case.ID, r.TaskID, r.SubmissionID, r.AssignedSessionID)
}

func (s Collaboration) ReassignTx(ctx context.Context, tx pgx.Tx, a Actor, id, reviewID string, in WorkReassign) (BoardDetail, error) {
	if !workText(in.Reason, 4096) || in.SessionID == "" {
		return BoardDetail{}, invalid("Supply a new reviewer and a reason")
	}
	w, e := s.lockTask(ctx, tx, a, id, "", reviewID, in.SessionID)
	if e != nil {
		return BoardDetail{}, e
	}
	if !w.manager {
		return BoardDetail{}, forbidden()
	}
	r, t, e := w.pending(reviewID, in.AssignmentRev)
	if e != nil {
		return BoardDetail{}, e
	}
	if in.SessionID == r.AssignedSessionID || in.SessionID == t.AssigneeSessionID {
		return BoardDetail{}, invalid("Choose another independent reviewer")
	}
	fixes := w.findings(t.ID)
	for _, fix := range w.Tasks {
		if fixes[fix.ID] != "" && fix.AssigneeSessionID == in.SessionID {
			return BoardDetail{}, invalid("Repair authors cannot review their work")
		}
	}
	if e = w.join(in.SessionID); e != nil {
		return BoardDetail{}, e
	}
	for i, req := range t.Reviewers {
		if req.Key == r.Key {
			t.Reviewers[i].SessionID = in.SessionID
		}
	}
	if e = w.exec(`update aib_work_tasks set reviewers=$3,version=version+1 where case_id=$1 and id=$2`, id, t.ID, t.Reviewers); e != nil {
		return BoardDetail{}, e
	}
	if e = w.exec(`update aib_work_reviews set assigned_session_id=$3,assignment_rev=assignment_rev+1 where case_id=$1 and id=$2`, id, r.ID, in.SessionID); e != nil {
		return BoardDetail{}, e
	}
	if e = w.clearReviewNotice(r); e != nil {
		return BoardDetail{}, e
	}
	return w.finish("review.reassigned", reviewID, in, map[string]workNotice{in.SessionID: {kind: "review_requested", task: t.ID, submission: r.SubmissionID, payload: object{"reviewId": r.ID, "key": r.Key, "reason": in.Reason}}})
}

func (w *workChange) applyFindings(r BoardReview, t BoardTask, findings []WorkFinding) error {
	keys := w.findings(t.ID)
	rejected := map[string]bool{}
	for _, f := range findings {
		if !workText(f.Title, 256) || len([]rune(f.Acceptance)) > 32000 {
			return invalid("Each finding needs a concise title")
		}
		if f.TaskID == "" {
			if e := w.exec(`insert into aib_work_tasks(case_id,id,title,acceptance,assignee_session_id,state,origin_review_id)
 values($1,$2,$3,$4,$5,'working',$6)`, w.Case.ID, newID("task_"), f.Title, f.Acceptance, t.AssigneeSessionID, r.ID); e != nil {
				return e
			}
			continue
		}
		if keys[f.TaskID] != r.Key || rejected[f.TaskID] {
			return invalid("Use a distinct finding from this review requirement")
		}
		rejected[f.TaskID] = true
		if e := w.clearTaskNotices(f.TaskID); e != nil {
			return e
		}
		if e := w.exec(`update aib_work_tasks set state='working',version=version+1,title=$3,
 acceptance=coalesce(nullif($4,''),acceptance),assignee_session_id=$5,current_submission_id=null
 where case_id=$1 and id=$2`, w.Case.ID, f.TaskID, f.Title, f.Acceptance, t.AssigneeSessionID); e != nil {
			return e
		}
	}
	// Only explicitly submitted repairs are eligible for closure by this requirement.
	for _, sub := range w.Submissions {
		if sub.ID != r.SubmissionID {
			continue
		}
		for _, id := range sub.Resolves {
			if keys[id] != r.Key || rejected[id] {
				continue
			}
			if e := w.exec(`update aib_work_tasks set state='done',version=version+1 where case_id=$1 and id=$2 and state='in_review'`, w.Case.ID, id); e != nil {
				return e
			}
			if e := w.clearTaskNotices(id); e != nil {
				return e
			}
		}
	}
	return nil
}

func (w *workChange) reviewState(t BoardTask) (string, error) {
	var allApproved, rejected, openRepairs bool
	// Compare the actual keys with the immutable requirement snapshot, so a missing review
	// cannot turn a partial approval into a completed task.
	e := w.tx.QueryRow(w.ctx, `select not exists(
 select from jsonb_array_elements(s.requirements) req
 where not exists(select from aib_work_reviews r where r.case_id=s.case_id and r.task_id=s.task_id
 and r.submission_id=s.id and r.requirement_key=req->>'key' and r.status='approved')),
 exists(select from aib_work_reviews where case_id=$1 and task_id=$2 and submission_id=$3 and status='changes_requested'),
 exists(select from aib_work_tasks f join aib_work_reviews r on r.case_id=f.case_id and r.id=f.origin_review_id
 where f.case_id=$1 and r.task_id=$2 and f.state<>'done' and (f.state<>'in_review' or not f.id=any(s.resolves)))
 from aib_work_submissions s where s.case_id=$1 and s.task_id=$2 and s.id=$3`, w.Case.ID, t.ID, t.CurrentSubmissionID).Scan(&allApproved, &rejected, &openRepairs)
	if e != nil {
		return "", e
	}
	if rejected || openRepairs {
		return "changes_requested", nil
	}
	if allApproved {
		return "done", nil
	}
	return "in_review", nil
}

func (s Collaboration) DecideTx(ctx context.Context, tx pgx.Tx, a Actor, id, reviewID string, in WorkDecide) (BoardDetail, error) {
	if !workText(in.Summary, 32000) || len(in.Findings) > 128 {
		return BoardDetail{}, invalid("A summary and at most 128 findings are required")
	}
	decision := "approved"
	switch in.Decision {
	case "approve":
		if len(in.Findings) > 0 {
			return BoardDetail{}, invalid("Approval cannot include blocking findings")
		}
	case "changes_requested":
		decision = "changes_requested"
		if len(in.Findings) == 0 {
			reason := []rune(in.Summary)
			in.Findings = []WorkFinding{{Title: string(reason[:min(200, len(reason))]), Acceptance: in.Summary}}
		}
	default:
		return BoardDetail{}, invalid("Choose approve or changes_requested")
	}
	w, e := s.lockTask(ctx, tx, a, id, "", reviewID)
	if e != nil {
		return BoardDetail{}, e
	}
	r, t, e := w.pending(reviewID, in.AssignmentRev)
	if e != nil {
		return BoardDetail{}, e
	}
	if in.SubmissionID != r.SubmissionID {
		return BoardDetail{}, conflict("Submission changed; refresh the review")
	}
	if !w.member(a.SessionID) || a.SessionID != r.AssignedSessionID || a.SessionID == t.AssigneeSessionID {
		return BoardDetail{}, forbidden()
	}
	if e = w.exec(`update aib_work_reviews set status=$3,summary=$4,decided_at=clock_timestamp() where case_id=$1 and id=$2`, id, r.ID, decision, in.Summary); e != nil {
		return BoardDetail{}, e
	}
	if e = w.clearReviewNotice(r); e != nil {
		return BoardDetail{}, e
	}
	if e = w.applyFindings(r, t, in.Findings); e != nil {
		return BoardDetail{}, e
	}
	state, e := w.reviewState(t)
	if e != nil {
		return BoardDetail{}, e
	}
	if e = w.exec(`update aib_work_tasks set state=$3,version=version+1 where case_id=$1 and id=$2`, id, t.ID, state); e != nil {
		return BoardDetail{}, e
	}
	notices := map[string]workNotice{}
	if state == "done" {
		if e = w.completed(t, notices); e != nil {
			return BoardDetail{}, e
		}
	} else if decision == "changes_requested" || state == "changes_requested" && t.State != "changes_requested" {
		notices[t.AssigneeSessionID] = workNotice{kind: "changes_requested", task: t.ID, submission: r.SubmissionID, payload: in}
	}
	return w.finish("review."+decision, r.ID, in, notices)
}
