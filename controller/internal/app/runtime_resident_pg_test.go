package app

import (
	"fmt"
	"strings"
	"testing"
)

func TestRuntimeResident(t *testing.T) {
	app, owner, node, base, token, project, open := setupWorkProject(t)
	machine := strings.TrimPrefix(base, "/api/v1/machines/")
	const path = "/api/v1/runtime/resident-agents"
	const create = `{"name":"Research","instructions":"Check the job listings and report changes."}`
	const key = "661baed1-4b63-4d01-83aa-0a73367aa50c"
	ordinary, ordinaryToken := open("Ordinary")
	node.request("GET", path, "", ordinaryToken, "", 403)
	node.request("POST", path, create, ordinaryToken, key, 403)
	owner.account(path, create, 401)
	var workspace string
	require(t, app.state.QueryRow(t.Context(), `SELECT workspace_id FROM aib_cp_sessions WHERE id=$1`, ordinary).Scan(&workspace))
	input := fmt.Sprintf(`{"projectId":%q,"workspaceId":%q,"machineId":%q,"harnessId":"codex","cwd":"/workspace","title":"Project automation","automationScopes":["automation_config"],"automationTargetScope":"project","autoApprove":true}`, project, workspace, machine)
	source := owner.account("/api/v1/sessions", input, 201)["id"].(string)
	nextOpen := func() string {
		t.Helper()
		cmd := waitNodeCommand(t, node, base, token, "open")
		node.request("POST", base+"/commands/"+cmd["id"].(string)+"/result", `{"ok":true}`, token, "", 200)
		return cmd["payload"].(map[string]any)["sessionToken"].(string)
	}
	secret := nextOpen()
	post := func(id int, route, body string, status int) map[string]any {
		t.Helper()
		_, reply := node.request("POST", route, body, secret, fmt.Sprintf("c514b405-6767-4077-bf79-%012d", id), status)
		return reply
	}
	for i, extra := range []string{`"roleKind":"router"`, `"scope":"system"`, `"machineId":"other"`, `"autoApprove":true`, `"automationScopes":["automation_config"]`, `"configOptions":{"mode":"unsafe"}`, `"runtimeWorkspaceId":"other"`} {
		post(20+i, path, create[:len(create)-1]+","+extra+"}", 400)
	}
	post(1, path, `{"name":"test","instructions":" "}`, 400)
	id := post(2, path, create, 201)["agent"].(map[string]any)["id"].(string)
	if post(2, path, create, 201)["agent"].(map[string]any)["id"] != id {
		t.Fatal("retry created a second specialist")
	}
	manual := owner.account("/api/v1/resident-agents", fmt.Sprintf(`{"scope":"project","projectId":%q,"machineId":%q,"cwd":"/workspace","harnessId":"codex","name":"Manual","automationScopes":[]}`, project, machine), 201)["agent"].(map[string]any)["id"].(string)
	post(3, path+"/"+manual+"/ensure-session", "{}", 404)
	_, list := node.request("GET", path, "", secret, "", 200)
	if agents := list["agents"].([]any); len(agents) != 1 || agents[0].(map[string]any)["id"] != id {
		t.Fatalf("unexpected agents %v", agents)
	}
	route := path + "/" + id + "/ensure-session"
	post(4, route, `{"autoApprove":true}`, 400)
	budget := "/api/v1/projects/" + project + "/session-budget"
	owner.account(budget, `{"scope":"user","maxSessions":1,"foregroundReserve":0,"maxPerAccount":1}`, 200)
	msg := owner.account("/api/v1/sessions/"+source+"/messages", `{"text":"Set up the specialist."}`, 202)
	node.request("POST", base+"/sessions/"+source+"/events", `{"events":[{"eventId":"begin","type":"status","data":{"status":"running"}}]}`, token, "", 200)
	node.request("POST", base+"/commands/"+msg["commandId"].(string)+"/result", `{"ok":true}`, token, "", 200)
	if blocked := post(8, route, "{}", 409); blocked["error"].(map[string]any)["code"] != "SESSION_BUDGET" {
		t.Fatalf("expected budget conflict, got %v", blocked)
	}
	unopened, e := app.control.Sessions.Resident(t.Context(), id)
	require(t, e)
	if unopened.Epoch != 0 || unopened.ActiveSessionID != "" {
		t.Fatalf("denied open leaked a session: %+v", unopened)
	}
	owner.account(budget, `{"scope":"user","maxSessions":5,"foregroundReserve":0,"maxPerAccount":5}`, 200)
	result := post(5, route, "{}", 200)
	child := result["sessionId"].(string)
	if again := post(6, route, "{}", 200); result["created"] != true || again["sessionId"] != child || again["created"] != false {
		t.Fatalf("ensure duplicated the open: %#v %#v", result, again)
	}
	childToken := nextOpen()
	owner.request("PATCH", "/api/v1/resident-agents/"+id, `{"automationScopes":["automation_config"]}`, "", "6d0aa531-1307-4ef5-ad85-554e0d5fe6db", 400)
	owner.request("PATCH", "/api/v1/resident-agents/"+id, `{"automationScopes":null}`, "", "ccde5d9f-547d-4f0a-bdc6-f95501c07df2", 400)
	s, err := app.control.Sessions.Runtime(t.Context(), childToken)
	require(t, err)
	if s.ID != child || s.DelegationDepth != 1 || s.ResidentID != id || s.ProjectID != project || s.WorkspaceID != workspace ||
		s.Cwd != "/workspace" || s.MachineID != machine || s.AutoApprove || s.AutomationScopes == nil || len(*s.AutomationScopes) != 0 {
		t.Fatalf("unexpected child %+v", s)
	}
	node.request("POST", path, create, childToken, key, 403)
	node.request("POST", route, "{}", childToken, key, 403)
	node.request("POST", "/api/v1/runtime/sessions/start", `{"harnessId":"codex","prompt":"delegate"}`, childToken, key, 403)
	_, timer := node.request("POST", "/api/v1/runtime/timers", `{"after":"30m","message":"Check the listings again."}`, childToken, "bff5d6eb-40bd-4453-a518-a23b00000001", 201)
	if value := timer["timer"].(map[string]any); value["targetKind"] != "resident_agent" || value["targetId"] != id {
		t.Fatalf("timer is not bound to the specialist: %v", timer)
	}
	var receipts int
	require(t, app.state.QueryRow(t.Context(), `SELECT count(*) FROM aib_cp_session_receipts WHERE session_id=$1 AND kind='inbox'`, child).Scan(&receipts))
	if receipts != 1 {
		t.Fatalf("expected one assignment, got %d", receipts)
	}
	_, err = app.state.Exec(t.Context(), `UPDATE aib_cp_project_members SET role='editor' WHERE project_id=$1 AND user_id=(SELECT owner_id FROM aib_cp_sessions WHERE id=$2)`, project, source)
	require(t, err)
	post(2, path, create, 403)
	post(7, route, "{}", 403)
	node.request("GET", path, "", secret, "", 403)
}
