package app

import (
	"fmt"
	"strings"
	"testing"
	"time"
)

func TestRuntimeSessionSenderPG(t *testing.T) {
	ctx := t.Context()
	app, owner, node, base, token, _, open := setupWorkProject(t)
	lead, leadToken := open("Owner")
	reviewer, reviewerToken := open("Reviewer")
	target, _ := open("Artist")
	// Drive the inbox explicitly so adjacent messages are queued together.
	app.cancel()
	app.workers.Wait()
	sendPath := "/api/v1/runtime/sessions/" + target + "/send"
	inbox := "/api/v1/sessions/" + target + "/inbox"
	events := base + "/sessions/" + target + "/events"
	send := func(secret, text string, key int) string {
		t.Helper()
		_, result := node.request("POST", sendPath, fmt.Sprintf(`{"message":%q}`, text), secret, fmt.Sprintf("52fcc186-a168-40e2-8b08-%012d", key), 202)
		return result["envelopeId"].(string)
	}
	owner.account(sendPath, fmt.Sprintf(`{"message":"forged","senderSessionId":%q}`, lead), 400)
	node.request("POST", events, fmt.Sprintf(`{"events":[{"eventId":"fake","type":"user_message","data":{"source":"runtime","senderSessionId":%q}}]}`, lead), token, "", 400)
	first := send(leadToken, "Check the assets", 1)
	if replay := send(leadToken, "Check the assets", 1); replay != first {
		t.Fatal("runtime replay did not return the same envelope")
	}
	second := send(reviewerToken, "Check the assets", 1)
	human := owner.account(sendPath, `{"message":"Check the assets"}`, 202)["envelopeId"].(string)
	last := send(leadToken, "Follow up", 2)
	_, queued := owner.request("GET", inbox, "", "", "", 200)
	items := queued["items"].([]any)
	if len(items) != 4 || items[0].(map[string]any)["senderSessionId"] != lead || items[1].(map[string]any)["senderSessionId"] != reviewer || items[2].(map[string]any)["senderSessionId"] != nil {
		t.Fatal("wrong sender identity or duplicate inbox entry")
	}
	deliver := func(ids ...string) {
		t.Helper()
		_, err := app.control.Sessions.DeliverInbox(ctx, target, ids, time.Now(), nil, nil)
		require(t, err)
	}
	check := func(kind, text, sender, envelope string) {
		t.Helper()
		command := waitNodeCommand(t, node, base, token, kind)
		payload := command["payload"].(map[string]any)
		if command["sessionId"] != target || payload["text"] != text || payload["controllerMessage"] != true || len(payload) != 2 {
			t.Fatalf("wrong %s payload or leaked sender metadata", kind)
		}
		var matches int
		require(t, app.state.QueryRow(ctx, `SELECT count(*) FROM aib_cp_session_events WHERE session_id=$1 AND event_json->>'type'='user_message'
 AND event_json->>'text'=$2 AND event_json->'data' = jsonb_build_object('source','runtime','senderSessionId',$3::text,'envelopeId',$4::text)
 || CASE WHEN $5::boolean THEN '{"steered":true}'::jsonb ELSE '{}'::jsonb END`, target, text, sender, envelope, kind == "steer").Scan(&matches))
		if matches != 1 {
			t.Fatalf("expected one attributed %s event, got %d", kind, matches)
		}
		node.request("POST", base+"/commands/"+command["id"].(string)+"/result", `{"ok":true}`, token, "", 200)
	}
	deliver(first, second, human, last)
	check("message", "Check the assets", lead, first)
	node.request("POST", events, `{"events":[{"eventId":"begin","type":"status","data":{"status":"running"}},
 {"eventId":"caps","type":"capabilities","data":{"steer":true}}]}`, token, "", 200)
	owner.account(inbox+"/"+second+"/steer", "{}", 200)
	check("steer", "Check the assets", reviewer, second)
	extra := send(leadToken, "One more detail", 3)
	_, stillQueued := owner.request("GET", inbox, "", "", "", 200)
	if len(stillQueued["items"].([]any)) != 3 {
		t.Fatal("an incoming message bypassed the queue")
	}
	node.request("POST", events, `{"events":[{"eventId":"end","type":"status","data":{"status":"idle"}}]}`, token, "", 200)
	deliver(human, last)
	manual := waitNodeCommand(t, node, base, token, "message")
	payload := manual["payload"].(map[string]any)
	if payload["text"] != "Check the assets" || len(payload) != 1 {
		t.Fatal("a human runtime send was mislabeled or merged")
	}
	node.request("POST", base+"/commands/"+manual["id"].(string)+"/result", `{"ok":true}`, token, "", 200)
	node.request("POST", events, `{"events":[{"eventId":"done","type":"status","data":{"status":"idle"}}]}`, token, "", 200)
	deliver(last, extra)
	combined := waitNodeCommand(t, node, base, token, "message")
	payload = combined["payload"].(map[string]any)
	prompt := payload["text"].(string)
	if !strings.Contains(prompt, "Follow up") || !strings.Contains(prompt, "One more detail") || strings.Contains(prompt, lead) || strings.Contains(prompt, extra) || payload["controllerMessage"] != true {
		t.Fatal("merged messages lost text or leaked private identities")
	}
	var count int
	require(t, app.state.QueryRow(ctx, `SELECT count(*) FROM aib_cp_session_events WHERE session_id=$1 AND event_json#>>'{data,senderSessionId}'=$2 AND event_json#>>'{data,envelopeId}' IN ($3,$4)`, target, lead, last, extra).Scan(&count))
	if count != 2 {
		t.Fatal("missing original sender events", count)
	}
	require(t, app.state.QueryRow(ctx, `SELECT count(*) FROM aib_cp_session_inbox WHERE session_id=$1 AND command_id=$2`, target, combined["id"]).Scan(&count))
	if count != 2 {
		t.Fatal("expected one command bound to both envelopes", count)
	}
	node.request("POST", base+"/commands/"+combined["id"].(string)+"/result", `{"ok":true}`, token, "", 200)
	require(t, app.state.QueryRow(ctx, `SELECT count(*) FROM aib_cp_session_inbox WHERE session_id=$1`, target).Scan(&count))
	if count != 0 {
		t.Fatal("remaining envelopes after ACK", count)
	}
}
