package app

import (
	"testing"
	"time"

	"github.com/yttydcs/forkself/controller/internal/testkit"
)

func TestWorkOverviewPostgres(t *testing.T) {
	cfg := appTestConfig(t, testkit.Postgres(t))
	cfg.Now = func() time.Time { return time.Date(2026, 12, 19, 12, 0, 0, 0, time.UTC) }
	app, owner := serveApp(t, cfg)
	const path = "/api/v1/work-overview?since=2026-12-19T00:00:00%2B08:00"
	owner.request("GET", path, "", "", "", 401)
	owner.signIn("bootstrap", "overview@example.test", "")
	owner.request("GET", path, "", "runtime-credential", "", 401)
	_, empty := owner.request("GET", path, "", "", "", 200)
	if len(empty["projects"].([]any)) != 0 || len(empty["completed"].([]any)) != 0 || empty["total"] != 0.0 {
		t.Fatal(empty)
	}
	project := owner.account("/api/v1/projects", `{"name":"Shared"}`, 201)["id"].(string)
	private := owner.account("/api/v1/projects", `{"name":"Private"}`, 201)["id"].(string)
	invite := owner.account("/api/v1/projects/"+project+"/invitations", `{"role":"viewer","permanent":true}`, 201)
	viewer := &client{testing: t, url: owner.url}
	viewer.signIn("register", "overview-viewer@example.test", invite["inviteToken"].(string))

	exec := func(sql string, args ...any) {
		t.Helper()
		_, err := app.state.Exec(t.Context(), sql, args...)
		require(t, err)
	}
	exec(`INSERT INTO aib_work_cases (id,project_id,title,status,updated_at,objective,priority,max_sessions,created_by)
 SELECT id,project,id,status,ts::timestamptz,'deliver','P1',5,'creator' FROM (VALUES
 ('current',$1::text,'active','2026-12-19 10:00Z'), ('earlier',$1,'active','2026-12-19 09:00Z'),
 ('waiting',$1,'open','2026-12-19 11:00Z'), ('closed',$1,'succeeded','2026-12-19 11:15Z'),
 ('canceled',$1,'canceled','2026-12-19 11:30Z'), ('secret',$2::text,'active','2026-12-19 11:45Z')
 ) AS cases(id,project,status,ts)`, project, private)
	_, noTasks := viewer.request("GET", path, "", "", "", 200)
	starting := noTasks["projects"].([]any)[0].(map[string]any)
	if _, present := starting["latest"]; present || starting["caseCount"] != 3.0 ||
		starting["doneCount"] != 0.0 || starting["taskCount"] != 0.0 {
		t.Fatal(starting)
	}
	exec(`INSERT INTO aib_work_sessions(case_id,session_id) SELECT id,'developer' FROM aib_work_cases;
 INSERT INTO aib_work_sessions(case_id,session_id) VALUES ('current','qa');
 INSERT INTO aib_work_tasks(case_id,id,title,acceptance,state)
 SELECT c,t,t,'',s FROM (VALUES
 ('current','reviewed','done'), ('current','removed','canceled'), ('current','pending','in_review'),
 ('earlier','yesterday','done'), ('waiting','next','open'), ('closed','at-start','done'),
 ('closed','future','done'), ('canceled','abandoned','done'), ('secret','hidden','done')
 ) AS tasks(c,t,s);
 INSERT INTO aib_work_submissions(case_id,task_id,id,revision,artifact_ref,summary,submitted_by,resolves,requirements,created_at)
 SELECT case_id,id,'latest',1,'ref','summary','developer','{}',
 CASE WHEN id='reviewed' THEN '[{"key":"test"},{"key":"check"}]'::jsonb ELSE '[]'::jsonb END,
 CASE id WHEN 'reviewed' THEN '2026-12-18 10:00Z'::timestamptz WHEN 'yesterday' THEN '2026-12-18 15:59Z'
 WHEN 'at-start' THEN '2026-12-18 16:00Z' WHEN 'future' THEN '2026-12-19 12:01Z' ELSE '2026-12-19 11:30Z' END
 FROM aib_work_tasks WHERE state='done';
 INSERT INTO aib_work_submissions(case_id,task_id,id,revision,artifact_ref,summary,submitted_by,resolves,requirements)
 VALUES ('current','reviewed','other',2,'ref','summary','developer','{}','[{"key":"test"}]');
 UPDATE aib_work_tasks SET current_submission_id='latest' WHERE state='done';
 INSERT INTO aib_work_reviews(case_id,task_id,submission_id,id,requirement_key,original_session_id,assigned_session_id,status,decided_at)
 SELECT 'current','reviewed',sub,id,key,'qa','qa','approved',ts::timestamptz FROM (VALUES
 ('latest','r1','test','2026-12-18 14:00Z'), ('latest','r2','check','2026-12-19 08:00Z'),
 ('other','r3','test','2026-12-19 11:00Z')) AS reviews(sub,id,key,ts);
 INSERT INTO aib_work_tasks(case_id,id,title,acceptance,state,origin_review_id)
 VALUES ('current','repair','repair','','done','r1')`)

	_, got := viewer.request("GET", path, "", "", "", 200)
	cards, completed := got["projects"].([]any), got["completed"].([]any)
	if len(cards) != 1 || len(completed) != 2 || got["total"] != 2.0 {
		t.Fatal(got)
	}
	card := cards[0].(map[string]any)
	if card["projectId"] != project || card["caseId"] != "current" || card["title"] != "current" ||
		card["caseCount"] != 3.0 || card["taskCount"] != 4.0 || card["doneCount"] != 2.0 {
		t.Fatal(card)
	}
	check := func(value any, caseID, title, want string) {
		t.Helper()
		item := value.(map[string]any)
		ts, err := time.Parse(time.RFC3339, item["completedAt"].(string))
		require(t, err)
		if item["caseId"] != caseID || item["title"] != title || ts.UTC().Format(time.RFC3339) != want {
			t.Fatal(item)
		}
	}
	check(card["latest"], "current", "reviewed", "2026-12-19T08:00:00Z")
	check(completed[0], "current", "reviewed", "2026-12-19T08:00:00Z")
	check(completed[1], "closed", "at-start", "2026-12-18T16:00:00Z")
	_, earlier := viewer.request("GET", "/api/v1/work-overview?since=2026-12-19T09:00:00Z", "", "", "", 200)
	if earlier["total"] != 0.0 {
		t.Fatal(earlier)
	}
	check(earlier["projects"].([]any)[0].(map[string]any)["latest"], "current", "reviewed", "2026-12-19T08:00:00Z")
	_, own := owner.request("GET", path, "", "", "", 200)
	if len(own["projects"].([]any)) != 2 || own["total"] != 3.0 {
		t.Fatal(own)
	}

	exec(`INSERT INTO aib_work_tasks(case_id,id,title,acceptance,state)
 SELECT 'closed','volume-'||n,'batch','','done' FROM generate_series(1,201) n;
 INSERT INTO aib_work_submissions(case_id,task_id,id,revision,artifact_ref,summary,submitted_by,resolves,requirements,created_at)
 SELECT case_id,id,'latest',1,'ref','summary','developer','{}','[]','2026-12-19 11:00Z'
 FROM aib_work_tasks WHERE title='batch';
 UPDATE aib_work_tasks SET current_submission_id='latest' WHERE title='batch'`)
	_, large := viewer.request("GET", path, "", "", "", 200)
	if large["total"] != 203.0 || len(large["completed"].([]any)) != 200 {
		t.Fatal("activity page and total disagree")
	}
	check(large["completed"].([]any)[199], "closed", "batch", "2026-12-19T11:00:00Z")
	check(large["projects"].([]any)[0].(map[string]any)["latest"], "closed", "batch", "2026-12-19T11:00:00Z")
	exec(`UPDATE aib_work_cases SET status='paused' WHERE project_id=$1 AND status IN ('active','open')`, project)
	_, paused := viewer.request("GET", path, "", "", "", 200)
	if len(paused["projects"].([]any)) != 0 || paused["total"] != 203.0 {
		t.Fatal("pausing a project should hide its card without losing completed work")
	}
}
