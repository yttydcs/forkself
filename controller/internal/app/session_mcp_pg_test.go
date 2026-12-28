package app

import (
	"fmt"
	"strings"
	"testing"
)

func TestSessionMCPSelectionAndResumption(t *testing.T) {
	app, owner, node, base, token, _, _ := setupWorkProject(t)
	machine := strings.TrimPrefix(base, "/api/v1/machines/")
	report := fmt.Sprintf(`{"controllerUrl":%q,"instanceId":"test-instance","os":"linux","arch":"amd64","version":"1.0.0","capacity":3,"aibRuntime":true,"sessionMcp":true,"roots":["/workspace"],"harnesses":[{"id":"claude","name":"Claude","protocol":"acp","available":true},{"id":"pi","name":"Pi","protocol":"pi-rpc","available":true}]}`, owner.url)
	node.request("POST", base+"/heartbeat", report, token, "", 200)
	create := func(label, content string) string {
		rec := owner.account("/api/v1/configurations", fmt.Sprintf(`{"name":%q,"kind":"json","category":"mcp","filename":"mcp.json","content":%q}`, label, content), 201)
		return rec["configuration"].(map[string]any)["id"].(string)
	}
	const secret = "mcp-test-credential"
	id := create("Example", `{"name":"example","transport":"http","url":"https://example.test/mcp","bearerToken":"mcp-test-credential"}`)
	bad := create("Untrusted env", `{"name":"sample","transport":"http","url":"https://example.test","bearerTokenEnvVar":"PRIVATE_TOKEN"}`)
	duplicate := create("Same server", `{"name":"EXAMPLE","transport":"http","url":"https://example.test/other"}`)
	open := func(harness, list string, status int) map[string]any {
		t.Helper()
		return owner.account("/api/v1/sessions", fmt.Sprintf(`{"machineId":%q,"cwd":"/workspace","harnessId":%q,"title":"MCP test","mcpResourceIds":[%s]}`, machine, harness, list), status)
	}
	selected := fmt.Sprintf("%q", id)
	open("pi", selected, 422)
	open("claude", selected+","+selected, 400)
	open("claude", selected+","+fmt.Sprintf("%q", duplicate), 400)
	open("claude", fmt.Sprintf("%q", bad), 400)
	open("claude", `"unknown_resource"`, 404)
	created := open("claude", selected, 201)
	sid := created["id"].(string)
	if strings.Contains(fmt.Sprint(created), id) || strings.Contains(fmt.Sprint(created), secret) {
		t.Fatal("selection was exposed in session details")
	}
	check := func(resume bool) {
		t.Helper()
		cmd := waitNodeCommand(t, node, base, token, "open")
		payload := cmd["payload"].(map[string]any)
		if payload["sessionMcpCount"] != float64(1) || strings.Contains(fmt.Sprint(cmd), secret) || strings.Contains(fmt.Sprint(cmd), id) {
			t.Fatal("unexpected open payload")
		}
		if resume && payload["resumeSessionId"] != "thread-1" {
			t.Fatal("expected original thread")
		}
		path := base + "/commands/" + cmd["id"].(string)
		node.request("GET", path+"/session-mcp", "", "wrong-token", "", 401)
		if resume {
			// Permission is checked at download, even after the command was issued.
			_, err := app.state.Exec(t.Context(), `UPDATE aib_res_records SET record=jsonb_set(record,'{ownerId}','"unrelated"') WHERE id=$1`, id)
			require(t, err)
			node.request("GET", path+"/session-mcp", "", token, "", 409)
			_, err = app.state.Exec(t.Context(), `UPDATE aib_res_records SET record=jsonb_set(record,'{ownerId}',to_jsonb((SELECT owner_id FROM aib_cp_sessions WHERE id=$2))) WHERE id=$1`, id, sid)
			require(t, err)
		}
		response, body := node.request("GET", path+"/session-mcp", "", token, "", 200)
		if response.Header.Get("Cache-Control") != "no-store" || body["servers"].([]any)[0].(map[string]any)["bearerToken"] != secret {
			t.Fatal("missing authorized server")
		}
		var leaked bool
		require(t, app.state.QueryRow(t.Context(), `SELECT (s.meta::text LIKE '%'||$2||'%' OR c.record::text LIKE '%'||$2||'%') FROM aib_cp_commands c JOIN aib_cp_sessions s ON s.id=c.session_id WHERE c.id=$1`, cmd["id"], secret).Scan(&leaked))
		if leaked {
			t.Fatal("credential in persisted session or open command")
		}
		node.request("POST", path+"/result", `{"ok":true}`, token, "", 200)
		node.request("GET", path+"/session-mcp", "", token, "", 404)
	}
	check(false)
	node.request("POST", base+"/sessions/"+sid+"/events", `{"events":[
		{"eventId":"cap","type":"capabilities","data":{"prompt":true,"resume":true}},
		{"eventId":"native","type":"native_session","data":{"nativeSessionId":"thread-1"}},
		{"eventId":"stop","type":"status","data":{"status":"interrupted","reason":"execution_interrupted"}}
	]}`, token, "", 200)
	firstHeartbeat := strings.Replace(strings.Replace(report, "test-instance", "replacement", 1), `"sessionMcp":true,`, "", 1)
	node.request("POST", base+"/heartbeat", firstHeartbeat, token, "", 200)
	open("claude", selected, 422)
	owner.account("/api/v1/sessions/"+sid+"/messages", `{"text":"continue"}`, 202)
	check(true)
	open("claude", "", 201)
	cmd := waitNodeCommand(t, node, base, token, "open")
	if _, ok := cmd["payload"].(map[string]any)["sessionMcpCount"]; ok {
		t.Fatal("selection leaked into another session")
	}
	node.request("GET", base+"/commands/"+cmd["id"].(string)+"/session-mcp", "", token, "", 404)
}
