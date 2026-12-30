package app

import (
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/yttydcs/forkself/controller/internal/control/fleet"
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

func TestDelegatedSessionWatchAutoSteerPG(t *testing.T) {
	ctx := t.Context()
	app, owner, node, base, token, _, open := setupWorkProject(t)
	parent, caller := open("SteerableParent")
	// Stop background workers so we can drive gather windows and rejection fallback deterministically.
	app.cancel()
	app.workers.Wait()

	post := func(id, body string) {
		t.Helper()
		node.request("POST", base+"/sessions/"+id+"/events", `{"events":[`+body+`]}`, token, "", 200)
	}
	ack := func(cmdID, body string) {
		t.Helper()
		node.request("POST", base+"/commands/"+cmdID+"/result", body, token, "", 200)
	}

	// Put parent into an active running Codex turn with native steer capability.
	post(parent, `{"eventId":"p-cap","type":"capabilities","data":{"prompt":true,"interrupt":true,"steer":true}},{"eventId":"p-run","type":"status","data":{"status":"running"}}`)

	startChild := func(idx int) string {
		t.Helper()
		_, res := node.request("POST", "/api/v1/runtime/sessions/start",
			fmt.Sprintf(`{"title":"Child-%d","harnessId":"codex","prompt":"Subtask %d"}`, idx, idx),
			caller, fmt.Sprintf("91253f07-1c7f-486c-a5f3-08b276df2b%02d", idx), 201)
		cid := res["session"].(map[string]any)["id"].(string)
		post(cid, `{"eventId":"cap","type":"capabilities","data":{"prompt":true}},{"eventId":"ready","type":"status","data":{"status":"idle"}}`)
		openCmd := waitNodeCommand(t, node, base, token, "open")
		ack(openCmd["id"].(string), `{"ok":true}`)
		_, err := app.deliverInbox(ctx, nil, cid, time.Now().UTC().Add(5*time.Second))
		require(t, err)
		msgCmd := waitNodeCommand(t, node, base, token, "message")
		ack(msgCmd["id"].(string), `{"ok":true}`)
		post(cid, `{"eventId":"run","type":"status","data":{"status":"running"}},{"eventId":"ans","type":"assistant_message","text":"Done"},{"eventId":"fin","type":"status","data":{"status":"idle"}}`)
		require(t, app.messageStore.FlushOutbox(ctx))
		return cid
	}

	child1 := startChild(1)
	child2 := startChild(2)

	_, inboxSnap := owner.request("GET", "/api/v1/sessions/"+parent+"/inbox", "", "", "", 200)
	items := inboxSnap["items"].([]any)
	if len(items) != 2 || items[0].(map[string]any)["scheduledOnly"] == true {
		t.Fatalf("expected 2 steerable session_watch notifications, got %+v", items)
	}

	// ReadyInboxSessions includes the running steerable parent.
	from, through := fleet.OnlineWindow(time.Now().UTC())
	ready, err := app.control.Sessions.ReadyInboxSessions(ctx, 32, from, through)
	require(t, err)
	if !slices.Contains(ready, parent) {
		t.Fatalf("running steerable parent %s missing from ReadyInboxSessions: %v", parent, ready)
	}

	// Dispatch past the 2s gather window: both notices batch into a single native "steer" command.
	_, err = app.deliverInbox(ctx, nil, parent, time.Now().UTC().Add(3*time.Second))
	require(t, err)
	steerCmd := waitNodeCommand(t, node, base, token, "steer")
	steerText := steerCmd["payload"].(map[string]any)["text"].(string)
	if steerCmd["sessionId"] != parent || !strings.Contains(steerText, child1) || !strings.Contains(steerText, child2) {
		t.Fatalf("expected batched steer command for %s and %s, got %+v", child1, child2, steerCmd)
	}

	// Simulate a transient Node rejection (e.g. restarting for update): notices return to inbox and do not spin-retry in the same turn.
	ack(steerCmd["id"].(string), `{"ok":false,"error":"Node is restarting for an update"}`)
	readyAfterReject, err := app.control.Sessions.ReadyInboxSessions(ctx, 32, from, through)
	require(t, err)
	if slices.Contains(readyAfterReject, parent) {
		t.Fatal("rejected auto-steer must not spin-retry in the same turn")
	}

	// Once parent finishes its running turn and becomes idle, the preserved notices deliver via normal "message".
	post(parent, `{"eventId":"p-idle","type":"status","data":{"status":"idle"}}`)
	_, err = app.deliverInbox(ctx, nil, parent, time.Now().UTC().Add(4*time.Second))
	require(t, err)
	fallbackMsg := waitNodeCommand(t, node, base, token, "message")
	fallbackText := fallbackMsg["payload"].(map[string]any)["text"].(string)
	if fallbackMsg["sessionId"] != parent || !strings.Contains(fallbackText, child1) || !strings.Contains(fallbackText, child2) {
		t.Fatalf("expected preserved batch on idle fallback, got %+v", fallbackMsg)
	}
	ack(fallbackMsg["id"].(string), `{"ok":true}`)

	var remaining int
	require(t, app.state.QueryRow(ctx, `SELECT count(*) FROM aib_cp_session_inbox WHERE session_id=$1`, parent).Scan(&remaining))
	if remaining != 0 {
		t.Fatalf("expected empty inbox after fallback ACK, got %d", remaining)
	}

	// Release child1's slot on the 3-slot test Node before delegating child3.
	post(child1, `{"eventId":"c1-close","type":"status","data":{"status":"closed"}}`)
	// Non-steerable running parent stays untouched automatically (no forced interrupt), while allowing manual user steer.
	post(parent, `{"eventId":"p-nosteer","type":"capabilities","data":{"prompt":true,"interrupt":true,"steer":false}},{"eventId":"p-run2","type":"status","data":{"status":"running"}}`)
	_ = startChild(3)
	readyNonSteer, err := app.control.Sessions.ReadyInboxSessions(ctx, 32, from, through)
	require(t, err)
	if slices.Contains(readyNonSteer, parent) {
		t.Fatal("non-steerable running parent must not auto-steer or auto-interrupt")
	}
	_, inboxSnap2 := owner.request("GET", "/api/v1/sessions/"+parent+"/inbox", "", "", "", 200)
	env3 := inboxSnap2["items"].([]any)[0].(map[string]any)["id"].(string)
	manualOut := owner.account("/api/v1/sessions/"+parent+"/inbox/"+env3+"/steer", "{}", 200)
	if manualOut["mode"] != "interrupt_and_send" {
		t.Fatalf("expected manual interrupt_and_send fallback for session_watch, got %+v", manualOut)
	}
}
