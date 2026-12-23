package app

import (
	"bytes"
	"crypto/sha256"
	"fmt"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/yttydcs/forkself/controller/internal/control/fleet"
)

func TestAppPostgresLiveNodeUpdate(t *testing.T) {
	t.Run("rejected by original Node", func(t *testing.T) { checkLiveNodeUpdate(t, false) })
	t.Run("accepted and restarted", func(t *testing.T) { checkLiveNodeUpdate(t, true) })
}

func checkLiveNodeUpdate(t *testing.T, restart bool) {
	a, owner, node, base, token, project, open := setupWorkProject(t)
	fixture := []byte("live update fixture")
	_, _, err := a.control.Fleet.PublishRelease(t.Context(), fleet.Release{Version: "dev-live"}, map[string]fleet.ArtifactInput{
		"linux/amd64": {Body: bytes.NewReader(fixture), SHA256: fmt.Sprintf("%x", sha256.Sum256(fixture))},
	})
	require(t, err)
	beat := func(instance, version string) {
		t.Helper()
		report := fmt.Sprintf(`{"controllerUrl":%q,"instanceId":%q,"os":"linux","arch":"amd64","version":%q,"capacity":3,
            "selfUpdate":true,"selfUpdateMode":"binary","aibRuntime":true,"workspaceRuntime":true,
            "roots":["/workspace"],"harnesses":[{"id":"codex","name":"Codex","protocol":"codex-app-server","available":true}]}`, owner.url, instance, version)
		node.request("POST", base+"/heartbeat", report, token, "", 200)
	}
	beat("test-instance", "1.0.0")
	id, oldToken := open("Live update")
	messages := "/api/v1/sessions/" + id + "/messages"
	events := base + "/sessions/" + id + "/events"
	result := func(command, body string) {
		t.Helper()
		node.request("POST", base+"/commands/"+command+"/result", body, token, "", 200)
	}
	enqueue := func(text string) {
		t.Helper()
		sent := owner.account(messages, fmt.Sprintf(`{"text":%q}`, text), 202)
		if sent["queued"] != true || sent["envelopeId"] == nil || sent["commandId"] != nil {
			t.Fatalf("expected an inbox entry while updating, got %v", sent)
		}
	}
	node.request("POST", events, `{"events":[
        {"eventId":"cap","type":"capabilities","data":{"prompt":true,"resume":true}},
        {"eventId":"native","type":"native_session","data":{"nativeSessionId":"original-thread"}}
    ]}`, token, "", 200)
	original := owner.account(messages, `{"text":"original instruction"}`, 202)["commandId"].(string)
	node.request("POST", events, `{"events":[{"eventId":"begin","type":"status","data":{"status":"running"}}]}`, token, "", 200)
	owner.account(base+"/update", `{"version":"dev-live"}`, 409)
	job := owner.account(base+"/update", `{"version":"dev-live","requireIdle":false}`, 202)["commandId"].(string)
	update := waitNodeCommand(t, node, base, token, "self_update")
	payload := update["payload"].(map[string]any)
	if update["id"] != job || update["resumeAfterUpdate"] != true || payload["requireIdle"] != true || payload["force"] != false {
		t.Fatal("busy updates must preserve the idle guard for legacy Nodes")
	}
	enqueue("queued during update")

	download, err := http.NewRequestWithContext(t.Context(), "GET", owner.url+base+"/node-releases/dev-live/binary/linux/amd64", nil)
	require(t, err)
	download.Header.Set("Authorization", "Bearer "+token)
	resp, err := http.DefaultClient.Do(download)
	require(t, err)
	data, err := io.ReadAll(resp.Body)
	resp.Body.Close()
	require(t, err)
	if resp.StatusCode != 200 || !bytes.Equal(data, fixture) {
		t.Fatalf("failed to download update, status=%d", resp.StatusCode)
	}

	checkCounts := func(wantOpen, wantMessage int) {
		t.Helper()
		var opens, messages int
		require(t, a.state.QueryRow(t.Context(), `SELECT count(*) FILTER (WHERE kind='open'),count(*) FILTER (WHERE kind='message')
            FROM aib_cp_commands WHERE session_id=$1`, id).Scan(&opens, &messages))
		if opens != wantOpen || messages != wantMessage {
			t.Fatalf("got %d opens and %d messages, want %d and %d", opens, messages, wantOpen, wantMessage)
		}
	}
	finish := func(command string) {
		t.Helper()
		if command != original {
			node.request("POST", events, fmt.Sprintf(`{"events":[{"eventId":%q,"type":"status","data":{"status":"running"}}]}`, "start-"+command), token, "", 200)
		}
		node.request("POST", events, fmt.Sprintf(`{"events":[{"eventId":%q,"type":"status","data":{"status":"idle"}}]}`, "done-"+command), token, "", 200)
		result(command, `{"ok":true}`)
	}
	expectMessage := func(text string) {
		t.Helper()
		next := waitNodeCommand(t, node, base, token, "message")
		if next["sessionId"] != id || next["payload"].(map[string]any)["text"] != text {
			t.Fatalf("expected %q on original session", text)
		}
		finish(next["id"].(string))
	}
	if !restart {
		// The original turn finishes while downloading. Even this idle
		// session must not receive another command until the update ends.
		finish(original)
		enqueue("queued during download")
		from, through := fleet.OnlineWindow(time.Now())
		ready, err := a.control.Sessions.ReadyInboxBatch(t.Context(), inboxPageSize, from, through)
		require(t, err)
		if len(ready) != 0 {
			t.Fatal("session became eligible during download")
		}
		checkCounts(1, 1)
		result(job, `{"ok":false,"error":"busy after download"}`)
		expectMessage("queued during update")
		expectMessage("queued during download")
		checkCounts(1, 3)
		return
	}

	result(job, `{"ok":true,"restarting":true,"version":"dev-live"}`)
	enqueue("queued during restart")
	checkCounts(1, 1)
	beat("replacement", "dev-live")
	resume := waitNodeCommand(t, node, base, token, "open")
	payload = resume["payload"].(map[string]any)
	fresh, _ := payload["sessionToken"].(string)
	if resume["sessionId"] != id || payload["resumeSessionId"] != "original-thread" || payload["projectId"] != project || payload["suppressReplay"] != true || fresh == "" || fresh == oldToken {
		t.Fatal("expected the original project session to resume with a fresh token")
	}
	checkCounts(2, 1)
	result(resume["id"].(string), `{"ok":true}`)
	beat("replacement", "dev-live")
	recovery := waitNodeCommand(t, node, base, token, "message")
	text := recovery["payload"].(map[string]any)["text"].(string)
	if recovery["sessionId"] != id || !strings.Contains(text, "Node 已更新") || strings.Contains(text, "original instruction") || strings.Contains(text, "queued during") {
		t.Fatalf("expected a separate update notification first, got %q", text)
	}
	finish(recovery["id"].(string))
	expectMessage("queued during update")
	expectMessage("queued during restart")
	checkCounts(2, 4)
}
