package app

import (
	"fmt"
	"reflect"
	"testing"
)

const rejectedHibernateDelivery = `{"ok":false,"error":"session is not owned by this Node instance; resume native history in a new supported session"}`

func checkHibernateSettled(t *testing.T, app *App, id, wantCommands string, wantUsers, wantFailures int) {
	t.Helper()
	var status, commands string
	var recovering bool
	var queued, users, failures, errorEvents int
	require(t, app.state.QueryRow(t.Context(), `SELECT s.status, (s.meta->>'recoveryAttempt')::boolean,
		(SELECT string_agg(kind,',' ORDER BY ord) FROM aib_cp_commands WHERE session_id=$1),
		(SELECT count(*) FROM aib_cp_session_inbox WHERE session_id=$1),
		count(*) FILTER (WHERE event_json->>'type'='user_message'),
		count(*) FILTER (WHERE event_json#>>'{data,turnFailed}'='true'),
		count(*) FILTER (WHERE event_json->>'type'='error')
		FROM aib_cp_sessions s JOIN aib_cp_session_events e ON e.session_id=s.id
		WHERE s.id=$1 GROUP BY s.id`, id).Scan(&status, &recovering, &commands, &queued, &users, &failures, &errorEvents))
	if status != "idle" || recovering || commands != wantCommands || queued != 0 ||
		users != wantUsers || failures != wantFailures || wantFailures == 0 && errorEvents != 0 {
		t.Fatalf("status=%s recovering=%t commands=%s inbox=%d user messages=%d failures=%d errors=%d",
			status, recovering, commands, queued, users, failures, errorEvents)
	}
}

func TestAppPostgresSessionHibernateRace(t *testing.T) {
	const sleep = `{"eventId":"sleep","type":"status","data":{"status":"idle","hibernated":true}}`
	for _, tc := range []struct {
		name        string
		lateSleep   bool
		started     bool
		uncertain   bool
		rejectAgain bool
	}{
		{name: "retry succeeds"},
		{name: "hibernation arrives during reopen", lateSleep: true},
		{name: "retry rejected", rejectAgain: true},
		{name: "already started", started: true},
		{name: "other failure preserves sleep without replay", uncertain: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			app, owner, node, base, token, project, open := setupWorkProject(t)
			id, previousToken := open("Hibernation during delivery")
			path := "/api/v1/sessions/" + id + "/messages"
			events := func(body string) {
				t.Helper()
				node.request("POST", base+"/sessions/"+id+"/events", `{"events":[`+body+`]}`, token, "", 200)
			}
			ack := func(cmd map[string]any, body string) {
				t.Helper()
				node.request("POST", base+"/commands/"+cmd["id"].(string)+"/result", body, token, "", 200)
			}
			resume := func() map[string]any {
				t.Helper()
				cmd := waitNodeCommand(t, node, base, token, "open")
				payload := cmd["payload"].(map[string]any)
				fresh, _ := payload["sessionToken"].(string)
				if cmd["sessionId"] != id || payload["resumeSessionId"] != "original-thread" || payload["suppressReplay"] != true ||
					payload["projectId"] != project || fresh == "" || fresh == previousToken {
					t.Fatal("expected the original project thread with a fresh runtime credential")
				}
				previousToken = fresh
				if tc.lateSleep {
					events(sleep)
					var opening bool
					require(t, app.state.QueryRow(t.Context(), `SELECT EXISTS (
						SELECT FROM aib_cp_sessions s JOIN aib_cp_commands c ON c.session_id=s.id
						WHERE s.id=$1 AND c.id=$2 AND c.session_epoch=s.execution_epoch AND c.kind='open'
						  AND NOT c.retired AND c.result IS NULL AND s.status='opening'
						  AND s.meta @> '{"hibernated":false,"recoveryAttempt":true}')`, id, cmd["id"]).Scan(&opening))
					if !opening {
						t.Fatal("a late hibernation event superseded the pending recovery open")
					}
				}
				var pending int
				require(t, app.state.QueryRow(t.Context(), `SELECT count(*) FROM aib_cp_commands
					WHERE session_id=$1 AND kind='message' AND result IS NULL AND NOT retired`, id).Scan(&pending))
				if pending != 0 {
					t.Fatal("message dispatched before the native session reopened")
				}
				ack(cmd, `{"ok":true}`)
				return waitNodeCommand(t, node, base, token, "message")
			}
			events(`{"eventId":"caps","type":"capabilities","data":{"prompt":true,"resume":true}},
				{"eventId":"native","type":"native_session","data":{"nativeSessionId":"original-thread"}}`)
			asset := owner.account("/api/v1/assets", fmt.Sprintf(`{"name":"notes.txt","projectId":%q,"sessionId":%q,"contentBase64":"bm90ZXM="}`, project, id), 201)["asset"].(map[string]any)["id"].(string)
			body := fmt.Sprintf(`{"text":"Review the notes","modelId":"selected","configOptions":{"effort":"high"},
				"attachments":[{"assetId":%q}],"references":[{"kind":"file","id":"README.md"}]}`, asset)
			sent := owner.account(path, body, 202)
			first := waitNodeCommand(t, node, base, token, "message")
			if sent["commandId"] != first["id"] || first["payload"].(map[string]any)["modelId"] != "selected" {
				t.Fatal("expected a direct message with the selected model")
			}
			if tc.started {
				events(`{"eventId":"started","type":"status","data":{"status":"running"}}`)
			}
			if !tc.lateSleep {
				events(sleep)
			}
			if tc.uncertain {
				ack(first, `{"ok":false,"error":"upstream timed out; outcome is unknown"}`)
				checkHibernateSettled(t, app, id, "open,message", 1, 1)
				var sleeping bool
				require(t, app.state.QueryRow(t.Context(), `SELECT meta @> '{"hibernated":true}'
					AND NOT EXISTS (SELECT FROM aib_cp_commands WHERE session_id=$1 AND record?'webDelivery')
					FROM aib_cp_sessions WHERE id=$1`, id).Scan(&sleeping))
				if !sleeping {
					t.Fatal("lost the sleep observation or kept settled delivery input")
				}
				return
			}
			ack(first, rejectedHibernateDelivery)
			if tc.started {
				ack(first, rejectedHibernateDelivery)
				checkHibernateSettled(t, app, id, "open,message", 1, 1)
				return
			}

			retry := resume()
			// The old ACK is now stale. The HTTP endpoint accepts it without changing the new execution.
			ack(first, rejectedHibernateDelivery)
			if retry["sessionId"] != id || retry["id"] == first["id"] || !reflect.DeepEqual(retry["payload"], first["payload"]) {
				t.Fatal("retry must use a new command with the entire original message payload")
			}
			download := owner.url + "/api/v1/node/commands/" + retry["id"].(string) + "/attachments/" + asset
			if string(binaryNodeRequest(t, "GET", download, token, nil, 200)) != "notes" {
				t.Fatal("the retried command lost access to its attachment")
			}
			if tc.rejectAgain {
				ack(retry, rejectedHibernateDelivery)
				checkHibernateSettled(t, app, id, "open,message,open,message", 1, 1)
				next := owner.account(path, `{"text":"New instruction"}`, 202)
				if next["queued"] != true {
					t.Fatal("the next user message must wake the session before delivery")
				}
				retry = resume()
				if retry["sessionId"] != id || retry["payload"].(map[string]any)["text"] != "New instruction" {
					t.Fatal("replayed a rejected instruction instead of the new message")
				}
			}
			events(`{"eventId":"run","type":"status","data":{"status":"running"}},
				{"eventId":"done","type":"status","data":{"status":"idle"}}`)
			ack(retry, `{"ok":true}`)
			if tc.rejectAgain {
				checkHibernateSettled(t, app, id, "open,message,open,message,open,message", 2, 1)
			} else {
				checkHibernateSettled(t, app, id, "open,message,open,message", 1, 0)
			}
		})
	}
}

func TestAppPostgresQueuedHibernateRace(t *testing.T) {
	for _, scenario := range []string{"retry succeeds", "retry rejected", "interrupt before rejection", "interrupt during reopen"} {
		t.Run(scenario, func(t *testing.T) {
			app, owner, node, base, token, _, open := setupWorkProject(t)
			id, _ := open("Queued delivery after wake")
			path := "/api/v1/sessions/" + id
			events := func(body string) {
				t.Helper()
				node.request("POST", base+"/sessions/"+id+"/events", `{"events":[`+body+`]}`, token, "", 200)
			}
			ack := func(cmd map[string]any, body string) {
				t.Helper()
				node.request("POST", base+"/commands/"+cmd["id"].(string)+"/result", body, token, "", 200)
			}
			waitOpen := func() map[string]any {
				t.Helper()
				cmd := waitNodeCommand(t, node, base, token, "open")
				if cmd["sessionId"] != id || cmd["payload"].(map[string]any)["resumeSessionId"] != "queued-thread" {
					t.Fatal("wake did not resume the queued message's original thread")
				}
				return cmd
			}
			waitMessage := func(text string) map[string]any {
				t.Helper()
				cmd := waitNodeCommand(t, node, base, token, "message")
				if cmd["sessionId"] != id || cmd["payload"].(map[string]any)["text"] != text {
					t.Fatalf("expected %q, got %v", text, cmd["payload"].(map[string]any)["text"])
				}
				return cmd
			}
			events(`{"eventId":"caps","type":"capabilities","data":{"prompt":true,"resume":true,"interrupt":true}},
				{"eventId":"native","type":"native_session","data":{"nativeSessionId":"queued-thread"}},
				{"eventId":"sleep","type":"status","data":{"status":"idle","hibernated":true}}`)
			queued := owner.account(path+"/messages", `{"text":"Original"}`, 202)
			if queued["queued"] != true || queued["envelopeId"] == nil {
				t.Fatal("expected the sleeping session to queue the original message")
			}
			ack(waitOpen(), `{"ok":true}`)
			first := waitMessage("Original")
			if scenario == "interrupt before rejection" {
				stop := owner.account(path+"/interrupt", `{}`, 202)
				interrupt := waitNodeCommand(t, node, base, token, "interrupt")
				if stop["commandId"] != interrupt["id"] || interrupt["sessionId"] != id {
					t.Fatal("user interrupt did not target the pending message")
				}
				ack(first, rejectedHibernateDelivery)
				ack(interrupt, `{"ok":false,"error":"Harness has no active turn to interrupt"}`)
				checkHibernateSettled(t, app, id, "open,open,message,interrupt", 1, 1)
				return
			}

			next := owner.account(path+"/messages", `{"text":"Follow-up","queueIfBusy":true}`, 202)
			if next["queued"] != true || next["envelopeId"] == nil {
				t.Fatal("expected a queued follow-up while the original command was pending")
			}
			ack(first, rejectedHibernateDelivery)
			reopen := waitOpen()
			checkOpening := func(wantIntent string, wantRetry bool) {
				t.Helper()
				var status, intent string
				var recovering, original, followUp bool
				require(t, app.state.QueryRow(t.Context(), `SELECT status,meta->>'workIntent',(meta->>'recoveryAttempt')::boolean,
					EXISTS (SELECT FROM aib_cp_session_inbox WHERE session_id=$1 AND id=$2 AND command_id IS NULL),
					EXISTS (SELECT FROM aib_cp_session_inbox WHERE session_id=$1 AND id=$3 AND command_id IS NULL)
					FROM aib_cp_sessions WHERE id=$1`, id, queued["envelopeId"], next["envelopeId"]).
					Scan(&status, &intent, &recovering, &original, &followUp))
				if status != "opening" || intent != wantIntent || recovering != wantRetry || original != wantRetry || !followUp {
					t.Fatalf("status=%s intent=%s recovering=%t original=%t follow-up=%t", status, intent, recovering, original, followUp)
				}
			}
			checkOpening("continue", true)
			wantCommands := "open,open,message,open"
			failures := 0
			if scenario == "interrupt during reopen" {
				owner.account(path+"/interrupt", `{}`, 202)
				ack(first, rejectedHibernateDelivery)
				events(`{"eventId":"late-sleep","type":"status","data":{"status":"idle","hibernated":true}}`)
				checkOpening("stop", false)
				ack(reopen, `{"ok":true}`)
			} else {
				ack(reopen, `{"ok":true}`)
				retry := waitMessage("Original")
				if retry["id"] == first["id"] {
					t.Fatal("expected a new delivery command after resuming")
				}
				wantCommands += ",message"
				if scenario == "retry rejected" {
					ack(retry, rejectedHibernateDelivery)
					ack(waitOpen(), `{"ok":true}`)
					wantCommands += ",open"
					failures = 1
				} else {
					events(`{"eventId":"run","type":"status","data":{"status":"running"}},
						{"eventId":"done","type":"status","data":{"status":"idle"}}`)
					ack(retry, `{"ok":true}`)
				}
			}
			followUp := waitMessage("Follow-up")
			events(`{"eventId":"next-run","type":"status","data":{"status":"running"}},
				{"eventId":"next-done","type":"status","data":{"status":"idle"}}`)
			ack(followUp, `{"ok":true}`)
			checkHibernateSettled(t, app, id, wantCommands+",message", 2, failures)
		})
	}
}
