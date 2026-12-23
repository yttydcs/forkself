package app

import (
	"fmt"
	"strings"
	"testing"
)

func TestDelegatedSessionWatchWakePG(t *testing.T) {
	app, _, node, base, token, _, open := setupWorkProject(t)
	parent, caller := open("Parent")
	_, result := node.request("POST", "/api/v1/runtime/sessions/start", `{"title":"Child","harnessId":"codex","prompt":"Investigate"}`, caller, "81253f07-1c7f-486c-a5f3-08b276df2b5a", 201)
	child := result["session"].(map[string]any)["id"].(string)
	if result["watching"] != true {
		t.Fatal("start did not register a watch")
	}
	post := func(id, body string) {
		t.Helper()
		node.request("POST", base+"/sessions/"+id+"/events", `{"events":[`+body+`]}`, token, "", 200)
	}
	ack := func(id, kind string) map[string]any {
		t.Helper()
		cmd := waitNodeCommand(t, node, base, token, kind)
		if cmd["sessionId"] != id {
			t.Fatalf("unexpected %s recipient %v, want %s", kind, cmd["sessionId"], id)
		}
		node.request("POST", base+"/commands/"+cmd["id"].(string)+"/result", `{"ok":true}`, token, "", 200)
		return cmd["payload"].(map[string]any)
	}
	check := func(wantWatches, wantMessages int) {
		t.Helper()
		require(t, app.messageStore.FlushOutbox(t.Context()))
		var watches, messages int
		require(t, app.state.QueryRow(t.Context(), `SELECT
			(SELECT count(*) FROM aib_cp_session_watches WHERE session_id=$1 AND watcher_session_id=$2),
			(SELECT count(*) FROM aib_cp_session_receipts WHERE session_id=$2 AND kind='inbox')`, child, parent).Scan(&watches, &messages))
		if watches != wantWatches || messages != wantMessages {
			t.Fatalf("got %d watches and %d notices, want %d and %d", watches, messages, wantWatches, wantMessages)
		}
	}
	post(child, `{"eventId":"cap","type":"capabilities","data":{"prompt":true,"permissions":true}},{"eventId":"ready","type":"status","data":{"status":"idle"}}`)
	ack(child, "open")
	check(1, 0)
	ack(child, "message")
	post(child, `{"eventId":"begin","type":"status","data":{"status":"running"}}`)
	for _, id := range []string{"request", "duplicate"} {
		post(child, fmt.Sprintf(`{"eventId":%q,"type":"permission_request","data":{"requestId":"tool","title":"Sensitive tool","options":[{"id":"always","name":"Always","kind":"allow_always"}]}}`, id))
		check(1, 1)
	}
	path := "/api/v1/runtime/sessions/" + child
	node.request("POST", path+"/answer", `{"requestId":"tool","optionId":"always"}`, caller, "81253f07-1c7f-486c-a5f3-08b276df2b5b", 403)
	notice := ack(parent, "message")
	if notice["controllerMessage"] != true || !strings.Contains(notice["text"].(string), child) || strings.Contains(notice["text"].(string), "Sensitive tool") {
		t.Fatal("permission notification must identify the session without exposing the tool request")
	}
	post(parent, `{"eventId":"p-start","type":"status","data":{"status":"running"}},{"eventId":"p-end","type":"status","data":{"status":"idle"}}`)
	post(child, `{"eventId":"answer","type":"permission_resolved","data":{"requestId":"tool","optionId":"always"}},{"eventId":"done","type":"assistant_message","text":"Conclusion"},{"eventId":"finish","type":"status","data":{"status":"idle"}}`)
	post(child, `{"eventId":"finish","type":"status","data":{"status":"idle"}}`)
	check(0, 2)
	reply := ack(parent, "message")
	if reply["controllerMessage"] != true || !strings.Contains(reply["text"].(string), "forkself session read "+child+" --view result") {
		t.Fatal("parent did not receive the child's result reference")
	}
	_, watched := node.request("POST", path+"/watch", `{}`, caller, "81253f07-1c7f-486c-a5f3-08b276df2b5c", 200)
	if watched["state"] != "already_idle" || watched["watching"] != false {
		t.Fatal("registering after completion should return the current outcome")
	}
	check(0, 2)
	var notices int
	require(t, app.state.QueryRow(t.Context(), `SELECT count(*) FROM aib_cp_session_events
		WHERE session_id=$1 AND event_json#>>'{data,source}'='session_watch' AND event_json#>>'{data,notification}'='true'`, parent).Scan(&notices))
	if notices != 2 {
		t.Fatalf("got %d platform notifications", notices)
	}
}

func TestDelegatedSessionWatchStartupFailurePG(t *testing.T) {
	app, _, node, base, token, _, open := setupWorkProject(t)
	parent, caller := open("Parent")
	_, result := node.request("POST", "/api/v1/runtime/sessions/start", `{"title":"Child","harnessId":"codex","prompt":"Investigate"}`, caller, "81253f07-1c7f-486c-a5f3-08b276df2b5a", 201)
	child := result["session"].(map[string]any)["id"].(string)
	cmd := waitNodeCommand(t, node, base, token, "open")
	node.request("POST", base+"/commands/"+cmd["id"].(string)+"/result", `{"ok":false,"error":"Harness unavailable"}`, token, "", 200)
	require(t, app.messageStore.FlushOutbox(t.Context()))
	reply := waitNodeCommand(t, node, base, token, "message")
	text := reply["payload"].(map[string]any)["text"].(string)
	if reply["sessionId"] != parent || !strings.Contains(text, child) || !strings.Contains(text, "error") {
		t.Fatal("no notification for failed open")
	}
}
