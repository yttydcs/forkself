package app

import (
	"strings"
	"testing"
)

func TestAppPostgresIdleHarnessExit(t *testing.T) {
	for _, scenario := range []string{"same node", "device reboot", "message between reports"} {
		t.Run(scenario, func(t *testing.T) {
			a, owner, node, base, token, _, open := setupWorkProject(t)
			id, previous := open("Idle exit")
			path := "/api/v1/sessions/" + id + "/messages"
			events := func(body string) {
				t.Helper()
				node.request("POST", base+"/sessions/"+id+"/events", `{"events":[`+body+`]}`, token, "", 200)
			}
			ack := func(cmd map[string]any, result string) {
				t.Helper()
				node.request("POST", base+"/commands/"+cmd["id"].(string)+"/result", result, token, "", 200)
			}
			events(`{"eventId":"cap","type":"capabilities","data":{"prompt":true,"resume":true}},
				{"eventId":"native","type":"native_session","data":{"nativeSessionId":"original-thread"}}`)
			owner.account(path, `{"text":"first instruction"}`, 202)
			first := waitNodeCommand(t, node, base, token, "message")
			events(`{"eventId":"start","type":"status","data":{"status":"running"}},
				{"eventId":"answer","type":"assistant_message","text":"finished"},
				{"eventId":"end","type":"status","data":{"status":"idle"}}`)
			ack(first, `{"ok":true}`)

			const diagnostic = `{"eventId":"exit","type":"error","text":"Harness process exited","data":{"reason":"harness_exited"}}`
			const stopped = `{"eventId":"stop","type":"status","data":{"status":"interrupted","reason":"harness_exited"}}`
			events(diagnostic)
			events(diagnostic)
			check := func(asleep bool) {
				t.Helper()
				var ok bool
				require(t, a.state.QueryRow(t.Context(), `SELECT status='idle' AND (meta->>'hibernated')::bool=$2
					AND meta->>'workIntent'='wait' AND coalesce(meta#>>'{session,error}','')=''
					AND (runtime_token_hash IS NULL)=$2
					AND (SELECT event_id FROM aib_cp_session_events WHERE session_id=$1 AND sequence=s.last_result_seq)='answer'
					AND NOT EXISTS (SELECT FROM aib_cp_session_events WHERE session_id=$1
						AND (event_json->>'type'='error' OR event_json#>>'{data,status}'='interrupted'))
					AND NOT EXISTS (SELECT FROM aib_cp_session_inbox WHERE session_id=$1)
					AND (SELECT count(*) FROM aib_cp_commands WHERE session_id=$1)=2
					FROM aib_cp_sessions s WHERE id=$1`, id, asleep).Scan(&ok))
				if !ok {
					t.Fatalf("idle exit disturbed the completed turn or command queue (want asleep=%v)", asleep)
				}
			}
			check(false)
			const next = `{"text":"new instruction"}`
			wantCommands := "open,message,open,message"
			if scenario == "message between reports" {
				owner.account(path, next, 202)
				rejected := waitNodeCommand(t, node, base, token, "message")
				events(stopped)
				ack(rejected, rejectedHibernateDelivery)
				wantCommands = "open,message,message,open,message"
			} else {
				events(stopped)
				events(diagnostic + "," + stopped)
				check(true)
				if scenario == "device reboot" {
					report := strings.Replace(workerReport(owner.url, "replacement"), `"name":"Worker",`, "", 1)
					node.request("POST", base+"/heartbeat", report, token, "", 200)
					check(true)
				}
				owner.account(path, next, 202)
			}
			resume := waitNodeCommand(t, node, base, token, "open")
			payload := resume["payload"].(map[string]any)
			fresh, _ := payload["sessionToken"].(string)
			if resume["sessionId"] != id || payload["resumeSessionId"] != "original-thread" || payload["suppressReplay"] != true || fresh == "" || fresh == previous {
				t.Fatal("did not resume the same native thread with a fresh credential")
			}
			ack(resume, `{"ok":true}`)
			message := waitNodeCommand(t, node, base, token, "message")
			if message["payload"].(map[string]any)["text"] != "new instruction" {
				t.Fatal("replayed a completed instruction")
			}
			events(`{"eventId":"next","type":"status","data":{"status":"running"}},
				{"eventId":"done","type":"status","data":{"status":"idle"}}`)
			ack(message, `{"ok":true}`)
			checkHibernateSettled(t, a, id, wantCommands, 2, 0)
		})
	}
}
