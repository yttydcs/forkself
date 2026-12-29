package app

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"
)

func TestRuntimeHandoffHistoryPostgres(t *testing.T) {
	_, owner, node, base, token, project, open := setupWorkProject(t)
	source, _ := open("Source")
	post := func(id, events string) {
		t.Helper()
		node.request("POST", base+"/sessions/"+id+"/events", `{"events":[`+events+`]}`, token, "", 200)
	}
	post(source, `{"eventId":"q1","type":"user_message","text":"first task"},
		{"eventId":"a1","type":"assistant_message","text":"early answer"},
		{"eventId":"q2","type":"user_message","text":"second task"},
		{"eventId":"a2","type":"assistant_message","text":"chosen answer"}`)
	_, info := owner.request("GET", "/api/v1/sessions/"+source, "", "", "", 200)
	cutoff := info["lastSequence"].(float64)
	post(source, `{"eventId":"q3","type":"user_message","text":"later task"},
		{"eventId":"error3","type":"error","text":"later error"},
		{"eventId":"stop","type":"status","data":{"status":"closed"}}`)
	created := owner.account("/api/v1/sessions", fmt.Sprintf(`{"projectId":%q,"workspaceId":%q,"machineId":%q,
		"cwd":"/workspace","harnessId":"codex","title":"Next","handoffFromSessionId":%q,
		"handoffMode":"handoff","handoffUpToSequence":%.0f}`, project, info["workspaceId"], info["machineId"], source, cutoff), 201)
	target := created["id"].(string)
	cmd := waitNodeCommand(t, node, base, token, "open")
	secret := cmd["payload"].(map[string]any)["sessionToken"].(string)
	ack := func(cmd map[string]any) {
		t.Helper()
		node.request("POST", base+"/commands/"+cmd["id"].(string)+"/result", `{"ok":true}`, token, "", 200)
	}
	messages := "/api/v1/sessions/" + target + "/messages"
	if sent := owner.account(messages, `{"text":"Continue","queueIfBusy":true}`, 202); sent["queued"] != true {
		t.Fatal("the initial handoff prompt should wait for the new session to open")
	}
	ack(cmd)
	route := "/api/v1/runtime/sessions/" + source + "/read"
	read := func(query string) map[string]any {
		t.Helper()
		_, v := node.request("GET", route+query, "", secret, "", 200)
		raw, err := json.Marshal(v)
		require(t, err)
		meta := v["session"].(map[string]any)
		if strings.Contains(string(raw), "later") || meta["lastSequence"] != cutoff || meta["eventCount"] != cutoff {
			t.Fatal("source history passed the handoff cutoff", v)
		}
		return v
	}
	if v := read("?view=result"); v["totalTurns"] != 2.0 || v["latestTurn"].(map[string]any)["assistant"] != "chosen answer" {
		t.Fatal(v)
	}
	if v := read("?view=turns&from=1&to=1"); v["totalTurns"] != 2.0 || v["turns"].([]any)[0].(map[string]any)["assistant"] != "early answer" {
		t.Fatal(v)
	}
	if v := read("?full=true"); v["nextSequence"] != cutoff || v["truncated"] != false {
		t.Fatal(v)
	}
	node.request("GET", route+fmt.Sprintf("?view=events&to=%.0f", cutoff+1), "", secret, "", 400)
	_, waited := node.request("POST", "/api/v1/runtime/sessions/"+source+"/wait", `{"timeoutMs":0}`, secret, "", 200)
	if meta := waited["session"].(map[string]any); meta["lastSequence"] != cutoff || meta["error"] != nil {
		t.Fatal("waiting exposed live metadata from a later turn", meta)
	}
	_, live := owner.request("GET", route+"?view=result", "", "", "", 200)
	if live["totalTurns"] != 3.0 {
		t.Fatal("the owner lost access to the original conversation")
	}

	cmd = waitNodeCommand(t, node, base, token, "message")
	text := cmd["payload"].(map[string]any)["text"].(string)
	if !strings.Contains(text, "forkself session read "+source+" --view result") ||
		!strings.HasSuffix(text, "Continue") || strings.Contains(text, "answer") || strings.Contains(text, "later") {
		t.Fatal("expected a lookup hint without an automatic transcript", text)
	}
	ack(cmd)
	post(target, `{"eventId":"idle","type":"status","data":{"status":"idle"}}`)
	_, own := node.request("GET", "/api/v1/runtime/sessions/"+target+"/read?view=result", "", secret, "", 200)
	if own["latestTurn"].(map[string]any)["user"] != "Continue" {
		t.Fatal("private handoff prompt was stored in the user's transcript")
	}
	owner.account(messages, fmt.Sprintf(`{"text":"Check","references":[{"kind":"session","id":%q}]}`, source), 202)
	cmd = waitNodeCommand(t, node, base, token, "message")
	text = cmd["payload"].(map[string]any)["text"].(string)
	if !strings.Contains(text, "chosen answer") || strings.Contains(text, "later") || strings.Contains(text, "--view result") {
		t.Fatal("a session reference leaked later work or repeated the first-turn guide", text)
	}
	ack(cmd)
}
