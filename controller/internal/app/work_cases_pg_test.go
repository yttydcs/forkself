package app

import (
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/yttydcs/forkself/controller/internal/testkit"
)

func TestWorkBoardBudgetAndAccess(t *testing.T) {
	_, owner := serveApp(t, appTestConfig(t, testkit.Postgres(t)))
	owner.signIn("bootstrap", "workboard@example.test", "")
	project := owner.account("/api/v1/projects", `{"name":"Pulse"}`, 201)["id"].(string)
	base := "/api/v1/projects/" + project
	_, get := owner.request("GET", base+"/case-board", "", "", "", 200)
	if _, ok := get["recent"]; ok {
		t.Fatal("conversation board should not request an activity preview", get)
	}
	_, empty := owner.request("GET", base+"/case-board?include=recent", "", "", "", 200)
	if items, ok := empty["recent"].([]any); !ok || len(items) != 0 {
		t.Fatal("empty project needs an empty activity preview", empty)
	}
	if len(get["cases"].([]any)) != 0 || get["budget"].(map[string]any)["user"].(map[string]any)["maxSessions"] != 0.0 || get["budget"].(map[string]any)["project"].(map[string]any)["maxSessions"] != 0.0 {
		t.Fatal(get)
	}
	const budget = `{"scope":"project","maxSessions":4,"foregroundReserve":1,"maxPerAccount":2}`
	owner.account(base+"/session-budget", `{"scope":"user"}`, 400)
	owner.account(base+"/session-budget", `{"scope":"project","maxSessions":1,"foregroundReserve":1}`, 400)
	owner.account(base+"/session-budget", budget, 200)
	state := owner.account(base+"/session-budget", `{"scope":"user","maxSessions":6,"foregroundReserve":1,"maxPerAccount":1}`, 200)
	if state["project"].(map[string]any)["maxSessions"] != 4.0 || state["user"].(map[string]any)["maxPerAccount"] != 1.0 {
		t.Fatal(state)
	}
	proposal := fmt.Sprintf(`{"title":"Pulse","objective":"Split frontend","projectId":%q,"priority":"P1","maxSessions":2}`, project)
	const replay = "5eca79b0-4d69-40ca-840b-91b176c6bf18"
	_, created := owner.request("POST", "/api/v1/work-cases", proposal, "", replay, 201)
	_, again := owner.request("POST", "/api/v1/work-cases", proposal, "", replay, 201)
	item := created["case"].(map[string]any)
	if item["id"] != again["case"].(map[string]any)["id"] || item["priority"] != "P1" {
		t.Fatal(created, again)
	}
	path := "/api/v1/work-cases/" + item["id"].(string) + "/manage"
	configure := fmt.Sprintf(`{"action":"configure","expectedVersion":%.0f,"priority":"P0","maxSessions":3}`, item["version"])
	owner.account(path, configure, 200)
	owner.account(path, configure, 409)
	_, get = owner.request("GET", base+"/case-board?include=recent", "", "", "", 200)
	cases := get["cases"].([]any)
	recent := get["recent"].([]any)
	if len(recent) != 1 || recent[0].(map[string]any)["kind"] != "case.created" || recent[0].(map[string]any)["caseId"] != item["id"] {
		t.Fatal("replays and configuration must not add delivery updates", recent)
	}
	for _, q := range []string{"view=list&limit=5&include=recent", "view=budget&include=recent"} {
		_, partial := owner.request("GET", base+"/case-board?"+q, "", "", "", 200)
		if _, ok := partial["recent"]; ok {
			t.Fatal("unexpected activity preview on partial board", q)
		}
	}
	if len(cases) != 1 || cases[0].(map[string]any)["maxSessions"] != 3.0 || cases[0].(map[string]any)["priority"] != "P0" {
		t.Fatal(cases)
	}
	invitation := owner.account(base+"/invitations", `{"role":"viewer","permanent":true}`, 201)
	viewer := &client{testing: t, url: owner.url}
	viewer.signIn("register", "workviewer@example.test", invitation["inviteToken"].(string))
	viewer.request("GET", base+"/case-board", "", "", "", 200)
	viewer.account(base+"/session-budget", budget, 403)
	viewer.account(base+"/session-budget", `{"scope":"user","maxSessions":1,"foregroundReserve":0}`, 200)
	_, snapshot := owner.request("GET", base+"/case-board", "", "", "", 200)
	if snapshot["budget"].(map[string]any)["user"].(map[string]any)["maxSessions"] != 6.0 {
		t.Fatal("changing a personal budget affected another project member")
	}
	viewer.account(path, configure, 403)
	uncapped := owner.account(path, fmt.Sprintf(`{"action":"configure","expectedVersion":%.0f,"maxSessions":0}`, cases[0].(map[string]any)["version"]), 200)
	if uncapped["case"].(map[string]any)["maxSessions"] != 0.0 {
		t.Fatal(uncapped)
	}
	unlimited := owner.account(base+"/session-budget", `{"scope":"project","maxSessions":0}`, 200)
	if unlimited["project"].(map[string]any)["maxSessions"] != 0.0 || unlimited["project"].(map[string]any)["configured"] != true {
		t.Fatal(unlimited)
	}
	other := owner.account("/api/v1/projects", `{"name":"Separate"}`, 201)["id"].(string)
	_, separate := owner.request("GET", "/api/v1/projects/"+other+"/case-board", "", "", "", 200)
	if separate["budget"].(map[string]any)["project"].(map[string]any)["maxSessions"] != 0.0 || separate["budget"].(map[string]any)["project"].(map[string]any)["configured"] != false {
		t.Fatal("a project override leaked to a different project")
	}
	reset := owner.account(base+"/session-budget", `{"scope":"project","reset":true}`, 200)
	if reset["project"].(map[string]any)["maxSessions"] != 0.0 || reset["project"].(map[string]any)["configured"] != false || reset["user"].(map[string]any)["maxSessions"] != 6.0 {
		t.Fatal(reset)
	}
	viewer.request("GET", "/api/v1/projects/"+other+"/case-board", "", "", "", 404)
	viewer.request("GET", "/api/v1/projects/"+other+"/case-board?include=recent", "", "", "", 404)
}

func setupWorkProject(t *testing.T) (*App, *client, *client, string, string, string, func(string) (string, string)) {
	t.Helper()
	return setupWorkProjectWithConfig(t, appTestConfig(t, testkit.Postgres(t)))
}

func setupWorkProjectWithConfig(t *testing.T, cfg Config) (*App, *client, *client, string, string, string, func(string) (string, string)) {
	t.Helper()
	app, owner := serveApp(t, cfg)
	owner.signIn("bootstrap", "workroundtrip@example.test", "")
	node, machine, token := extensionNode(t, owner)
	base := "/api/v1/machines/" + machine
	project := owner.account("/api/v1/projects", fmt.Sprintf(`{"name":"Pulse","initialLocations":[{"machineId":%q,"cwd":"/workspace","mode":"attached"}]}`, machine), 201)["id"].(string)
	w := owner.account("/api/v1/workspaces", fmt.Sprintf(`{"name":"Pulse","kind":"main","projectId":%q,"machineId":%q,"path":"/workspace"}`, project, machine), 201)
	workspace := w["workspace"].(map[string]any)["id"].(string)
	node.request("POST", base+"/commands/"+w["commandId"].(string)+"/result", fmt.Sprintf(`{"ok":true,"workspaceResult":{"id":%q,"kind":"main","path":"/workspace","repos":[]}}`, workspace), token, "", 200)
	open := func(title string) (string, string) {
		t.Helper()
		id := owner.account("/api/v1/sessions", fmt.Sprintf(`{"projectId":%q,"workspaceId":%q,"machineId":%q,"harnessId":"codex","cwd":"/workspace","title":%q}`, project, workspace, machine, title), 201)["id"].(string)
		cmd := waitNodeCommand(t, node, base, token, "open")
		node.request("POST", base+"/commands/"+cmd["id"].(string)+"/result", `{"ok":true}`, token, "", 200)
		return id, cmd["payload"].(map[string]any)["sessionToken"].(string)
	}
	return app, owner, node, base, token, project, open
}

func TestWorkSessionScopes(t *testing.T) {
	app, owner, node, _, _, project, open := setupWorkProject(t)
	restricted, secret := open("Configuration")
	_, err := app.state.Exec(t.Context(), `UPDATE aib_cp_sessions SET meta=jsonb_set(meta,'{automationScopes}','["automation_config"]') WHERE id=$1`, restricted)
	require(t, err)
	node.request("GET", "/api/v1/runtime/projects/"+project+"/case-board", "", secret, "", 403)
	node.request("POST", "/api/v1/runtime/work-cases", `{"title":"No","objective":"Forbidden"}`, secret, "01654643-9e74-449d-a6cf-95fac0b44912", 403)
	owner.account("/api/v1/work-cases", fmt.Sprintf(`{"projectId":%q,"title":"No","objective":"Forbidden","ownerSessionId":%q}`, project, restricted), 422)
}

func TestWorkDelegateAwakensAfterCreatorReleasesSingleSlot(t *testing.T) {
	t.Run("same machine", func(t *testing.T) { checkDeferredWorkDelegate(t, false) })
	t.Run("remote empty replica", func(t *testing.T) { checkDeferredWorkDelegate(t, true) })
}

func checkDeferredWorkDelegate(t *testing.T, remote bool) {
	app, owner, node, base, token, project, open := setupWorkProject(t)
	target, targetBase, targetToken, machine := node, base, token, ""
	if remote {
		target, machine, targetToken = replicaNode(t, owner, "Remote")
		targetBase = "/api/v1/machines/" + machine
	}
	owner.account("/api/v1/projects/"+project+"/session-budget", `{"scope":"user","maxSessions":1,"foregroundReserve":0,"maxPerAccount":1}`, 200)
	dev, devToken := open("Developer")
	_, err := app.state.Exec(t.Context(), `UPDATE aib_cp_sessions SET meta=jsonb_set(meta,'{session,autoApprove}','true') WHERE id=$1`, dev)
	require(t, err)
	msg := owner.account("/api/v1/sessions/"+dev+"/messages", `{"text":"Start the Case"}`, 202)
	events := base + "/sessions/" + dev + "/events"
	node.request("POST", events, `{"events":[{"eventId":"begin","type":"status","data":{"status":"running"}}]}`, token, "", 200)
	node.request("POST", base+"/commands/"+msg["commandId"].(string)+"/result", `{"ok":true}`, token, "", 200)
	_, created := node.request("POST", "/api/v1/runtime/work-cases", `{"title":"Single","objective":"Delegate","maxSessions":1}`, devToken, "2e3d8ae9-efc3-4973-92a5-000000000001", 201)
	item := created["case"].(map[string]any)
	if item["running"] != 1.0 {
		t.Fatalf("creator missing from Case usage: %v", item)
	}
	_, pending := node.request("POST", "/api/v1/runtime/sessions/start", fmt.Sprintf(`{"machineId":%q,"title":"Worker","harnessId":"codex","prompt":"Process assigned changes"}`, machine), devToken, "2e3d8ae9-efc3-4973-92a5-000000000002", 201)
	if pending["queued"] != true || pending["watching"] != true {
		t.Fatal("delegation should return immediately with a queued child and a watch")
	}
	child := pending["session"].(map[string]any)["id"].(string)
	_, detail := owner.request("GET", "/api/v1/work-cases/"+item["id"].(string), "", "", "", 200)
	card := detail["case"].(map[string]any)
	if card["running"] != 1.0 || card["queued"] != 1.0 || len(detail["sessions"].([]any)) != 2 {
		t.Fatalf("unexpected pending delegation: %v", detail)
	}
	node.request("POST", events, `{"events":[{"eventId":"end","type":"status","data":{"status":"idle"}}]}`, token, "", 200)
	cmd := waitNodeCommand(t, target, targetBase, targetToken, "open")
	if cmd["sessionId"] != child {
		t.Fatal("deferred opening targeted another session")
	}
	if (cmd["payload"].(map[string]any)["autoApprove"] == true) == remote {
		t.Fatal("deferred approval must only follow the local workspace")
	}
	if remote {
		payload := cmd["payload"].(map[string]any)
		workspace := pending["session"].(map[string]any)["workspaceId"].(string)
		want := "/remote/.forkself/projects/" + project + "/workspaces/" + workspace
		if payload["createDirectory"] != true || payload["cwd"] != want || payload["scopeCwd"] != want || payload["repoManifest"] != nil {
			t.Fatal("a queued delegation lost its empty workspace or directory scope")
		}
	}
	target.request("POST", targetBase+"/commands/"+cmd["id"].(string)+"/result", `{"ok":true}`, targetToken, "", 200)
	next := waitNodeCommand(t, target, targetBase, targetToken, "message")
	if next["sessionId"] != child {
		t.Fatal("deferred prompt targeted another session")
	}
}

func TestWorkCasePermissionAfterFinalize(t *testing.T) {
	_, owner, node, base, token, _, open := setupWorkProject(t)
	dev, secret := open("Developer")
	session := "/api/v1/sessions/" + dev
	events := base + "/sessions/" + dev + "/events"
	msg := owner.account(session+"/messages", `{"text":"Deliver v1 and v1.1"}`, 202)
	node.request("POST", events, `{"events":[{"eventId":"begin","type":"status","data":{"status":"running"}},{"eventId":"caps","type":"capabilities","data":{"permissions":true}}]}`, token, "", 200)
	node.request("POST", base+"/commands/"+msg["commandId"].(string)+"/result", `{"ok":true}`, token, "", 200)
	const prefix = "/api/v1/runtime/work-cases"
	counter := 0
	post := func(path, raw string, status int) map[string]any {
		t.Helper()
		counter++
		_, result := node.request("POST", prefix+path, raw, secret, fmt.Sprintf("d0b71ae1-e082-478d-a194-%012d", counter), status)
		return result
	}
	first := post("", `{"title":"v1","objective":"Deliver v1"}`, 201)["case"].(map[string]any)
	if first["running"] != 1.0 {
		t.Fatal(first)
	}
	path := "/" + first["id"].(string)
	detail := post(path+"/tasks", fmt.Sprintf(`{"title":"Build v1","assigneeSessionId":%q}`, dev), 200)
	task := detail["tasks"].([]any)[0].(map[string]any)
	detail = post(path+"/tasks/"+task["id"].(string)+"/submissions", fmt.Sprintf(`{"summary":"Delivered","artifactRef":"v1","expectedVersion":%.0f}`, task["version"]), 200)
	post(path+"/manage", fmt.Sprintf(`{"action":"finalize","expectedVersion":%.0f}`, detail["case"].(map[string]any)["version"]), 200)

	node.request("POST", events, `{"events":[{"eventId":"ask","type":"permission_request","data":{"requestId":"next","title":"Create v1.1","options":[{"id":"allow","name":"Allow","kind":"allow_once"}]}}]}`, token, "", 200)
	reply := owner.account(session+"/permissions", `{"requestId":"next","optionId":"allow"}`, 202)
	node.request("POST", base+"/commands/"+reply["commandId"].(string)+"/result", `{"ok":true}`, token, "", 200)
	node.request("POST", events, `{"events":[{"eventId":"resolved","type":"permission_resolved","data":{"requestId":"next","optionId":"allow"}}]}`, token, "", 200)
	next := post("", `{"title":"v1.1","objective":"Deliver v1.1"}`, 201)["case"].(map[string]any)
	if next["running"] != 1.0 || next["id"] == first["id"] {
		t.Fatalf("creator turn did not move to the next Case: %v", next)
	}
}

func TestWorkCaseRuntimeReviewRoundTrip(t *testing.T) {
	app, owner, node, base, token, project, open := setupWorkProject(t)
	dev, devToken := open("Developer")
	reviewer, reviewToken := open("Reviewer")
	tester, testToken := open("Tester")
	const prefix = "/api/v1/runtime/work-cases"
	counter := 0
	post := func(path, raw, secret string, status int) map[string]any {
		t.Helper()
		counter++
		_, result := node.request("POST", path, raw, secret, fmt.Sprintf("cd92c06e-d21c-4b26-97de-%012d", counter), status)
		return result
	}
	post("/api/v1/runtime/projects/"+project+"/session-budget", `{"scope":"user","maxSessions":123,"foregroundReserve":1}`, devToken, 403)
	created := post(prefix, `{"title":"Pulse","objective":"Deliver a verified change","priority":"P0","maxSessions":1}`, devToken, 201)
	id := created["case"].(map[string]any)["id"].(string)
	path := prefix + "/" + id
	detail := post(path+"/tasks", fmt.Sprintf(`{"title":"Empty view","assigneeSessionId":%q,"reviewers":[{"key":"code","sessionId":%q},{"key":"test","sessionId":%q}]}`, dev, reviewer, tester), devToken, 200)
	task := detail["tasks"].([]any)[0].(map[string]any)
	submit := fmt.Sprintf(`{"summary":"Implemented","artifactRef":%q,"expectedVersion":%.0f}`, strings.Repeat("a", 40), task["version"])
	detail = post(path+"/tasks/"+task["id"].(string)+"/submissions", submit, devToken, 200)
	if len(detail["reviews"].([]any)) != 2 {
		t.Fatal(detail)
	}
	// Deliver against a real control store. A single case slot allows only one
	// pending message to start, even when its two recipients are both idle.
	require(t, (&casePorts{app: app, cfg: Config{Now: time.Now}}).deliverWorkNotices(t.Context()))
	msg := waitNodeCommand(t, node, base, token, "message")
	if msg["sessionId"] != reviewer && msg["sessionId"] != tester {
		t.Fatalf("wrong recipient: %v", msg["sessionId"])
	}
	_, snapshot := owner.request("GET", "/api/v1/projects/"+project+"/case-board", "", "", "", 200)
	card := snapshot["cases"].([]any)[0].(map[string]any)
	if card["running"] != 1.0 || card["queued"] != 1.0 {
		t.Fatalf("expected one active and one queued review: %v", card)
	}
	for _, row := range detail["reviews"].([]any) {
		review := row.(map[string]any)
		decision := fmt.Sprintf(`{"decision":"approve","submissionId":%q,"assignmentRev":%.0f,"summary":"Verified"}`, review["submissionId"], review["assignmentRev"])
		url := path + "/reviews/" + review["id"].(string) + "/decisions"
		post(url, decision, devToken, 403)
		sessionToken := reviewToken
		if review["key"] == "test" {
			sessionToken = testToken
		}
		detail = post(url, decision, sessionToken, 200)
	}
	if detail["tasks"].([]any)[0].(map[string]any)["state"] != "done" {
		t.Fatal(detail)
	}
	_, runtimeBoard := node.request("GET", "/api/v1/runtime/projects/"+project+"/case-board?include=recent", "", devToken, "", 200)
	if _, ok := runtimeBoard["recent"]; ok {
		t.Fatal("runtime request received the web-only activity preview")
	}
	_, web := owner.request("GET", "/api/v1/work-cases/"+id, "", "", "", 200)
	for _, item := range [][2]string{{"tasks", "createdAt"}, {"tasks", "updatedAt"}, {"reviews", "updatedAt"}, {"submissions", "createdAt"}} {
		if _, ok := detail[item[0]].([]any)[0].(map[string]any)[item[1]]; ok {
			t.Fatalf("mutation expanded %s timestamps", item[0])
		}
		_, err := time.Parse(time.RFC3339, web[item[0]].([]any)[0].(map[string]any)[item[1]].(string))
		require(t, err)
	}
	var pending int
	require(t, app.state.QueryRow(t.Context(), `SELECT count(*) FROM aib_cp_session_inbox WHERE session_id IN ($1,$2) AND command_id IS NULL`, reviewer, tester).Scan(&pending))
	if pending != 0 {
		t.Fatalf("already approved reviews should not wake more sessions: %d", pending)
	}
	finalize := fmt.Sprintf(`{"action":"finalize","expectedVersion":%.0f}`, detail["case"].(map[string]any)["version"])
	result := post(path+"/manage", finalize, devToken, 200)
	if result["case"].(map[string]any)["status"] != "succeeded" || result["case"].(map[string]any)["queued"] != 0.0 {
		t.Fatal(result)
	}
}
