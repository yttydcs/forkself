package app

import (
	"fmt"
	"strings"
	"testing"
	"time"
)

func TestDefaultCaseCoordinator(t *testing.T) {
	app, user, node, base, token, project, open := setupWorkProject(t)
	ctx := t.Context()
	source, secret := open("Developer")
	start := user.account("/api/v1/sessions/"+source+"/messages", `{"text":"Start the Case"}`, 202)
	node.request("POST", base+"/sessions/"+source+"/events", `{"events":[{"eventId":"begin","type":"status","data":{"status":"running"}}]}`, token, "", 200)
	node.request("POST", base+"/commands/"+start["commandId"].(string)+"/result", `{"ok":true}`, token, "", 200)
	_, created := node.request("POST", "/api/v1/runtime/work-cases", `{"title":"Escalate","objective":"Keep working"}`, secret, "2369c06e-d21c-4b26-97de-000000000001", 201)
	caseID := created["case"].(map[string]any)["id"].(string)
	ask := func(n int) string {
		t.Helper()
		_, result := node.request("POST", "/api/v1/sessions/"+source+"/messages/emit",
			fmt.Sprintf(`{"eventType":"agent.question","caseOwnerReply":true,"workCaseId":%q,"title":"Choose","summary":"Private question %d"}`, caseID, n),
			secret, fmt.Sprintf("5369c06e-d21c-4b26-97de-%012d", n), 201)
		return result["interaction"].(map[string]any)["id"].(string)
	}
	advance := func(ids ...string) {
		t.Helper()
		// The requester is also the Case owner. A self-notification must be
		// skipped before the next level can take over.
		end := time.Now().Add(7 * time.Second)
		for {
			var n int
			require(t, app.state.QueryRow(ctx, `SELECT count(*) FROM aib_event_deliveries WHERE interaction_id=ANY($1) AND target_kind='project_coordinator'`, ids).Scan(&n))
			if n == len(ids) {
				return
			}
			if time.Now().After(end) {
				t.Fatalf("expected coordinator handoff for %v", ids)
			}
			time.Sleep(40 * time.Millisecond)
		}
	}
	wait := func(id, want string) string {
		t.Helper()
		until := time.Now().Add(6 * time.Second)
		for {
			var state, reason string
			var postponed bool
			require(t, app.state.QueryRow(ctx, `SELECT status,last_error,next_retry_at>now() FROM aib_event_deliveries
 WHERE interaction_id=$1 AND target_kind='project_coordinator'`, id).Scan(&state, &reason, &postponed))
			if state == want && (state != "pending" || postponed) {
				return reason
			}
			if time.Now().After(until) {
				t.Fatalf("expected %s, got %s (%s)", want, state, reason)
			}
			time.Sleep(30 * time.Millisecond)
		}
	}
	checkCounts := func(agents, sessions int) {
		t.Helper()
		var a, s int
		require(t, app.state.QueryRow(ctx, `SELECT (SELECT count(*) FROM aib_cp_resident_agents WHERE project_id=$1),
 (SELECT count(*) FROM aib_cp_sessions WHERE project_id=$1 AND resident_id IS NOT NULL)`, project).Scan(&a, &s))
		if a != agents || s != sessions {
			t.Fatalf("got %d Residents and %d Resident sessions, want %d and %d", a, s, agents, sessions)
		}
	}

	resolved := ask(8)
	user.account("/api/v1/messages/interactions/"+resolved+"/respond", `{"answerText":"Resolved"}`, 200)
	var scheduled int
	require(t, app.state.QueryRow(ctx, `SELECT count(*) FROM aib_event_deliveries WHERE interaction_id=$1 AND target_kind='project_coordinator'`, resolved).Scan(&scheduled))
	if scheduled != 0 {
		t.Fatal("an answered question should not start the coordinator")
	}
	checkCounts(0, 0)

	// A member's Case cannot provision a Resident even if the project owner
	// supplies the requesting session.
	_, err := app.state.Exec(ctx, `UPDATE aib_work_cases SET created_by='other-member' WHERE id=$1`, caseID)
	require(t, err)
	other := ask(9)
	advance(other)
	wait(other, "skipped")
	checkCounts(0, 0)
	_, err = app.state.Exec(ctx, `UPDATE aib_work_cases SET created_by=(SELECT owner_id FROM aib_cp_projects WHERE id=$1) WHERE id=$2`, project, caseID)
	require(t, err)

	// Never take over a project with a deliberately unassigned Resident.
	manual := user.account("/api/v1/resident-agents", fmt.Sprintf(`{"projectId":%q,"name":"Manual root","roleKind":"router"}`, project), 201)["agent"].(map[string]any)
	empty := ask(10)
	advance(empty)
	if !strings.Contains(wait(empty, "skipped"), "unassigned") {
		t.Fatal("empty root did not keep precedence")
	}
	checkCounts(1, 0)
	user.account("/api/v1/resident-agents/"+manual["id"].(string)+"/delete", "{}", 200)

	setWorkspaceRebuild := func(value bool) {
		t.Helper()
		_, err := app.state.Exec(ctx, `UPDATE aib_cp_workspaces SET needs_rebuild=$1 WHERE id=(SELECT workspace_id FROM aib_cp_sessions WHERE id=$2)`, value, source)
		require(t, err)
	}
	setWorkspaceRebuild(true)
	unavailable := ask(11)
	advance(unavailable)
	if !strings.Contains(wait(unavailable, "skipped"), "workspace") {
		t.Fatal("an unusable workspace must not be replaced by an arbitrary Node directory")
	}
	checkCounts(0, 0)
	setWorkspaceRebuild(false)

	// An active source can outlive its model's availability. Do not replace
	// a withdrawn model with the project's default or copy execution grants.
	_, err = app.state.Exec(ctx, `UPDATE aib_cp_sessions SET meta=jsonb_set(meta,'{session}',
 (meta->'session')||'{"modelId":"selected","autoApprove":true,"configOptions":{"mode":"custom"}}'::jsonb) WHERE id=$1`, source)
	require(t, err)
	setCatalog := func(model string) {
		t.Helper()
		_, err := app.state.Exec(ctx, `INSERT INTO aib_cp_catalog_records(id,machine_id,harness_id,record)
 SELECT 'fixture',machine_id,harness_id,$2::jsonb FROM aib_cp_sessions WHERE id=$1
 ON CONFLICT(machine_id,harness_id) DO UPDATE SET record=excluded.record,invalidated=false`,
			source, fmt.Sprintf(`{"snapshot":{"kind":"catalog","models":[{"id":%q}]}}`, model))
		require(t, err)
	}
	setCatalog("other")
	withdrawn := ask(12)
	advance(withdrawn)
	if !strings.Contains(wait(withdrawn, "skipped"), "model") {
		t.Fatal("withdrawn model should not be replaced")
	}
	checkCounts(0, 0)
	setCatalog("selected")

	// A blocked admission must roll back the new Resident and session together.
	limit := "/api/v1/projects/" + project + "/session-budget"
	user.account(limit, `{"scope":"user","maxSessions":1,"foregroundReserve":0,"maxPerAccount":1}`, 200)
	first := ask(1)
	checkCounts(0, 0)
	advance(first)
	wait(first, "pending")
	checkCounts(0, 0)
	_, err = app.state.Exec(ctx, `UPDATE aib_event_deliveries SET next_retry_at=now()+interval '1 minute'
 WHERE target_kind='project_coordinator' AND interaction_id=$1`, first)
	require(t, err)
	second := ask(2)
	advance(second)
	_, err = app.state.Exec(ctx, `UPDATE aib_event_deliveries SET next_retry_at=now() WHERE target_kind='project_coordinator' AND interaction_id=ANY($1) AND status='pending'`, []string{first, second})
	require(t, err)
	user.account(limit, `{"scope":"user","maxSessions":0,"foregroundReserve":0,"maxPerAccount":0}`, 200)
	advance(first, second)
	// Race another worker against the live delivery loop.
	_, err = app.messageStore.DeliverNextEvent(ctx)
	require(t, err)
	wait(first, "succeeded")
	wait(second, "succeeded")
	checkCounts(1, 1)
	cmd := waitNodeCommand(t, node, base, token, "open")
	target := cmd["sessionId"].(string)
	payload := cmd["payload"].(map[string]any)
	if target == source || payload["harnessId"] != "codex" || payload["projectId"] != project ||
		payload["cwd"] != "/workspace" || payload["autoApprove"] != false || payload["sessionToken"] == secret ||
		payload["modelId"] != "selected" || payload["configOptions"] != nil {
		t.Fatal("unexpected coordinator execution identity or approval settings")
	}
	var count int
	require(t, app.state.QueryRow(ctx, `SELECT count(*) FROM aib_cp_session_inbox b
 JOIN aib_cp_sessions s ON s.id=b.session_id AND s.status='opening'
 JOIN aib_cp_resident_agents a ON a.active_session_id=s.id AND a.owner_id=s.owner_id AND a.id=s.resident_id
 WHERE s.id=$1 AND a.id=$2 AND s.meta->'automationScopes' IS NULL AND b.command_id IS NULL`,
		target, defaultCoordinatorID(project)).Scan(&count))
	if count != 2 {
		t.Fatal("both escalations should wait for the same coordinator's opening ACK", count)
	}
	node.request("POST", base+"/commands/"+cmd["id"].(string)+"/result", `{"ok":true}`, token, "", 200)
	msg := waitNodeCommand(t, node, base, token, "message")
	text := msg["payload"].(map[string]any)["text"].(string)
	if msg["sessionId"] != target || !strings.Contains(text, first) || !strings.Contains(text, second) || !strings.Contains(text, "Private question") {
		t.Fatal("coordinator should receive the delegated questions and both references")
	}
	node.request("POST", "/api/v1/sessions/"+target+"/messages/answer", fmt.Sprintf(`{"interactionId":%q,"answerText":"No"}`, first),
		payload["sessionToken"].(string), "2369c06e-d21c-4b26-97de-000000000002", 200)

	third := ask(3)
	advance(third)
	wait(third, "succeeded")
	checkCounts(1, 1)
	// An explicit legacy binding set after bootstrap takes precedence. A
	// subsequent pause of the project root must still stop automatic delivery.
	explicit, _ := open("Explicit")
	user.request("PATCH", "/api/v1/projects/"+project, fmt.Sprintf(`{"superAgentSessionId":%q}`, explicit), "", "2369c06e-d21c-4b26-97de-000000000004", 200)
	override := ask(5)
	advance(override)
	wait(override, "succeeded")
	require(t, app.state.QueryRow(ctx, `SELECT count(*) FROM aib_cp_session_receipts b JOIN aib_event_deliveries d ON d.id=b.receipt_id
 WHERE b.session_id=$1 AND b.kind='inbox' AND d.interaction_id=$2`, explicit, override).Scan(&count))
	if count != 1 {
		t.Fatal("the automatic coordinator masked a manually bound session")
	}
	user.request("PATCH", "/api/v1/resident-agents/"+defaultCoordinatorID(project), `{"enabled":false}`, "", "2369c06e-d21c-4b26-97de-000000000003", 200)
	paused := ask(4)
	advance(paused)
	if !strings.Contains(wait(paused, "skipped"), "paused") {
		t.Fatal("paused coordinator did not report why the reminder was skipped")
	}
	checkCounts(1, 1)
}
