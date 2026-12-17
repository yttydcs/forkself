package app

import (
	"encoding/json"
	"fmt"
	"testing"
)

func TestWorkFocusLargeBoard(t *testing.T) {
	a, _, node, _, _, _, open := setupWorkProject(t)
	lead, secret := open("Manager")
	reviewer, reviewToken := open("Reviewer")
	const prefix = "/api/v1/runtime/work-cases"
	seq := 0
	post := func(path, body, token string, status int) map[string]any {
		t.Helper()
		seq++
		_, data := node.request("POST", prefix+path+"?result=compact", body, token, fmt.Sprintf("5e5e0000-0000-4eee-8000-%012d", seq), status)
		return data
	}
	created := post("", `{"title":"Scale","objective":"Verify listings","maxSessions":0}`, secret, 201)
	id := created["case"].(map[string]any)["id"].(string)
	// A full board with this much acceptance text exceeds the CLI response limit.
	_, err := a.state.Exec(t.Context(), `INSERT INTO aib_work_tasks(case_id,id,title,acceptance,state)
 SELECT $1,'task_'||md5(i::text),'company_'||i,repeat('核实',150),'open' FROM generate_series(1,10000) i`, id)
	require(t, err)
	path := "/" + id
	get := func(query, token string, status int) map[string]any {
		t.Helper()
		_, data := node.request("GET", prefix+path+"/focus?view="+query, "", token, "", status)
		return data
	}
	check := func(data map[string]any, n int) {
		t.Helper()
		raw, e := json.Marshal(data)
		require(t, e)
		if len(raw) > 16384 || data["partial"] != true || data["case"].(map[string]any)["taskCount"] != 10001.0 || len(data["tasks"].([]any)) != n {
			t.Fatalf("unexpected focused response (%d bytes, expected %d tasks)", len(raw), n)
		}
	}
	assigned := post(path+"/tasks", fmt.Sprintf(`{"title":"One item","assigneeSessionId":%q,"reviewers":[{"key":"test","sessionId":%q}]}`, lead, reviewer), secret, 200)
	check(assigned, 1)
	task := assigned["tasks"].([]any)[0].(map[string]any)
	tid := task["id"].(string)
	check(get("summary", secret, 200), 0)
	check(get("mine", secret, 200), 1)
	check(get("mine", reviewToken, 200), 0)
	first := get("ready&limit=1", secret, 200)
	check(first, 1)
	next := first["next"].(string)
	second := get("ready&limit=1&after="+next, secret, 200)
	check(second, 1)
	if second["next"].(string) <= next {
		t.Fatal("cursor did not advance")
	}
	get("tasks&limit=101", secret, 400)
	get("task&task=missing", secret, 404)
	detail := get("task&task="+tid, secret, 200)
	check(detail, 1)
	submitted := post(path+"/tasks/"+tid+"/submissions", fmt.Sprintf(`{"summary":"Test this","artifactRef":"sha256:abc","expectedVersion":%.0f}`, task["version"]), secret, 200)
	check(submitted, 1)
	check(get("mine", secret, 200), 0)
	check(get("mine", reviewToken, 200), 1)
	pending := get("task&task="+tid, reviewToken, 200)
	check(pending, 1)
	if len(pending["reviews"].([]any)) != 1 || len(pending["submissions"].([]any)) != 1 {
		t.Fatal(pending)
	}
	r := pending["reviews"].([]any)[0].(map[string]any)
	post(path+"/reviews/"+r["id"].(string)+"/decisions", fmt.Sprintf(`{"decision":"changes_requested","summary":"Two issues","assignmentRev":1,"submissionId":%q,"findings":[{"title":"One"},{"title":"Two"}]}`, r["submissionId"]), reviewToken, 200)
	one := get("task&task="+tid+"&limit=1", secret, 200)
	finding := one["next"].(string)
	two := get("task&task="+tid+"&limit=1&after="+finding, secret, 200)
	if len(one["findings"].([]any)) != 1 || len(two["findings"].([]any)) != 1 || two["next"] != nil || get("task&task="+finding, secret, 200)["parentTaskId"] != tid {
		t.Fatal("lost finding or its original task")
	}
}

func TestWorkBoardPageAndBudget(t *testing.T) {
	a, _, node, _, _, project, open := setupWorkProject(t)
	_, secret := open("Search")
	_, err := a.state.Exec(t.Context(), `insert into aib_work_cases(id,project_id,title,objective,priority,status,created_by,max_sessions)
 select 'case_'||md5(i::text),$1,'Item',repeat('a',750)||' exact_marker','P1','open','owner',5 from generate_series(1,10000) i`, project)
	require(t, err)
	get := func(q string, code int) map[string]any {
		t.Helper()
		_, data := node.request("GET", "/api/v1/runtime/projects/"+project+"/case-board?"+q, "", secret, "", code)
		return data
	}
	budget := get("view=budget", 200)
	if budget["budget"] == nil || len(budget["cases"].([]any)) != 0 {
		t.Fatal("budget expanded the board")
	}
	q := "view=list&limit=3&status=open&query=EXACT_MARKER"
	first := get(q, 200)
	cursor := first["next"].(string)
	second := get(q+"&after="+cursor, 200)
	if first["partial"] != true || len(first["cases"].([]any)) != 3 || second["next"].(string) <= cursor || len(second["cases"].([]any)[0].(map[string]any)["objective"].(string)) > 520 {
		t.Fatal("invalid page or missing cursor")
	}
	get("view=list&limit=101", 400)
	get("view=list&limit=10&status=invalid", 400)
}
