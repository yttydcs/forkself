package app

import (
	"fmt"
	"testing"
)

// Simulate lost responses on both sides of a hand-off. A reviewer retries
// a rejection, then an approval of the superseded revision arrives late.
func TestWorkReviewReplayAndLateApproval(t *testing.T) {
	a, _, node, _, _, _, open := setupWorkProject(t)
	dev, devKey := open("Builder")
	code, codeKey := open("Original code reviewer")
	qa, qaKey := open("Original tester")
	const root = "/api/v1/runtime/work-cases"
	post := func(n int, url, body, key string, status int) map[string]any {
		t.Helper()
		_, v := node.request("POST", url, body, key, fmt.Sprintf("b1ad39ed-0000-490e-8a93-%012d", n), status)
		return v
	}
	created := post(1, root, `{"title":"Restore","objective":"Reload a saved inventory"}`, devKey, 201)
	cid := created["case"].(map[string]any)["id"].(string)
	path := root + "/" + cid
	detail := post(2, path+"/tasks", fmt.Sprintf(`{"title":"Restore inventory","assigneeSessionId":%q,"reviewers":[{"key":"code","sessionId":%q},{"key":"qa","sessionId":%q}]}`, dev, code, qa), devKey, 200)
	task := detail["tasks"].([]any)[0].(map[string]any)
	tid := task["id"].(string)
	submissions := path + "/tasks/" + tid + "/submissions"
	submit := fmt.Sprintf(`{"summary":"Version one","artifactRef":"sha256:first","expectedVersion":%.0f}`, task["version"])
	post(3, submissions, submit, devKey, 200)
	detail = post(3, submissions, submit, devKey, 200)
	getReview := func(detail map[string]any, key, session string) map[string]any {
		t.Helper()
		for _, raw := range detail["reviews"].([]any) {
			v := raw.(map[string]any)
			if v["key"] == key && v["status"] == "pending" {
				if v["assignedSessionId"] != session || v["originalSessionId"] != session {
					t.Fatal("changed reviewer", key)
				}
				return v
			}
		}
		t.Fatal("missing pending review", key)
		return nil
	}
	firstQA := getReview(detail, "qa", qa)
	firstCode := getReview(detail, "code", code)
	decide := func(n int, r map[string]any, key, action string, status int) map[string]any {
		t.Helper()
		return post(n, path+"/reviews/"+r["id"].(string)+"/decisions",
			fmt.Sprintf(`{"decision":%q,"submissionId":%q,"assignmentRev":%.0f,"summary":"Check item count after reload"}`, action, r["submissionId"], r["assignmentRev"]), key, status)
	}
	decide(4, firstQA, qaKey, "changes_requested", 200)
	decide(4, firstQA, qaKey, "changes_requested", 200)
	var version int64
	var fix string
	require(t, a.state.QueryRow(t.Context(), "select version from aib_work_tasks where case_id=$1 and id=$2 and state='changes_requested'", cid, tid).Scan(&version))
	require(t, a.state.QueryRow(t.Context(), "select id from aib_work_tasks where case_id=$1 and origin_review_id=$2", cid, firstQA["id"]).Scan(&fix))
	repair := fmt.Sprintf(`{"summary":"Restore missing slots","artifactRef":"sha256:second","expectedVersion":%d,"resolves":[%q]}`, version, fix)
	post(5, submissions, repair, devKey, 200)
	detail = post(5, submissions, repair, devKey, 200)
	decide(6, firstCode, codeKey, "approve", 409)
	decide(4, firstQA, qaKey, "changes_requested", 200)
	code2 := getReview(detail, "code", code)
	qa2 := getReview(detail, "qa", qa)
	if qa2["submissionId"] == firstQA["submissionId"] || qa2["submissionId"] != code2["submissionId"] {
		t.Fatal("reviewers received different or stale artifacts")
	}
	decide(7, code2, codeKey, "approve", 200)
	decide(7, code2, codeKey, "approve", 200)
	var completed bool
	require(t, a.state.QueryRow(t.Context(), "select state='done' from aib_work_tasks where case_id=$1 and id=$2", cid, tid).Scan(&completed))
	if completed {
		t.Fatal("one approval completed a task that requires two reviewers")
	}
	decide(8, qa2, qaKey, "approve", 200)
	decide(8, qa2, qaKey, "approve", 200)
	var tasks, done, versions, reviews, notices int
	require(t, a.state.QueryRow(t.Context(), `select count(*),count(*) filter(where state='done'),
  (select count(*) from aib_work_submissions where case_id=$1),
  (select count(*) from aib_work_reviews where case_id=$1),
  (select count(*) from aib_work_notices where case_id=$1 and kind='review_requested')
  from aib_work_tasks where case_id=$1`, cid).Scan(&tasks, &done, &versions, &reviews, &notices))
	if tasks != 2 || done != 2 || versions != 2 || reviews != 4 || notices != 4 {
		t.Fatalf("tasks=%d done=%d versions=%d reviews=%d notices=%d", tasks, done, versions, reviews, notices)
	}
}
