package app

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/yttydcs/forkself/controller/internal/testkit"
)

func TestAppPostgresRuntimeCheckout(t *testing.T) {
	_, owner := serveApp(t, appTestConfig(t, testkit.Postgres(t)))
	owner.signIn("bootstrap", "runtime-checkout@example.test", "")
	node, machine, token := extensionNode(t, owner)
	base := "/api/v1/machines/" + machine
	const remote = "https://repo.example.test/org/source.git"
	project := owner.account("/api/v1/projects", fmt.Sprintf(`{"name":"Manual checkout","repoManifest":{"primaryRemoteUrl":%q,"defaultBranch":"main"},"initialLocations":[{"machineId":%q,"cwd":"/workspace","mode":"attached"}]}`, remote, machine), 201)["id"].(string)
	_, list := owner.request("GET", "/api/v1/workspaces?projectId="+project, "", "", "", 200)
	workspace := list["workspaces"].([]any)[0].(map[string]any)["id"].(string)
	owner.account("/api/v1/sessions", fmt.Sprintf(`{"projectId":%q,"workspaceId":%q,"machineId":%q,"harnessId":"codex","cwd":"/workspace","title":"Checkout"}`, project, workspace, machine), 201)
	open := waitNodeCommand(t, node, base, token, "open")
	payload := open["payload"].(map[string]any)
	if payload["repoManifest"] != nil {
		t.Fatal("session open must not implicitly clone project repositories")
	}
	runtimeToken := payload["sessionToken"].(string)
	node.request("POST", base+"/commands/"+open["id"].(string)+"/result", `{"ok":true}`, token, "", 200)
	const endpoint = "/api/v1/runtime/workspace/checkout"
	node.request("POST", endpoint, `{"cwd":"/workspace/other"}`, runtimeToken, "b4f853bb-f441-45f7-8830-ca4128d78901", 400)
	checkout := func(key, result string, want int) {
		t.Helper()
		ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
		defer cancel()
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, node.url+endpoint, strings.NewReader("{}"))
		require(t, err)
		req.Header.Set("Authorization", "Bearer "+runtimeToken)
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Idempotency-Key", key)
		type response struct {
			r   *http.Response
			err error
		}
		done := make(chan response, 1)
		go func() {
			resp, err := http.DefaultClient.Do(req)
			done <- response{resp, err}
		}()
		c := waitNodeCommand(t, node, base, token, "workspace_prepare")
		body := c["payload"].(map[string]any)
		if body["explicitCheckout"] != true || body["repoManifest"].(map[string]any)["primaryRemoteUrl"] != remote || body["workspace"].(map[string]any)["id"] != workspace {
			t.Fatal("checkout did not use the current workspace and configured manifest")
		}
		node.request("POST", base+"/commands/"+c["id"].(string)+"/result", result, token, "", 200)
		resp := <-done
		require(t, resp.err)
		defer resp.r.Body.Close()
		var data map[string]any
		require(t, json.NewDecoder(resp.r.Body).Decode(&data))
		if resp.r.StatusCode != want {
			t.Fatalf("checkout status %d want %d: %v", resp.r.StatusCode, want, data)
		}
		if want == 200 && data["workspace"].(map[string]any)["hasGit"] != true {
			t.Fatal("checkout returned stale workspace metadata")
		}
	}
	checkout("b4f853bb-f441-45f7-8830-ca4128d78902", `{"ok":false,"error":"workspace not empty"}`, 409)
	node.request("GET", "/api/v1/runtime/workspace", "", runtimeToken, "", 200)
	checkout("b4f853bb-f441-45f7-8830-ca4128d78903", fmt.Sprintf(`{"ok":true,"workspaceResult":{"id":%q,"kind":"main","path":"/workspace","hasGit":true,"repos":[{"relPath":".","branch":"main"}]}}`, workspace), 200)
	node.request("POST", endpoint, "{}", runtimeToken, "b4f853bb-f441-45f7-8830-ca4128d78903", 200)
	node.request("POST", endpoint, "{}", runtimeToken, "b4f853bb-f441-45f7-8830-ca4128d78904", 409)
}
