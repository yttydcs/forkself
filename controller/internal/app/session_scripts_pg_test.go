package app

import (
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/yttydcs/forkself/controller/internal/capabilities/scripts"
	"github.com/yttydcs/forkself/controller/internal/control/sessions"
)

func TestSessionScriptScope(t *testing.T) {
	empty := []string{}
	for _, s := range []sessions.Session{
		{},
		{ProjectID: "p", Details: sessions.Details{CaseRole: "reviewer"}},
		{ProjectID: "p", Details: sessions.Details{CaseExecution: &sessions.CaseExecution{}}},
		{ProjectID: "p", Details: sessions.Details{ResidentScope: "system"}},
		{ProjectID: "p", Details: sessions.Details{AutomationScopes: &empty}},
	} {
		if sessionScriptsEligible(s) {
			t.Fatal("restricted Session admitted")
		}
	}
}

func TestSessionScriptExecutionLimitsPG(t *testing.T) {
	ctx := t.Context()
	app, owner, node, base, _, project, open := setupWorkProject(t)
	sid, token := open("Target")
	otherID, other := open("Sibling")
	_, unrelated, _ := extensionNode(t, owner)
	app.cancel()
	app.workers.Wait()
	machine := strings.TrimPrefix(base, "/api/v1/machines/")
	const root = "/api/v1/scripts"
	put := func(session, cap, mode string) {
		t.Helper()
		owner.request("PUT", "/api/v1/session-grants", fmt.Sprintf(`{"kind":"session","id":%q,"capability":%q,"mode":%q}`, session, cap, mode), "", "", 200)
	}
	create := func(fixed, policy string) string {
		t.Helper()
		return owner.account(root, fmt.Sprintf(`{"name":"Job","projectId":%q,"runtime":"shell","code":"echo ok","execMode":"repo","repoBranch":"main","concurrencyPolicy":%q,"machineId":%q}`, project, policy, fixed), 201)["script"].(map[string]any)["id"].(string)
	}
	place := func(id string) string { return fmt.Sprintf(`{"machineId":%q}`, id) }
	fixed := create(machine, "queue")
	unbound := create("", "queue")
	fixedCap := scriptRunCapability(fixed, 1)
	for _, id := range []string{fixed, unbound} {
		put(sid, scriptRunCapability(id, 1), "hour")
		p := root + "/" + id + "/run"
		node.request("POST", p, place(unrelated), token, "", 403)
		node.request("POST", p, `{"branch":"other"}`, token, "", 403)
	}
	put(otherID, fixedCap, "hour")
	p := root + "/" + fixed + "/run"
	const replayKey = "33bba8d2-97ab-4bc7-8c00-823456789012"
	_, one := node.request("POST", p, place(machine), token, replayKey, 201)
	_, two := node.request("POST", p, place(machine), other, replayKey, 201)
	_, three := owner.request("POST", p, place(machine), "", replayKey, 201)
	_, pending := node.request("POST", p, place(machine), token, "", 201)
	uid := func(out map[string]any) string { return out["run"].(map[string]any)["id"].(string) }
	if uid(one) == uid(two) || uid(three) == uid(two) || uid(three) == uid(one) {
		t.Fatal("receipt crossed Session or account boundary")
	}
	_, auto := node.request("POST", root+"/"+unbound+"/run", "{}", token, "", 201)
	queued, err := scripts.LoadRun(ctx, app.data, uid(auto), false)
	require(t, err)
	if queued.RequestedMachine != machine {
		t.Fatal("unbound script was not pinned to this session's device")
	}
	runtime := scriptNode{app: app, cfg: Config{Now: time.Now}}.runtime()
	if !runtime.Authorized(queued) {
		t.Fatal("active grant was lost before dispatch")
	}
	put(sid, scriptRunCapability(unbound, 1), "revoke")
	if runtime.Authorized(queued) {
		t.Fatal("queued job survived grant revocation")
	}
	node.request("GET", "/api/v1/script-runs/"+uid(three), "", token, "", 404)
	cancelPath := func(run map[string]any) string { return "/api/v1/script-runs/" + uid(run) + "/cancel" }
	cancelCap := scriptCancelCapability(fixed, 1)
	_, denied := node.request("POST", cancelPath(one), "{}", token, "", 403)
	if !strings.Contains(fmt.Sprint(denied), "CONFIGURATION_APPROVAL_REQUIRED") || !strings.Contains(fmt.Sprint(denied), cancelCap) {
		t.Fatal(denied)
	}
	put(sid, cancelCap, "hour")
	node.request("POST", cancelPath(two), "{}", token, "", 404)
	node.request("POST", cancelPath(three), "{}", token, "", 404)
	node.request("POST", cancelPath(auto), "{}", token, "", 403)
	put(sid, cancelCap, "revoke")
	node.request("POST", cancelPath(one), "{}", token, "", 403)
	put(sid, cancelCap, "hour")
	cancel := create(machine, "cancel_previous")
	id := uid(owner.account(root+"/"+cancel+"/run", "{}", 201))
	put(sid, scriptRunCapability(cancel, 1), "hour")
	node.request("POST", root+"/"+cancel+"/run", "{}", token, "", 409)
	prior, err := scripts.LoadRun(ctx, app.data, id, false)
	require(t, err)
	if prior.Status != "queued" {
		t.Fatal("session canceled another job")
	}
	_, err = app.state.Exec(ctx, `UPDATE aib_cp_session_capabilities SET expires_at=now()-interval '1 second' WHERE subject_id=$1`, sid)
	require(t, err)
	node.request("POST", p, "{}", token, "", 403)
	node.request("POST", cancelPath(one), "{}", token, "", 403)
	put(sid, cancelCap, "hour")
	node.request("POST", p, "{}", token, "", 403)
	for _, run := range []map[string]any{one, two, three, pending} {
		state, err := scripts.LoadRun(ctx, app.data, uid(run), false)
		require(t, err)
		if state.Status != "queued" && state.Status != "starting" {
			t.Fatal("denied cancellation changed a run", state.Status)
		}
	}
	for i := 0; i < 2; i++ {
		_, result := node.request("POST", cancelPath(pending), "{}", token, "", 200)
		if result["run"].(map[string]any)["status"] != "canceled" {
			t.Fatal("queued run not canceled", result)
		}
	}
	put(sid, fixedCap, "always")
	put(otherID, cancelCap, "hour")
	_, err = app.state.Exec(ctx, `UPDATE aib_cp_project_members SET role='viewer' WHERE project_id=$1`, project)
	require(t, err)
	node.request("GET", root+"/"+fixed, "", token, "", 200)
	node.request("POST", p, "{}", token, "", 403)
	node.request("POST", cancelPath(two), "{}", other, "", 403)
}

func TestSessionScriptRuntimePG(t *testing.T) {
	ctx := t.Context()
	app, owner, node, base, worker, project, open := setupWorkProject(t)
	session, token := open("Requester")
	_, other := open("Same account, different session")
	machine := strings.TrimPrefix(base, "/api/v1/machines/")
	const scripts = "/api/v1/scripts"
	const grants = "/api/v1/session-grants"
	const ask = "/api/v1/runtime/automation/request-access"
	const perms = "/api/v1/runtime/automation/permissions"
	create := func(name, project string) string {
		t.Helper()
		return owner.account(scripts, fmt.Sprintf(`{"name":%q,"runtime":"shell","projectId":%q,"code":"echo source_marker","envVars":[{"name":"PRIVATE_VALUE","value":"plain_marker"},{"name":"SECRET_VALUE","value":"secret_marker","isSecret":true}]}`, name, project), 201)["script"].(map[string]any)["id"].(string)
	}
	id := create("Release", project)
	b := owner.account("/api/v1/projects", `{"name":"Other"}`, 201)["id"].(string)
	otherID := create("Different project", b)
	personal := create("Private", "")
	path := scripts + "/" + id
	capability := "scripts.run:" + id + ":1"
	cancelCapability := "scripts.cancel:" + id + ":1"
	put := func(cap, mode string, status int) {
		t.Helper()
		owner.request("PUT", grants, fmt.Sprintf(`{"kind":"session","id":%q,"capability":%q,"mode":%q}`, session, cap, mode), "", "", status)
	}
	show := func(granted bool) {
		t.Helper()
		_, out := node.request("GET", path, "", token, "", 200)
		permissions := out["permissions"].(map[string]any)
		if permissions["runCapability"] != capability || permissions["cancelCapability"] != cancelCapability || permissions["canRun"] != granted || permissions["canEdit"] != false {
			t.Fatal(out)
		}
		for _, field := range []string{"source_marker", "SECRET_VALUE", "PRIVATE_VALUE", "envVars", "code:"} {
			if strings.Contains(fmt.Sprint(out), field) {
				t.Fatalf("runtime returned %s", field)
			}
		}
	}
	_, all := node.request("GET", scripts+"?scope=project&projectId="+project, "", token, "", 200)
	if len(all["scripts"].([]any)) != 1 || strings.Contains(fmt.Sprint(all), "_marker") {
		t.Fatal(all)
	}
	show(false)
	_, regular := owner.request("GET", path, "", "", "", 200)
	if !strings.Contains(fmt.Sprint(regular), "source_marker") {
		t.Fatal("account source missing")
	}
	pat := owner.account("/api/v1/account/tokens", `{"name":"Script read","mode":"read","scopes":["scripts"],"allScopes":true}`, 201)["secret"].(string)
	node.request("GET", path, "", pat, "", 200)
	node.request("POST", path+"/run", "{}", pat, "", 403)
	node.request("GET", path, "", "asess_invalid", "", 401)
	node.request("GET", scripts+"?scope=personal", "", token, "", 403)
	node.request("GET", scripts+"?projectId="+b, "", token, "", 403)
	node.request("GET", scripts+"?scope=project&scope=personal", "", token, "", 403)
	for _, forbidden := range []string{otherID, personal} {
		node.request("GET", scripts+"/"+forbidden, "", token, "", 404)
		node.request("POST", scripts+"/"+forbidden+"/run", "{}", token, "", 404)
		put(scriptRunCapability(forbidden, 1), "hour", 403)
		put(scriptCancelCapability(forbidden, 1), "hour", 403)
		node.request("POST", ask, fmt.Sprintf(`{"capability":%q}`, scriptRunCapability(forbidden, 1)), token, "", 403)
	}
	_, deny := node.request("POST", path+"/run", "{}", token, "", 403)
	if !strings.Contains(fmt.Sprint(deny), capability) {
		t.Fatal(deny)
	}
	node.request("POST", ask, `{"capability":"scripts.run"}`, token, "", 400)
	node.request("POST", ask, `{"capability":"scripts.cancel"}`, token, "", 400)
	put(scriptCancelCapability(id, 2), "hour", 409)
	_, proposal := node.request("POST", ask, fmt.Sprintf(`{"capability":%q,"duration":"hour","reason":"Check"}`, capability), token, "", 200)
	interaction := proposal["interactionId"].(string)
	var summary string
	require(t, app.state.QueryRow(ctx, "SELECT summary FROM aib_interactions WHERE id=$1", interaction).Scan(&summary))
	if !strings.Contains(summary, "任意参数") || !strings.Contains(summary, "选择执行机") || !strings.Contains(summary, id) {
		t.Fatal(summary)
	}
	owner.account("/api/v1/messages/interactions/"+interaction+"/respond", `{"optionId":"allow","via":"web"}`, 200)
	show(true)
	_, permissions := node.request("GET", perms, "", token, "", 200)
	if !strings.Contains(fmt.Sprint(permissions), capability) || strings.Contains(fmt.Sprint(permissions), otherID) {
		t.Fatal(permissions)
	}
	_, inventory := owner.request("GET", grants, "", "", "", 200)
	if !strings.Contains(fmt.Sprint(inventory["grants"]), capability) || !strings.Contains(fmt.Sprint(inventory["capabilities"]), "projectId:"+project) {
		t.Fatal(inventory)
	}
	for _, p := range []string{scripts, path, path + "/delete"} {
		node.request("POST", p, "{}", token, "", 403)
	}
	node.request("POST", path+"/run", `{"machineId":"unrelated"}`, token, "", 403)
	node.request("POST", path+"/run", "{}", other, "", 403)
	input := fmt.Sprintf(`{"machineId":%q,"input":{"check":true}}`, machine)
	const key = "33bba8d2-97ab-4bc7-8c00-123456789012"
	_, ok := node.request("POST", path+"/run", input, token, key, 201)
	rid := ok["run"].(map[string]any)["id"].(string)
	_, retry := node.request("POST", path+"/run", input, token, key, 201)
	if retry["run"].(map[string]any)["id"] != rid {
		t.Fatal("replayed a session submission twice")
	}
	var caller, requested string
	require(t, app.data.QueryRow(ctx, `SELECT triggered_by_session_id,requested_machine FROM aib_script_runs WHERE id=$1`, rid).Scan(&caller, &requested))
	if caller != session || requested != machine {
		t.Fatal(caller, requested)
	}
	cmd := waitNodeCommand(t, node, base, worker, "script_start")
	if cmd["payload"].(map[string]any)["runId"] != rid {
		t.Fatal("unexpected script command")
	}
	resource := "/script-runs/" + rid
	_, payload := node.request("GET", base+resource+"/payload", "", worker, "", 200)
	if payload["canceled"] == true || payload["runId"] != rid {
		t.Fatal("approved script did not reach device")
	}
	runPath := "/api/v1" + resource
	progress := runPath + "/progress"
	runToken := payload["sessionToken"].(string)
	const update = `{"step":"check","status":"running","percent":36,"detail":"secret_marker"}`
	node.request("POST", progress, update, token, "", 403)
	node.request("POST", progress, update, runToken+"invalid", "", 401)
	node.request("POST", "/api/v1/script-runs/srun_other/progress", update, runToken, "", 401)
	node.request("GET", runPath+"/logs", "", runToken, "", 403)
	node.request("POST", runPath+"/cancel", "{}", runToken, "", 403)
	node.request("POST", path+"/run", "{}", runToken, "", 403)
	_, state := node.request("POST", progress, update, runToken, "", 200)
	if state["progress"].(map[string]any)["percent"] != 36.0 || strings.Contains(fmt.Sprint(state), "secret_marker") {
		t.Fatal("wrong progress or unsafe output")
	}
	_, reported := node.request("GET", runPath, "", token, "", 200)
	if reported["run"].(map[string]any)["progress"].(map[string]any)["currentStep"] != "check" {
		t.Fatal("run state missing progress")
	}
	for _, event := range []string{
		`{"seq":1,"type":"started","instanceId":"test-instance"}`,
		`{"seq":2,"type":"log","stream":"stdout","chunk":"output","instanceId":"test-instance"}`,
		`{"seq":3,"type":"finished","status":"succeeded","exitCode":0,"instanceId":"test-instance"}`,
	} {
		node.request("POST", base+resource+"/events", event, worker, "", 200)
	}
	node.request("POST", progress, update, runToken, "", 401)
	node.request("GET", runPath, "", token, "", 200)
	_, logs := node.request("GET", runPath+"/logs?afterSeq=0", "", token, "", 200)
	if !strings.Contains(fmt.Sprint(logs), "output") {
		t.Fatal(logs)
	}
	node.request("GET", runPath, "", other, "", 404)
	node.request("GET", runPath+"/logs", "", other, "", 404)
	node.request("GET", "/api/v1/script-runs", "", token, "", 403)
	node.request("POST", runPath+"/cancel", "{}", token, "", 403)
	_, proposal = node.request("POST", ask, fmt.Sprintf(`{"capability":%q,"duration":"hour","reason":"Stop my own run"}`, cancelCapability), token, "", 200)
	interaction = proposal["interactionId"].(string)
	require(t, app.state.QueryRow(ctx, "SELECT summary FROM aib_interactions WHERE id=$1", interaction).Scan(&summary))
	if !strings.Contains(summary, "自己发起") || !strings.Contains(summary, id) {
		t.Fatal(summary)
	}
	node.request("POST", runPath+"/cancel", "{}", token, "", 403)
	owner.account("/api/v1/messages/interactions/"+interaction+"/respond", `{"optionId":"allow","via":"web"}`, 200)
	_, unchanged := node.request("POST", runPath+"/cancel", "{}", token, "", 200)
	if unchanged["run"].(map[string]any)["status"] != "succeeded" {
		t.Fatal("cancel rewrote terminal state")
	}
	_, active := node.request("POST", path+"/run", input, token, "", 201)
	activeID := active["run"].(map[string]any)["id"].(string)
	activeResource := "/script-runs/" + activeID
	if waitNodeCommand(t, node, base, worker, "script_start")["payload"].(map[string]any)["runId"] != activeID {
		t.Fatal("expected second run")
	}
	node.request("GET", base+activeResource+"/payload", "", worker, "", 200)
	node.request("POST", base+activeResource+"/events", `{"seq":1,"type":"started","instanceId":"test-instance"}`, worker, "", 200)
	_, stopping := node.request("POST", "/api/v1"+activeResource+"/cancel", "{}", token, "", 200)
	if stopping["run"].(map[string]any)["status"] != "canceling" {
		t.Fatal("running script should wait for device confirmation", stopping)
	}
	if waitNodeCommand(t, node, base, worker, "script_cancel")["payload"].(map[string]any)["runId"] != activeID {
		t.Fatal("cancellation reached the wrong run")
	}
	node.request("POST", runPath+"/progress", "{}", token, "", 403)
	put(capability, "revoke", 200)
	show(false)
	node.request("POST", path+"/run", "{}", token, "", 403)
	put(capability, "always", 200)
	owner.account(path, `{"code":"echo revision"}`, 200)
	put(capability, "hour", 409)
	node.request("POST", path+"/run", "{}", token, "", 403)
	_, inventory = owner.request("GET", grants, "", "", "", 200)
	if strings.Contains(fmt.Sprint(inventory["grants"]), capability) || strings.Contains(fmt.Sprint(inventory["grants"]), cancelCapability) {
		t.Fatal("stale grant visible")
	}
	put("platform.admin", "hour", 200)
	_, scoped := node.request("GET", grants, "", token, "", 200)
	caps := fmt.Sprint(scoped["capabilities"])
	if strings.Contains(caps, otherID) || strings.Contains(caps, personal) || !strings.Contains(caps, scriptRunCapability(id, 2)) {
		t.Fatal("delegated administrator saw a script outside the session's project")
	}
}
