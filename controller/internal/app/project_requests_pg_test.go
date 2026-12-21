package app

import (
	"fmt"
	"strings"
	"testing"
)

func TestPersonalProjectRequest(t *testing.T) {
	app, owner, node, base, nodeToken, project, open := setupWorkProject(t)
	lead, leadToken := open("Primary")
	_, other := open("Not the coordinator")
	machine := strings.TrimPrefix(base, "/api/v1/machines/")
	create := fmt.Sprintf(`{"scope":"personal","name":"My assistant","machineId":%q,"cwd":"/workspace","harnessId":"codex","roleKind":"router","automationScopes":["project_delegate"],"openSession":true}`, machine)
	router := owner.account("/api/v1/resident-agents", create, 201)["agent"].(map[string]any)
	cmd := waitNodeCommand(t, node, base, nodeToken, "open")
	personal := cmd["payload"].(map[string]any)["sessionToken"].(string)
	node.request("POST", base+"/commands/"+cmd["id"].(string)+"/result", `{"ok":true}`, nodeToken, "", 200)
	post := func(n int, secret, path, body string, status int) map[string]any {
		t.Helper()
		_, r := node.request("POST", "/api/v1/runtime/"+path, body, secret, fmt.Sprintf("6cc3f5b0-8669-409a-a2d3-%012d", n), status)
		return r
	}
	node.request("GET", "/api/v1/runtime/my/projects", "", personal, "", 200)
	const path = "project-requests"
	ask := fmt.Sprintf(`{"projectId":%q,"message":"Look up Shenzhen roles."}`, project)
	post(1, personal, path, ask, 409)
	owner.request("PATCH", "/api/v1/projects/"+project, fmt.Sprintf(`{"superAgentSessionId":%q}`, lead), "", "ada68413-f12a-4823-95b3-b18f07953b73", 200)
	// A specialist must not take over a project's configured coordinator.
	owner.account("/api/v1/resident-agents", fmt.Sprintf(`{"scope":"project","projectId":%q,"name":"Security reviewer","roleKind":"specialist"}`, project), 201)
	post(2, other, path, ask, 403)
	post(3, personal, "sessions/"+lead+"/send", `{"message":"bypass"}`, 403)
	post(4, personal, path, `{"projectId":"x","message":" "}`, 400)
	state := func(value string) {
		t.Helper()
		node.request("POST", base+"/sessions/"+lead+"/events", fmt.Sprintf(`{"events":[{"eventId":"project-%s","type":"status","data":{"status":%q}}]}`, value, value), nodeToken, "", 200)
	}
	state("running")
	req := post(5, personal, path, ask, 202)
	id := req["requestId"].(string)
	if !strings.HasPrefix(id, "prq_") || post(5, personal, path, ask, 202)["envelopeId"] != req["envelopeId"] {
		t.Fatal("duplicate request")
	}
	owner.account("/api/v1/sessions/"+lead+"/inbox/"+req["envelopeId"].(string)+"/steer", "{}", 409)
	state("idle")
	checkDelivery := func(session, want string) {
		t.Helper()
		cmd := waitNodeCommand(t, node, base, nodeToken, "message")
		text := cmd["payload"].(map[string]any)["text"].(string)
		if cmd["sessionId"] != session || !strings.Contains(text, want) || !strings.Contains(text, id) {
			t.Fatalf("incorrect project delivery to %v: %s", cmd["sessionId"], text)
		}
		node.request("POST", base+"/commands/"+cmd["id"].(string)+"/result", `{"ok":true}`, nodeToken, "", 200)
	}
	checkDelivery(lead, "Look up Shenzhen roles.")
	reply := path + "/" + id + "/reply"
	answer := `{"message":"Two jobs."}`
	post(6, other, reply, answer, 403)
	post(7, leadToken, reply, answer, 202)
	checkDelivery(router["activeSessionId"].(string), "Two jobs.")
	post(8, leadToken, reply, `{"message":"Different answer."}`, 409)
	var received int
	require(t, app.state.QueryRow(t.Context(), `SELECT count(*) FROM aib_cp_session_receipts WHERE kind='inbox' AND
 ((session_id=$1 AND receipt_id=$2) OR (session_id=$3 AND receipt_id=$4))`, lead, id+"."+router["id"].(string), router["activeSessionId"], "reply_"+id).Scan(&received))
	if received != 2 {
		t.Fatalf("expected both receipts, got %d", received)
	}
	_, err := app.state.Exec(t.Context(), `UPDATE aib_cp_resident_agents SET record=record||'{"enabled":false}'::jsonb WHERE id=$1`, router["id"])
	require(t, err)
	post(5, personal, path, ask, 403)
	post(9, leadToken, reply, answer, 403)
}

// A coordinator can finish an accepted request after both sides have changed
// their native threads. No model or original session credential is reused.
func TestProjectRequestAcrossHandoffs(t *testing.T) {
	_, owner, node, base, token, project, open := setupWorkProject(t)
	lead, _ := open("Coordinator")
	const roles = "/api/v1/resident-agents"
	coordinator := owner.account(roles, fmt.Sprintf(`{"scope":"project","name":"Coordinator","projectId":%q,"roleKind":"router","bindSessionId":%q}`, project, lead), 201)["agent"].(map[string]any)
	router := owner.account(roles, fmt.Sprintf(`{"scope":"personal","name":"Assistant","roleKind":"router","machineId":%q,"harnessId":"codex","cwd":"/workspace","automationScopes":["project_delegate"],"openSession":true}`, strings.TrimPrefix(base, "/api/v1/machines/")), 201)["agent"].(map[string]any)
	ack := func(kind, recipient string) map[string]any {
		t.Helper()
		cmd := waitNodeCommand(t, node, base, token, kind)
		if cmd["sessionId"] != recipient {
			t.Fatalf("expected %s on %s, got %v", kind, recipient, cmd["sessionId"])
		}
		node.request("POST", base+"/commands/"+cmd["id"].(string)+"/result", `{"ok":true}`, token, "", 200)
		return cmd["payload"].(map[string]any)
	}
	rotate := func(a map[string]any) (string, string) {
		t.Helper()
		result := owner.account(roles+"/"+a["id"].(string)+"/rollover", `{"expectedEpoch":1}`, 200)
		id := result["session"].(map[string]any)["id"].(string)
		return id, ack("open", id)["sessionToken"].(string)
	}
	secret := ack("open", router["activeSessionId"].(string))["sessionToken"].(string)
	const path = "/api/v1/runtime/project-requests"
	_, sent := node.request("POST", path, fmt.Sprintf(`{"projectId":%q,"message":"Confirm the target."}`, project), secret, "a86c4733-437b-4440-b710-744b49ea8d60", 202)
	id := sent["requestId"].(string)
	if !strings.Contains(ack("message", lead)["text"].(string), id) {
		t.Fatal("request missing")
	}
	_, newCoordinatorToken := rotate(coordinator)
	newAssistant, _ := rotate(router)
	node.request("POST", path+"/"+id+"/reply", `{"message":"Report verified."}`, newCoordinatorToken, "da2a32ee-54ba-41fe-810e-adec88ab9001", 202)
	if text := ack("message", newAssistant)["text"].(string); !strings.Contains(text, id) || !strings.Contains(text, "Report verified.") {
		t.Fatal("reply did not follow the personal role")
	}
}
