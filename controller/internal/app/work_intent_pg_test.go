package app

import (
	"fmt"
	"strings"
	"testing"
)

func TestAppPostgresInterruptedWorkIntent(t *testing.T) {
	for _, scenario := range []string{"continue", "cancel", "close", "permission", "second-crash", "opening-failure", "notice-rejected", "normal-finish"} {
		t.Run(scenario, func(t *testing.T) {
			a, owner, node, base, token, _, open := setupWorkProject(t)
			id, oldToken := open("Restart during work")
			session := "/api/v1/sessions/" + id
			post := func(events string) {
				t.Helper()
				node.request("POST", base+"/sessions/"+id+"/events", `{"events":[`+events+`]}`, token, "", 200)
			}
			rotate := func(instance string) {
				t.Helper()
				report := strings.Replace(workerReport(owner.url, instance), `"name":"Worker",`, "", 1)
				node.request("POST", base+"/heartbeat", report, token, "", 200)
			}
			ack := func(command string, ok bool) {
				t.Helper()
				body := `{"ok":true}`
				if !ok {
					body = `{"ok":false,"error":"native history lost"}`
				}
				node.request("POST", base+"/commands/"+command+"/result", body, token, "", 200)
			}
			check := func(wantStatus, wantIntent string, opens, recoveries, queued int) {
				t.Helper()
				var status, intent string
				var gotOpens, gotRecoveries, gotQueued int
				require(t, a.state.QueryRow(t.Context(), `SELECT status,meta->>'workIntent',
      (SELECT count(*) FROM aib_cp_commands WHERE session_id=$1 AND kind='open'),
      (SELECT count(*) FROM aib_cp_session_receipts WHERE session_id=$1 AND kind='inbox' AND receipt_id LIKE 'restart_%'),
      (SELECT count(*) FROM aib_cp_session_inbox WHERE session_id=$1 AND record->>'kind'='node_recovery')
      FROM aib_cp_sessions WHERE id=$1`, id).Scan(&status, &intent, &gotOpens, &gotRecoveries, &gotQueued))
				if status != wantStatus || intent != wantIntent || gotOpens != opens || gotRecoveries != recoveries || gotQueued != queued {
					t.Fatalf("status=%s intent=%s opens=%d recovery receipts=%d outstanding recovery=%d", status, intent, gotOpens, gotRecoveries, gotQueued)
				}
			}
			post(`{"eventId":"caps","type":"capabilities","data":{"resume":true,"prompt":true,"permissions":true,"interrupt":true}},{"eventId":"native","type":"native_session","data":{"nativeSessionId":"native-before-restart"}}`)
			first := owner.account(session+"/messages", `{"text":"do not automatically replay the payment"}`, 202)["commandId"].(string)
			post(`{"eventId":"began","type":"status","data":{"status":"running"}},{"eventId":"call","type":"tool_call","text":"submit"}`)
			check("running", "continue", 1, 0, 0)
			switch scenario {
			case "cancel", "close":
				endpoint := "interrupt"
				if scenario == "close" {
					endpoint = "close"
				}
				owner.account(session+"/"+endpoint, `{}`, 202)
			case "permission":
				post(`{"eventId":"prompt","type":"permission_request","data":{"requestId":"permit","title":"Tool","options":[{"id":"ok","name":"Allow once","kind":"allow_once"}]}}`)
			case "normal-finish":
				post(`{"eventId":"finish","type":"status","data":{"status":"idle"}}`)
				ack(first, true)
			default:
				// Replay of a pre-heartbeat restart report must not consume the watch
				// or produce an interruption before the authoritative instance change.
				for range 2 {
					post(`{"eventId":"startup","type":"status","data":{"status":"interrupted","reason":"node_restarted"}}`)
				}
				check("running", "continue", 1, 0, 0)
			}
			rotate("after-restart")
			rotate("after-restart")
			switch scenario {
			case "normal-finish":
				check("idle", "wait", 1, 0, 0)
				return
			case "cancel", "close", "permission":
				check("interrupted", "stop", 1, 0, 0)
				return
			}
			cmd := waitNodeCommand(t, node, base, token, "open")
			p := cmd["payload"].(map[string]any)
			if cmd["sessionId"] != id || p["resumeSessionId"] != "native-before-restart" || p["suppressReplay"] != true || p["sessionToken"] == oldToken || p["scopeCwd"] != "/workspace" {
				t.Fatal("did not safely resume the original session")
			}
			var activeRuns int
			require(t, a.state.QueryRow(t.Context(), `SELECT count(*) FROM aib_cp_session_usage WHERE session_id=$1 AND kind='run' AND finished_at IS NULL`, id).Scan(&activeRuns))
			if activeRuns != 0 {
				t.Fatal("the previous execution is still accruing usage")
			}
			if scenario == "opening-failure" {
				ack(cmd["id"].(string), false)
				check("error", "stop", 2, 1, 0)
				return
			}
			post(`{"eventId":"reopened","type":"native_session","data":{"nativeSessionId":"native-before-restart"}},{"eventId":"ready","type":"status","data":{"status":"idle"}}`)
			ack(cmd["id"].(string), true)
			notice := waitNodeCommand(t, node, base, token, "message")
			m := notice["payload"].(map[string]any)
			if notice["sessionId"] != id || m["controllerMessage"] != true || !strings.Contains(fmt.Sprint(m["text"]), "先检查") || strings.Contains(fmt.Sprint(m["text"]), "payment") {
				t.Fatal("expected a system notice without original command text")
			}
			if scenario == "notice-rejected" {
				post(`{"eventId":"rejected","type":"status","data":{"status":"idle","turnFailed":true}}`)
				ack(notice["id"].(string), false)
				check("idle", "stop", 2, 1, 0)
				return
			}
			post(`{"eventId":"resume-turn","type":"status","data":{"status":"running"}}`)
			check("running", "continue", 2, 1, 1)
			if scenario == "second-crash" {
				rotate("third-instance")
				check("interrupted", "stop", 2, 1, 0)
				return
			}
			post(`{"eventId":"done","type":"status","data":{"status":"idle"}}`)
			ack(notice["id"].(string), true)
			check("idle", "wait", 2, 1, 0)
			var count int
			require(t, a.state.QueryRow(t.Context(), `SELECT count(*) FROM aib_cp_session_events WHERE session_id=$1 AND event_json#>>'{data,notification}'='true' AND event_json#>>'{data,source}'='system'`, id).Scan(&count))
			if count != 1 {
				t.Fatalf("got %d recovery notifications", count)
			}
		})
	}
}
