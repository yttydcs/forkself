package app

import (
	"fmt"
	"strings"
	"testing"
)

func TestNativeBranchPG(t *testing.T) {
	_, owner, node, base, token, project, open := setupWorkProject(t)
	source, _ := open("Source")
	_, session := owner.request("GET", "/api/v1/sessions/"+source, "", "", "", 200)
	report := fmt.Sprintf(`{"controllerUrl":%q,"instanceId":"test-instance","os":"linux","arch":"amd64","version":"1.0.0","capacity":8,"aibRuntime":true,"nativeFork":true,"roots":["/workspace"],"harnesses":[{"id":"codex","protocol":"codex-app-server","name":"Codex","available":true}]}`, owner.url)
	node.request("POST", base+"/heartbeat", report, token, "", 200)
	path := base + "/sessions/" + source + "/events"
	post := func(events string) {
		t.Helper()
		node.request("POST", path, `{"events":[`+events+`]}`, token, "", 200)
	}
	post(`{"eventId":"thread","type":"native_session","data":{"nativeSessionId":"native-A"}},
 {"eventId":"caps","type":"capabilities","data":{"fork":true,"forkAt":true,"prompt":true,"resume":true}},
 {"eventId":"first","type":"assistant_message","text":"A","data":{"forkAnchor":"turn-A"}},
 {"eventId":"old","type":"assistant_message","text":"old reply"},
 {"eventId":"second","type":"assistant_message","text":"B","data":{"forkAnchor":"turn-B"}}`)
	spec := fmt.Sprintf(`{"machineId":%q,"harnessId":"codex","workspaceId":%q,"cwd":"/workspace","projectId":%q,"handoffFromSessionId":%q,"handoffMode":"branch",`,
		session["machineId"], session["workspaceId"], project, source)
	const endpoint = "/api/v1/sessions"
	for _, seq := range []int{2, 4} {
		bad := owner.account(endpoint, spec+fmt.Sprintf(`"handoffUpToSequence":%d}`, seq), 409)
		if bad["error"].(map[string]any)["code"] != "FORK_POINT_UNAVAILABLE" {
			t.Fatal(bad)
		}
	}
	for _, input := range []string{
		spec + `"resumeSessionId":"other"}`,
		spec + `"handoffUpToSequence":6}`,
		spec + `"worktree":true}`,
		strings.Replace(spec, `"codex"`, `"pi"`, 1) + `"handoffUpToSequence":3}`,
		spec + `"nativeFork":{"nativeSessionId":"other"}}`,
	} {
		owner.account(endpoint, input, 400)
	}
	branch := func(seq, want int, anchor string) (string, string) {
		t.Helper()
		created := owner.account(endpoint, spec+fmt.Sprintf(`"handoffUpToSequence":%d}`, seq), 201)
		if created["nativeBranch"] != true || created["handoffUpToSequence"] != float64(want) || created["handoffFromSessionId"] != source {
			t.Fatal("wrong branch identity or cutoff", created)
		}
		cmd := waitNodeCommand(t, node, base, token, "open")
		body := cmd["payload"].(map[string]any)
		fork := body["nativeFork"].(map[string]any)
		if cmd["sessionId"] != created["id"] || fork["sourceSessionId"] != source || fork["nativeSessionId"] != "native-A" ||
			body["resumeSessionId"] != nil || body["createDirectory"] != nil || body["worktree"] != nil ||
			anchor != "" && fork["anchor"] != anchor || anchor == "" && fork["anchor"] != nil {
			t.Fatal("incorrect native fork", fork)
		}
		return base + "/commands/" + cmd["id"].(string) + "/result", created["id"].(string)
	}
	ack, child := branch(3, 3, "turn-A")
	node.request("POST", base+"/sessions/"+child+"/events", `{"events":[
		{"eventId":"child","type":"native_session","data":{"nativeSessionId":"native-child"}},
		{"eventId":"caps","type":"capabilities","data":{"fork":true,"forkAt":true,"prompt":true,"resume":true}}]}`, token, "", 200)
	node.request("POST", ack, `{"ok":true}`, token, "", 200)
	node.request("POST", base+"/sessions/"+child+"/events", `{"events":[
		{"eventId":"stop","type":"status","data":{"status":"closed"}}]}`, token, "", 200)
	owner.account(endpoint+"/"+child+"/messages", `{"text":"continue the same branch"}`, 202)
	reopen := waitNodeCommand(t, node, base, token, "open")
	body := reopen["payload"].(map[string]any)
	if body["resumeSessionId"] != "native-child" || body["nativeFork"] != nil {
		t.Fatal("resuming a branch would fork again or return to its parent")
	}
	node.request("POST", base+"/commands/"+reopen["id"].(string)+"/result", `{"ok":false,"error":"offline"}`, token, "", 200)
	post(`{"eventId":"caps2","type":"capabilities","data":{"fork":true,"prompt":true,"resume":true}}`)
	owner.account(endpoint, spec+`"handoffUpToSequence":3}`, 409)
	ack, _ = branch(0, 6, "")
	queued := owner.account(endpoint+"/"+source+"/messages", `{"text":"continue after the snapshot"}`, 202)
	if queued["queued"] != true {
		t.Fatal("source advanced before unanchored native fork finished")
	}
	node.request("POST", ack, `{"ok":false,"error":"fork failed"}`, token, "", 200)
	message := waitNodeCommand(t, node, base, token, "message")
	if message["sessionId"] != source || message["payload"].(map[string]any)["text"] != "continue after the snapshot" {
		t.Fatal("original message was not released after failure")
	}
	owner.account(endpoint, spec+`"handoffUpToSequence":0}`, 409)
}
