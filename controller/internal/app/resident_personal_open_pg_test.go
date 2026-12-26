package app

import (
	"fmt"
	"strings"
	"testing"
)

func TestResidentPersonalOpenPayloadPG(t *testing.T) {
	app, owner, node, base, token, project, _ := setupWorkProject(t)
	machine := strings.TrimPrefix(base, "/api/v1/machines/")
	const roles = "/api/v1/resident-agents"
	open := func(sessionID, projectID string) {
		t.Helper()
		cmd := waitNodeCommand(t, node, base, token, "open")
		payload := cmd["payload"].(map[string]any)
		if cmd["sessionId"] != sessionID || payload["cwd"] != "/workspace" || payload["harnessId"] != "codex" {
			t.Fatal("unexpected resident open target")
		}
		// Node validates every present projectId, including null and empty strings.
		got, present := payload["projectId"]
		scope, scoped := payload["scopeCwd"]
		if projectID == "" {
			if present || scoped {
				t.Fatalf("personal resident sent projectId=%#v, scopeCwd=%#v", got, scope)
			}
			if model, ok := payload["modelId"]; (ok && model != "") || cmd["requireModel"] == true {
				t.Fatal("personal resident must allow the Harness default model")
			}
			if raw := payload["configOptions"]; raw != nil {
				if opts, ok := raw.(map[string]any); !ok || len(opts) != 0 {
					t.Fatal("unexpected native configuration for the default model")
				}
			}
		} else if got != projectID || scope != payload["cwd"] {
			t.Fatalf("project resident sent projectId=%#v, scopeCwd=%#v", got, scope)
		}
		node.request("POST", base+"/commands/"+cmd["id"].(string)+"/result", `{"ok":true}`, token, "", 200)
	}

	personal := owner.account(roles, fmt.Sprintf(`{"name":"Guardian","scope":"personal","roleKind":"healer","machineId":%q,"cwd":"/workspace","harnessId":"codex","openSession":true}`, machine), 201)
	role := roles + "/" + personal["agent"].(map[string]any)["id"].(string)
	first := personal["session"].(map[string]any)["id"].(string)
	open(first, "")
	reused := owner.account(role+"/ensure-session", "{}", 200)
	if reused["session"].(map[string]any)["id"] != first {
		t.Fatal("ensure did not reuse the open personal session")
	}
	var opens int
	require(t, app.state.QueryRow(t.Context(), "SELECT count(*) FROM aib_cp_commands WHERE session_id=$1 AND kind='open'", first).Scan(&opens))
	if opens != 1 {
		t.Fatalf("expected one open command, got %d", opens)
	}
	rolled := owner.account(role+"/rollover", `{"expectedEpoch":1}`, 200)
	second := rolled["session"].(map[string]any)["id"].(string)
	if second == first || rolled["previousSessionId"] != first {
		t.Fatal("rollover did not replace the personal session")
	}
	open(second, "")

	projectRole := func(cwd string) string {
		return fmt.Sprintf(`{"name":"Reviewer","scope":"project","projectId":%q,"machineId":%q,"cwd":%q,"harnessId":"codex","openSession":true}`, project, machine, cwd)
	}
	denied := owner.account(roles, projectRole("/workspace/subdir"), 403)
	if denied["error"].(map[string]any)["code"] != "PROJECT_DIRECTORY_DENIED" {
		t.Fatal("unbound project subdirectory did not fail workspace validation")
	}
	team := owner.account(roles, projectRole("/workspace"), 201)
	open(team["session"].(map[string]any)["id"].(string), project)
}
