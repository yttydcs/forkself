package app

import (
	"fmt"
	"testing"
)

// A user message and a Case callback must both wake the same native session.
func TestRuntimeWebMessageWakesReclaimedSession(t *testing.T) {
	for _, failed := range []bool{false, true} {
		t.Run(fmt.Sprint("previous_rejected_send_", failed), func(t *testing.T) {
			app, owner, node, base, token, project, open := setupWorkProject(t)
			id, before := open("Reclaimed collector")
			ack := func(cmd map[string]any, body string) {
				t.Helper()
				node.request("POST", base+"/commands/"+cmd["id"].(string)+"/result", body, token, "", 200)
			}
			route := "/api/v1/sessions/" + id + "/messages"
			eventPath := base + "/sessions/" + id + "/events"
			if failed {
				owner.account(route, `{"text":"failed message"}`, 202)
				ack(waitNodeCommand(t, node, base, token, "message"), `{"ok":false,"error":"session is not owned by this Node instance"}`)
			}
			node.request("POST", eventPath, `{"events":[
				{"eventId":"cap","type":"capabilities","data":{"resume":true}},
				{"eventId":"native","type":"native_session","data":{"nativeSessionId":"original"}},
				{"eventId":"idle","type":"status","data":{"status":"idle","hibernated":true}}
			]}`, token, "", 200)
			if failed {
				// Reproduce the state left by an older Controller without a running turn.
				_, err := app.state.Exec(t.Context(), `UPDATE aib_cp_sessions SET status='running' WHERE id=$1`, id)
				require(t, err)
			}
			out := owner.account(route, `{"text":"verify tables"}`, 202)
			if out["queued"] != true || out["commandId"] != nil {
				t.Fatal("sent directly to sleeping node", out)
			}
			cmd := waitNodeCommand(t, node, base, token, "open")
			payload := cmd["payload"].(map[string]any)
			after, _ := payload["sessionToken"].(string)
			if cmd["sessionId"] != id || payload["resumeSessionId"] != "original" || payload["suppressReplay"] != true || after == "" || after == before {
				t.Fatal("did not resume the original with a fresh credential")
			}
			ack(cmd, `{"ok":true}`)
			msg := waitNodeCommand(t, node, base, token, "message")
			if msg["sessionId"] != id || msg["payload"].(map[string]any)["text"] != "verify tables" {
				t.Fatal("unexpected message replay")
			}
			actor, err := app.runtimeTableActor(t.Context(), after, true)
			require(t, err)
			if actor.SessionID != id || actor.RuntimeProject == nil || *actor.RuntimeProject != project {
				t.Fatal("lost project scope on wake")
			}
			if _, err := app.runtimeTableActor(t.Context(), before, false); err == nil {
				t.Fatal("stale credential survived wake")
			}
			ack(msg, `{"ok":true}`)
		})
	}
}
