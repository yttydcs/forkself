package app

import (
	"fmt"
	"strings"
	"testing"
)

const runtimeRoles = "/api/v1/runtime/resident-agents"
const runtimePromotion = runtimeRoles + "/promote"
const managerRole = `{"name":"Maintainer","instructions":"Keep the report up to date."}`

func grantResidentManagement(t *testing.T, owner *client, session string, enabled bool) {
	t.Helper()
	path := "/api/v1/sessions/" + session + "/resident-management"
	result := owner.account(path, fmt.Sprintf(`{"enabled":%t}`, enabled), 200)["session"].(map[string]any)
	if result["id"] != session || (result["residentManagement"] == true) != enabled {
		t.Fatal("the grant was not applied to the requested conversation")
	}
}

func TestResidentManagementSelfPromotion(t *testing.T) {
	app, owner, node, _, _, _, open := setupWorkProject(t)
	id, secret := open("Maintainer")
	path := "/api/v1/sessions/" + id + "/resident-management"
	node.request("POST", path, `{"enabled":true}`, secret, "07274abe-d57b-4efb-be09-33c08608d281", 401)
	node.request("POST", runtimePromotion, managerRole, secret, "3f9c9257-715a-4a60-9810-9c48809f95e0", 403)
	grantResidentManagement(t, owner, id, true)
	node.request("GET", runtimeRoles, "", secret, "", 200)
	grantResidentManagement(t, owner, id, false)
	node.request("GET", runtimeRoles, "", secret, "", 403)
	node.request("POST", runtimePromotion, managerRole, secret, "36f14cb2-986a-4f08-a67f-5707d89d15b7", 403)
	grantResidentManagement(t, owner, id, true)
	node.request("POST", runtimePromotion, `{"name":"Notes","instructions":"Check notes","automationScopes":["automation_config"]}`, secret, "b5821bf9-28d4-4a4b-9df7-79cfc5d9c6fa", 400)
	node.request("POST", runtimePromotion, `{"name":"Notes","instructions":"Check notes","sessionId":""}`, secret, "5ea40775-b599-4fc2-b9eb-90e2c90892b8", 400)
	node.request("POST", runtimePromotion, `{"name":"Notes","instructions":"Check notes","sessionId":null}`, secret, "a4ea2f96-cb6a-4100-9309-daf7c0121292", 400)
	const key = "c45339f0-43b1-4a25-8a3f-486ba8e932fb"
	_, first := node.request("POST", runtimePromotion, managerRole, secret, key, 201)
	_, again := node.request("POST", runtimePromotion, managerRole, secret, key, 201)
	role := first["agent"].(map[string]any)
	if first["sessionId"] != id || role["activeSessionId"] != id || role["roleKind"] != "specialist" ||
		role["id"] != again["agent"].(map[string]any)["id"] {
		t.Fatal("self-promotion did not reuse the conversation and its original receipt")
	}
	s, err := app.control.Sessions.Runtime(t.Context(), secret)
	require(t, err)
	if s.ResidentID != role["id"] || s.ResidentManagement || s.AutoApprove || s.AutomationScopes != nil {
		t.Fatal("self-promotion granted or retained extra permissions")
	}
	node.request("GET", runtimeRoles, "", secret, "", 403)
	node.request("POST", runtimePromotion, managerRole, secret, "c9f94d57-099f-427a-9822-5ab188750105", 403)
	grantResidentManagement(t, owner, id, true)
	next := owner.account("/api/v1/resident-agents/"+s.ResidentID+"/rollover", `{"expectedEpoch":1}`, 200)["session"].(map[string]any)
	if next["id"] == id || next["residentManagement"] == true {
		t.Fatal("the replacement inherited a per-conversation grant")
	}
}

func TestResidentManagementDelegation(t *testing.T) {
	app, owner, node, base, token, project, open := setupWorkProject(t)
	parent, caller := open("Coordinator")
	unrelated, _ := open("Other")
	grantResidentManagement(t, owner, parent, true)
	_, created := node.request("POST", runtimeRoles, managerRole, caller, "70118c52-5a7a-4582-b14f-ca05ae6eb436", 201)
	specialist := created["agent"].(map[string]any)["id"].(string)
	delegate := func(secret, key string) (string, string) {
		t.Helper()
		_, result := node.request("POST", "/api/v1/runtime/sessions/start", `{"title":"Analyst","harnessId":"codex","prompt":"Verify the report"}`, secret, key, 201)
		id := result["session"].(map[string]any)["id"].(string)
		cmd := waitNodeCommand(t, node, base, token, "open")
		node.request("POST", base+"/commands/"+cmd["id"].(string)+"/result", `{"ok":true}`, token, "", 200)
		msg := waitNodeCommand(t, node, base, token, "message")
		node.request("POST", base+"/commands/"+msg["id"].(string)+"/result", `{"ok":true}`, token, "", 200)
		return id, cmd["payload"].(map[string]any)["sessionToken"].(string)
	}
	body := func(id string) string {
		return fmt.Sprintf(`{"name":"Analyst","instructions":"Verify the report","sessionId":%q}`, id)
	}
	node.request("POST", runtimePromotion, body(unrelated), caller, "904110b7-20a2-4069-a0bf-f7418c868483", 404)
	owner.account("/api/v1/sessions/"+unrelated+"/close", "{}", 202)
	closed := waitNodeCommand(t, node, base, token, "close")
	node.request("POST", base+"/commands/"+closed["id"].(string)+"/result", `{"ok":true}`, token, "", 200)
	child, childToken := delegate(caller, "35938035-5c05-4bde-8a17-32ce4534761c")
	grandchild, grandchildToken := delegate(childToken, "4903e904-de2f-490a-bfe1-59b2a6710afd")
	node.request("POST", runtimePromotion, body(grandchild), caller, "1af50b2d-4823-44b0-aedf-311626846c34", 404)
	node.request("GET", runtimeRoles, "", childToken, "", 403)
	grantResidentManagement(t, owner, child, true)
	node.request("GET", runtimeRoles, "", childToken, "", 200)
	node.request("POST", runtimeRoles, managerRole, childToken, "9bc7ab56-b0ac-4128-978d-af2b6a96dc26", 403)
	node.request("POST", runtimePromotion, body(grandchild), childToken, "379f02a4-fdf3-488d-96d8-e6b1df119fac", 403)
	_, result := node.request("POST", runtimePromotion, body(child), caller, "6e81f01c-793f-45bc-b680-3d4db9d661ea", 201)
	current, err := app.control.Sessions.Runtime(t.Context(), childToken)
	require(t, err)
	if current.ID != child || current.ParentSessionID != parent || current.DelegationDepth != 1 || current.ResidentManagement ||
		current.ResidentID != result["agent"].(map[string]any)["id"] || current.AutomationScopes != nil {
		t.Fatal("promotion changed the delegated conversation or its permission boundaries")
	}
	_, listed := node.request("GET", runtimeRoles, "", caller, "", 200)
	ensure := map[string]bool{}
	for _, value := range listed["agents"].([]any) {
		role := value.(map[string]any)
		ensure[role["id"].(string)] = role["canEnsure"] == true
	}
	if _, found := ensure[current.ResidentID]; !found || ensure[current.ResidentID] || !ensure[specialist] {
		t.Fatal("only the restricted specialist created through the runtime should be eligible for ensure")
	}
	node.request("POST", runtimeRoles+"/"+current.ResidentID+"/ensure-session", "{}", caller, "47da8a7f-2098-467b-a251-097aec93c619", 404)
	grantResidentManagement(t, owner, grandchild, true)
	_, own := node.request("POST", runtimePromotion, managerRole, grandchildToken, "734aac4e-ef02-4df5-bfb5-90dc97bb7d6f", 201)
	if own["sessionId"] != grandchild {
		t.Fatal("a delegated session with its own grant could not bind itself")
	}
	_, err = app.state.Exec(t.Context(), `UPDATE aib_cp_project_members SET role='editor' WHERE project_id=$1 AND user_id=$2`, project, current.OwnerID)
	require(t, err)
	node.request("GET", runtimeRoles, "", caller, "", 403)
	node.request("POST", runtimePromotion, managerRole, caller, "c982a4ed-14cc-47d1-a4b3-8ab888ca8bd8", 403)
	grantResidentManagement(t, owner, parent, false)
}

func TestResidentManagementPersonalScope(t *testing.T) {
	app, owner, node, base, token, project, open := setupWorkProject(t)
	other, _ := open("Project conversation")
	owner.account("/api/v1/resident-agents", fmt.Sprintf(`{"name":"Project","projectId":%q,"bindSessionId":%q}`, project, other), 201)
	machine := strings.TrimPrefix(base, "/api/v1/machines/")
	id := owner.account("/api/v1/sessions", fmt.Sprintf(`{"machineId":%q,"harnessId":"codex","cwd":"/workspace","title":"Assistant"}`, machine), 201)["id"].(string)
	cmd := waitNodeCommand(t, node, base, token, "open")
	node.request("POST", base+"/commands/"+cmd["id"].(string)+"/result", `{"ok":true}`, token, "", 200)
	secret := cmd["payload"].(map[string]any)["sessionToken"].(string)
	grantResidentManagement(t, owner, id, true)
	_, list := node.request("GET", runtimeRoles, "", secret, "", 200)
	if len(list["agents"].([]any)) != 0 {
		t.Fatal("a personal grant exposed project roles")
	}
	node.request("POST", runtimeRoles, managerRole, secret, "849104d8-9cb3-40da-820b-d21c299f2914", 403)
	node.request("POST", runtimePromotion, fmt.Sprintf(`{"name":"X","instructions":"Verify reports","sessionId":%q}`, other), secret, "313039cf-e07e-4796-882d-3427c824ef16", 403)
	_, result := node.request("POST", runtimePromotion, managerRole, secret, "6405c850-e1ed-49d5-af38-3e5ad0dfb591", 201)
	current, err := app.control.Sessions.Runtime(t.Context(), secret)
	require(t, err)
	if current.ID != id || current.ResidentID != result["agent"].(map[string]any)["id"] || current.ResidentScope != "personal" ||
		current.ProjectID != "" || current.ResidentManagement || current.AutomationScopes != nil {
		t.Fatal("personal promotion escaped its scope or retained an extra grant")
	}
}
