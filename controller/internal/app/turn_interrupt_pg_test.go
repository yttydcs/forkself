package app

import (
	"fmt"
	"testing"
)

func TestTurnInterruptSubscriptions(t *testing.T) {
	ctx := t.Context()
	a, user, node, base, token, project, open := setupWorkProject(t)
	lead, secret := open("Lead")
	dev, _ := open("Worker")
	user.account("/api/v1/messages/routes", fmt.Sprintf(`{"name":"Outcomes","scope":"project","projectId":%q,"deliveryClass":"notification",
 "sources":[{"sourceKind":"session","sourceRef":%q,"eventTypes":["session.turn.canceled","session.turn.interrupted","session.turn.completed","session.failed"]}],
 "targets":[{"targetKind":"session","targetId":%q}]}`, project, dev, lead), 201)
	events := func(raw string) {
		t.Helper()
		node.request("POST", base+"/sessions/"+dev+"/events", `{"events":[`+raw+`]}`, token, "", 200)
	}
	ack := func(cmd string, result string) {
		t.Helper()
		node.request("POST", base+"/commands/"+cmd+"/result", result, token, "", 200)
	}
	path := "/api/v1/sessions/" + dev
	for i, tc := range []struct {
		actor, reason, kind, source string
	}{
		{"user", "user_cancel", "session.turn.canceled", ""},
		{"session", "session_interrupt", "session.turn.interrupted", lead},
		{"system", "harness_interrupted", "session.turn.interrupted", ""},
	} {
		cmd := user.account(path+"/messages", `{"text":"Work"}`, 202)["commandId"].(string)
		events(fmt.Sprintf(`{"eventId":"run%d","type":"status","data":{"status":"running"}}`, i))
		var stop string
		switch tc.actor {
		case "user":
			stop = user.account(path+"/interrupt", `{}`, 202)["commandId"].(string)
			ack(stop, `{"ok":true}`)
		case "session":
			_, reply := node.request("POST", "/api/v1/runtime/sessions/"+dev+"/cancel", `{}`, secret, "95cd5009-1496-4970-be98-9a65e6a1cf12", 202)
			stop = reply["commandId"].(string)
		}
		end := fmt.Sprintf(`{"eventId":"idle%d","type":"status","data":{"status":"idle","turnInterrupted":true,"turnCommandId":%q,"interruptCommandId":%q}}`, i, cmd, stop)
		events(end)
		events(end)
		ack(cmd, `{"ok":false,"error":"context canceled"}`)
		if tc.actor == "session" {
			ack(stop, `{"ok":true}`)
		}
		require(t, a.messageStore.FlushOutbox(ctx))
		var n int
		require(t, a.state.QueryRow(ctx, `SELECT count(*) FROM aib_events e JOIN aib_event_deliveries d ON d.event_id=e.id
			WHERE e.subject_id=$1 AND e.event_type=$2 AND d.target_kind='session' AND d.target_id=$7
			  AND e.payload#>>'{details,actor}'=$3 AND e.payload#>>'{details,reason}'=$4
			  AND coalesce(e.payload#>>'{details,actorSessionId}','')=$5 AND e.payload#>>'{details,turnCommandId}'=$6`,
			dev, tc.kind, tc.actor, tc.reason, tc.source, cmd, lead).Scan(&n))
		if n != 1 {
			t.Fatalf("%s got %d deliveries, want one", tc.actor, n)
		}
	}
	var n int
	require(t, a.state.QueryRow(ctx, `SELECT count(*) FROM aib_events WHERE subject_id=$1 AND event_type IN ('session.failed','session.turn.completed')`, dev).Scan(&n))
	if n != 0 {
		t.Fatal("interruption also emitted failure or completion")
	}
}
