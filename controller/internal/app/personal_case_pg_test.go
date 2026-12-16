package app

import (
	"fmt"
	"strings"
	"testing"
	"time"
)

func TestPersonalCaseChannel(t *testing.T) {
	a, user, node, base, token, project, open := setupWorkProject(t)
	ctx := t.Context()
	dev, secret := open("Developer")
	// An offline channel with no external address. Only exercise the durable
	// queue, re-authorization and suppression of answered requests.
	_, err := a.state.Exec(ctx, `INSERT INTO aib_channels(id,scope,project_id,owner_id,name,provider,outbound_enabled,created_at,updated_at)
 SELECT 'ch_private','personal','',owner_id,'Private','email',true,now(),now() FROM aib_cp_sessions WHERE id=$1`, dev)
	require(t, err)
	const path = "/api/v1/messages/routes"
	const input = `{"scope":"personal","name":"My Case","deliveryClass":"interaction","sources":[{"sourceKind":"my_case_interactions","sourceRef":"self"}],"targets":[{"targetKind":"channel","targetId":"ch_private"}]}`
	user.account(path, strings.Replace(input, `"self"`, `"someone"`, 1), 400)
	user.account(path, strings.Replace(input, `"interaction"`, `"notification"`, 1), 400)
	user.account(path, strings.Replace(input, `"scope":"personal"`, fmt.Sprintf(`"scope":"project","projectId":%q`, project), 1), 400)
	route := user.account(path, input, 201)["route"].(map[string]any)
	if route["policy"].(map[string]any)["delayExternalSeconds"] != 3.0 {
		t.Fatal("missing direct notification delay")
	}
	update := path + "/" + route["id"].(string)
	user.account(update, `{"expectedVersion":1,"targets":[{"targetKind":"in_app"}]}`, 400)
	user.account(update, `{"expectedVersion":1,"deliveryClass":"notification"}`, 400)
	ask := func(n int) string {
		_, v := node.request("POST", "/api/v1/sessions/"+dev+"/messages/emit", `{"eventType":"agent.question","title":"Choice","summary":"Which?"}`, secret, fmt.Sprintf("7483ed32-58af-4918-a791-%012d", n), 201)
		return v["interaction"].(map[string]any)["id"].(string)
	}
	count := func(id string, want int) {
		t.Helper()
		var n int
		require(t, a.state.QueryRow(ctx, `SELECT count(*) FROM aib_event_deliveries WHERE interaction_id=$1 AND target_kind='channel'`, id).Scan(&n))
		if n != want {
			t.Fatalf("channel deliveries %d want %d", n, want)
		}
	}
	count(ask(1), 0)
	start := user.account("/api/v1/sessions/"+dev+"/messages", `{"text":"Start the Case"}`, 202)
	node.request("POST", base+"/sessions/"+dev+"/events", `{"events":[{"eventId":"begin","type":"status","data":{"status":"running"}}]}`, token, "", 200)
	node.request("POST", base+"/commands/"+start["commandId"].(string)+"/result", `{"ok":true}`, token, "", 200)
	node.request("POST", "/api/v1/runtime/work-cases", `{"title":"Regression","objective":"Deliver"}`, secret, "7483ed32-58af-4918-a791-000000000002", 201)
	question := ask(3)
	count(question, 1)
	user.account("/api/v1/messages/interactions/"+question+"/respond", `{"answerText":"handled"}`, 200)
	node.request("POST", base+"/sessions/"+dev+"/events", `{"events":[{"eventId":"perm_cap","type":"capabilities","data":{"permissions":true}},{"eventId":"perm_request","type":"permission_request","data":{"requestId":"direct","title":"Confidential","options":[{"id":"allow","name":"Allow","kind":"allow_once"}]}}]}`, token, "", 200)
	require(t, a.messageStore.FlushOutbox(ctx))
	var permission string
	require(t, a.state.QueryRow(ctx, `SELECT id FROM aib_interactions WHERE subject_id=$1 AND request_ref='direct' AND work_case_id<>''`, dev).Scan(&permission))
	count(permission, 1)
	var valid bool
	require(t, a.state.QueryRow(ctx, `SELECT count(*)=1 AND bool_and(target_kind='channel' AND next_retry_at-created_at=interval '3 seconds') FROM aib_event_deliveries WHERE interaction_id=$1`, permission).Scan(&valid))
	if !valid {
		t.Fatal("permission must go directly to the user")
	}
	user.account("/api/v1/messages/interactions/"+permission+"/respond", `{"optionId":"allow"}`, 200)
	_, err = a.state.Exec(ctx, `UPDATE aib_event_deliveries SET next_retry_at=now() WHERE interaction_id IN ($1,$2)`, question, permission)
	require(t, err)
	a.messageStore.Signal()
	end := time.Now().Add(6 * time.Second)
	for {
		var n int
		require(t, a.state.QueryRow(ctx, `SELECT count(*) FROM aib_event_deliveries WHERE interaction_id IN ($1,$2) AND status='skipped' AND last_error='Interaction no longer open.'`, question, permission).Scan(&n))
		if n == 2 {
			break
		}
		if time.Now().After(end) {
			t.Fatalf("answered notifications skipped %d", n)
		}
		time.Sleep(40 * time.Millisecond)
	}
}
