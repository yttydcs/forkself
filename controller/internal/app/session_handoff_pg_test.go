package app

import (
	"fmt"
	"testing"
)

func TestProjectSessionHandoffWorkspacePG(t *testing.T) {
	_, owner, node, base, token, project, open := setupWorkProject(t)
	source, _ := open("Source")
	_, session := owner.request("GET", "/api/v1/sessions/"+source, "", "", "", 200)
	workspace := session["workspaceId"].(string)
	start := fmt.Sprintf(`{"projectId":%q,"machineId":%q,"harnessId":"codex","title":"Handoff","handoffFromSessionId":%q,`, project, session["machineId"], source)
	for _, target := range []string{
		`"cwd":"/workspace"}`,
		fmt.Sprintf(`"workspaceId":%q,"cwd":"/workspace/subdir"}`, workspace),
	} {
		denied := owner.account("/api/v1/sessions", start+target, 403)
		if denied["error"].(map[string]any)["code"] != "PROJECT_DIRECTORY_DENIED" {
			t.Fatal(denied)
		}
	}

	target := fmt.Sprintf(`"workspaceId":%q,"cwd":"/workspace"}`, workspace)
	created := owner.account("/api/v1/sessions", start+target, 201)
	if created["workspaceId"] != workspace || created["handoffFromSessionId"] != source {
		t.Fatal("handoff lost its source or workspace", created)
	}
	cmd := waitNodeCommand(t, node, base, token, "open")
	payload := cmd["payload"].(map[string]any)
	if cmd["sessionId"] != created["id"] || payload["projectId"] != project || payload["scopeCwd"] != "/workspace" || payload["cwd"] != payload["scopeCwd"] {
		t.Fatal("handoff opened outside the authorized workspace")
	}
	node.request("POST", base+"/commands/"+cmd["id"].(string)+"/result", `{"ok":true}`, token, "", 200)
}
