package app

import (
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/yttydcs/forkself/controller/internal/control/sessions"
)

func TestCaseInteractionRoutes(t *testing.T) {
	t.Run("project defaults", func(t *testing.T) { exerciseCaseInteractionRoute(t, true) })
	t.Run("explicit route", func(t *testing.T) { exerciseCaseInteractionRoute(t, false) })
}

func exerciseCaseInteractionRoute(t *testing.T, defaults bool) {
	a, user, node, base, token, project, open := setupWorkProject(t)
	ctx := t.Context()
	lead, leadToken := open("Owner")
	dev, devToken := open("Developer")
	backup, backupToken := open("Supervisor")
	n := 0
	post := func(path, body, secret string, status int) map[string]any {
		t.Helper()
		n++
		_, result := node.request("POST", path, body, secret, fmt.Sprintf("ab92c06e-d21c-4b26-97de-%012d", n), status)
		return result
	}
	user.request("PATCH", "/api/v1/projects/"+project, fmt.Sprintf(`{"superAgentSessionId":%q}`, backup), "", "301ae049-7050-4d26-82fa-a821a662bc24", 200)
	checkDeliveries := func(intr, want string) {
		t.Helper()
		var got string
		require(t, a.state.QueryRow(ctx, `SELECT coalesce(string_agg(target_kind, ',' ORDER BY target_kind),'')
 FROM aib_event_deliveries WHERE interaction_id=$1`, intr).Scan(&got))
		if got != want {
			t.Fatalf("interaction %s deliveries = %q, want %q", intr, got, want)
		}
	}
	if defaults {
		// An ordinary question must not wake a coordinator or a Case owner.
		ordinary := post("/api/v1/sessions/"+backup+"/messages/emit", `{"eventType":"agent.question","title":"Ordinary","summary":"Outside any Case"}`, backupToken, 201)["interaction"].(map[string]any)
		checkDeliveries(ordinary["id"].(string), "")
	} else {
		const routes = "/api/v1/messages/routes"
		// Legacy delay settings must not schedule additional recipients or delay a handoff.
		route := fmt.Sprintf(`{"name":"Relay","scope":"project","projectId":%q,"deliveryClass":"interaction",
 "policy":{"delaySessionSeconds":60,"delayExternalSeconds":180},
 "sources":[{"sourceKind":"project_sessions","sourceRef":%q,"eventTypes":["agent.question","session.permission.requested"]}],
 "targets":[{"targetKind":"case_owner","targetId":%q},{"targetKind":"project_coordinator","targetId":%q}]}`, project, project, project, project)
		user.account(routes, strings.Replace(route, "Seconds\":60", "Seconds\":601", 1), 400)
		user.account(routes, strings.Replace(route, "interaction", "notification", 1), 400)
		user.account(routes, strings.Replace(route, `"targetId":"`+project, `"targetId":"wrong`, 1), 400)
		createdRoute := user.account(routes, route, 201)["route"].(map[string]any)
		user.account(routes+"/"+createdRoute["id"].(string), `{"expectedVersion":1,"deliveryClass":"notification","policy":{}}`, 400)
	}
	c := post("/api/v1/runtime/work-cases", `{"title":"Relay","objective":"Take decisions"}`, leadToken, 201)
	id := c["case"].(map[string]any)["id"].(string)
	post("/api/v1/runtime/work-cases/"+id+"/tasks", fmt.Sprintf(`{"title":"Work","assigneeSessionId":%q}`, dev), leadToken, 200)
	require(t, (&casePorts{app: a, cfg: Config{Now: time.Now}}).deliverWorkNotices(ctx))
	start := waitNodeCommand(t, node, base, token, "message")
	if start["sessionId"] != dev {
		t.Fatal("wrong task recipient", start["sessionId"], dev, lead, start["payload"].(map[string]any)["text"])
	}
	finish := func(cmd map[string]any) {
		t.Helper()
		node.request("POST", base+"/commands/"+cmd["id"].(string)+"/result", `{"ok":true}`, token, "", 200)
	}
	finish(start)
	ask := fmt.Sprintf(`{"workCaseId":%q,"eventType":"agent.question","caseOwnerReply":true,"title":"Choose","summary":"Which format?"}`, id)
	emit := "/api/v1/sessions/" + dev + "/messages/emit"
	post(emit, strings.Replace(ask, id, "other", 1), devToken, 409)
	post(emit, strings.Replace(ask, "agent.question", "agent.report", 1), devToken, 400)
	post(emit, strings.TrimSuffix(ask, "}")+`,"options":[{"id":"approve","name":"Approve"}]}`, devToken, 400)
	item := post(emit, ask, devToken, 201)["interaction"].(map[string]any)
	if item["workCaseId"] != id || item["caseStage"] != "case_owner" {
		t.Fatal("expected a question delegated to this Case owner", item)
	}
	question := item["id"].(string)
	waitDelivery := func(intr, kind, want string) {
		t.Helper()
		end := time.Now().Add(6 * time.Second)
		for {
			var status, reason string
			err := a.state.QueryRow(ctx, `SELECT status,last_error FROM aib_event_deliveries WHERE interaction_id=$1 AND target_kind=$2`, intr, kind).Scan(&status, &reason)
			if err == nil && status == want {
				return
			}
			if time.Now().After(end) {
				t.Fatalf("%s expected %s, got %s %s (%v)", kind, want, status, reason, err)
			}
			time.Sleep(40 * time.Millisecond)
		}
	}
	waitDelivery(question, "case_owner", "succeeded")
	checkDeliveries(question, "case_owner")
	checkPrompt := func(session, intr, reason string) {
		t.Helper()
		prompt := waitNodeCommand(t, node, base, token, "message")
		text := fmt.Sprint(prompt["payload"].(map[string]any)["text"])
		if prompt["sessionId"] != session || !strings.Contains(text, "forkself case answer "+intr) ||
			!strings.Contains(text, "forkself case escalate "+intr) || !strings.Contains(text, "Which format?") ||
			reason != "" && !strings.Contains(text, reason) {
			t.Fatalf("expected actionable question %s for %s, got %s: %s", intr, session, prompt["sessionId"], text)
		}
		finish(prompt)
	}
	checkPrompt(lead, question, "")
	answer := func(session, secret, intr string, status int) map[string]any {
		t.Helper()
		return post("/api/v1/sessions/"+session+"/messages/answer", fmt.Sprintf(`{"interactionId":%q,"answerText":"Use JSON"}`, intr), secret, status)
	}
	escalate := func(session, secret, intr string, status int) map[string]any {
		t.Helper()
		return post("/api/v1/sessions/"+session+"/messages/escalate", fmt.Sprintf(`{"interactionId":%q,"reason":"Needs a decision"}`, intr), secret, status)
	}
	checkEscalated := func(result map[string]any, intr, stage string) {
		t.Helper()
		interaction, ok := result["interaction"].(map[string]any)
		if !ok || result["outcome"] != "escalated" || interaction["id"] != intr || interaction["caseStage"] != stage {
			t.Fatalf("expected %s to escalate to %s, got %v", intr, stage, result)
		}
	}
	answer(dev, devToken, question, 403)
	answer(backup, backupToken, question, 403)
	escalate(dev, devToken, question, 403)
	escalate(backup, backupToken, question, 403)
	if answer(lead, leadToken, question, 200)["outcome"] != "won" {
		t.Fatal("missing answer")
	}
	answer(lead, leadToken, question, 409)
	escalate(lead, leadToken, question, 409)
	var count int
	require(t, a.state.QueryRow(ctx, `SELECT count(*) FROM aib_cp_session_receipts WHERE session_id=$1 AND kind='inbox' AND receipt_id=$2`, dev, "interaction_"+question).Scan(&count))
	if count != 1 {
		t.Fatal("expected exactly one reply to the original session", count)
	}
	checkDeliveries(question, "case_owner")
	node.request("POST", base+"/sessions/"+dev+"/events", `{"events":[{"eventId":"free_dev","type":"status","data":{"status":"idle"}}]}`, token, "", 200)
	reply := waitNodeCommand(t, node, base, token, "message")
	if reply["sessionId"] != dev || !strings.Contains(fmt.Sprint(reply["payload"].(map[string]any)["text"]), "Use JSON") {
		t.Fatal("answer did not resume the original worker", reply["sessionId"])
	}
	finish(reply)

	// The owner's second reminder is still queued behind the first turn.
	// A handoff must invalidate it even while the question remains open.
	next := post(emit, ask, devToken, 201)["interaction"].(map[string]any)["id"].(string)
	waitDelivery(next, "case_owner", "succeeded")
	checkDeliveries(next, "case_owner")
	queuedReminder := func(intr string) sessions.InboxEntry {
		t.Helper()
		var entry sessions.InboxEntry
		require(t, a.state.QueryRow(ctx, `SELECT b.record FROM aib_cp_session_inbox b JOIN aib_event_deliveries d ON d.result_ref=b.id
 WHERE b.session_id=$1 AND d.interaction_id=$2 AND b.command_id IS NULL`, lead, intr).Scan(&entry))
		return entry
	}
	checkQueued := func(queued sessions.InboxEntry, want bool) {
		t.Helper()
		tx, err := a.state.Begin(ctx)
		require(t, err)
		defer tx.Rollback(ctx)
		var uid string
		require(t, tx.QueryRow(ctx, `SELECT owner_id FROM aib_cp_sessions WHERE id=$1`, lead).Scan(&uid))
		ok, err := currentWorkReminder(ctx, tx, sessions.Session{ID: lead, OwnerID: uid, ProjectID: project}, queued, time.Now())
		require(t, err)
		if ok != want {
			t.Fatalf("queued reminder live=%t, want %t", ok, want)
		}
	}
	queued := queuedReminder(next)
	checkQueued(queued, true)
	const replay = "9ae543d1-0ab6-4c11-8108-dd2588c2a10b"
	path := "/api/v1/sessions/" + lead + "/messages/escalate"
	post(path, fmt.Sprintf(`{"interactionId":%q,"reason":"  "}`, next), leadToken, 400)
	for i := 0; i < 2; i++ {
		_, result := node.request("POST", path,
			fmt.Sprintf(`{"interactionId":%q,"reason":"Requires project scope"}`, next), leadToken, replay, 200)
		checkEscalated(result, next, "project_coordinator")
	}
	node.request("POST", path, fmt.Sprintf(`{"interactionId":%q,"reason":"Changed reason"}`, next), leadToken, replay, 409)
	checkQueued(queued, false)
	answer(lead, leadToken, next, 403)
	escalate(lead, leadToken, next, 403)
	waitDelivery(next, "project_coordinator", "succeeded")
	checkDeliveries(next, "case_owner,project_coordinator")
	require(t, a.state.QueryRow(ctx, `SELECT count(*) FROM aib_cp_session_receipts b JOIN aib_event_deliveries d ON d.id=b.receipt_id
 WHERE b.session_id=$1 AND b.kind='inbox' AND d.interaction_id=$2`, backup, next).Scan(&count))
	if count != 1 {
		t.Fatal("coordinator did not receive the pending question", count)
	}
	checkPrompt(backup, next, "Requires project scope")
	if answer(backup, backupToken, next, 200)["outcome"] != "won" {
		t.Fatal("coordinator could not answer the delegated question")
	}
	answer(backup, backupToken, next, 409)
	checkDeliveries(next, "case_owner,project_coordinator")

	// No channel is bound in this fixture. Verify the final handoff in the
	// interaction itself and let the user answer through the Dashboard.
	final := post(emit, ask, devToken, 201)["interaction"].(map[string]any)["id"].(string)
	waitDelivery(final, "case_owner", "succeeded")
	checkEscalated(escalate(lead, leadToken, final, 200), final, "project_coordinator")
	waitDelivery(final, "project_coordinator", "succeeded")
	checkEscalated(escalate(backup, backupToken, final, 200), final, "human")
	answer(lead, leadToken, final, 403)
	answer(backup, backupToken, final, 403)
	escalate(backup, backupToken, final, 403)
	user.account("/api/v1/messages/interactions/"+final+"/respond", `{"answerText":"Use CSV"}`, 200)

	// When ownership changes to the requester, the old assignment is no
	// longer valid and the background check must skip that level.
	reassigned := post(emit, ask, devToken, 201)["interaction"].(map[string]any)["id"].(string)
	waitDelivery(reassigned, "case_owner", "succeeded")
	queued = queuedReminder(reassigned)
	checkQueued(queued, true)
	setOwner := func(target string) {
		t.Helper()
		_, err := a.state.Exec(ctx, `UPDATE aib_work_cases SET owner_session_id=$2 WHERE id=$1`, id, target)
		require(t, err)
	}
	setOwner(dev)
	checkQueued(queued, false)
	answer(lead, leadToken, reassigned, 403)
	waitDelivery(reassigned, "project_coordinator", "succeeded")
	setOwner(lead)
	checkQueued(queued, false)
	user.account("/api/v1/messages/interactions/"+reassigned+"/respond", `{"answerText":"Use TSV"}`, 200)

	human := post(emit, strings.Replace(ask, `"caseOwnerReply":true`, `"caseOwnerReply":false`, 1), devToken, 201)["interaction"].(map[string]any)["id"].(string)
	checkDeliveries(human, "")
	answer(lead, leadToken, human, 403)
	escalate(lead, leadToken, human, 403)
	user.account("/api/v1/messages/interactions/"+human+"/respond", `{"answerText":"Human only"}`, 200)

	// Use the real permission outbox, without giving the owner an approval
	// option or forwarding the potentially sensitive request details.
	node.request("POST", base+"/sessions/"+dev+"/events", `{"events":[{"eventId":"permission_capability","type":"capabilities","data":{"permissions":true}},{"eventId":"request_relay","type":"permission_request","data":{"requestId":"protected_request","title":"Sensitive title","options":[{"id":"approve_once","name":"Approve","kind":"allow_once"}]}}]}`, token, "", 200)
	require(t, a.messageStore.FlushOutbox(ctx))
	var permission, work string
	require(t, a.state.QueryRow(ctx, `SELECT id,work_case_id FROM aib_interactions WHERE subject_id=$1 AND request_ref='protected_request'`, dev).Scan(&permission, &work))
	if work != id {
		t.Fatal("permission lost Case association", work)
	}
	checkDeliveries(permission, "")
	answer(lead, leadToken, permission, 403)
	escalate(lead, leadToken, permission, 403)
	require(t, a.state.QueryRow(ctx, `SELECT count(*) FROM aib_cp_session_inbox WHERE session_id IN ($1,$2)
 AND (record->>'text' LIKE '%Sensitive title%' OR strpos(record->>'text',$3)>0)`, lead, backup, permission).Scan(&count))
	if count != 0 {
		t.Fatal("permission details reached a delegated session")
	}
	user.account("/api/v1/messages/interactions/"+permission+"/respond", `{"optionId":"approve_once"}`, 200)
	checkDeliveries(permission, "")
}
