package app

import (
	"fmt"
	"strings"
	"testing"

	"github.com/yttydcs/forkself/controller/internal/capabilities/messaging"
	"github.com/yttydcs/forkself/controller/internal/capabilities/scripts"
)

func TestResidentBindKeepsNativeThread(t *testing.T) {
	app, owner, node, base, token, project, open := setupWorkProject(t)
	id, secret := open("Existing conversation")
	node.request("POST", base+"/sessions/"+id+"/events", `{"events":[
		{"eventId":"native","type":"native_session","data":{"nativeSessionId":"original"}},
		{"eventId":"answer","type":"assistant_message","text":"Keep this answer."}
	]}`, token, "", 200)
	const route = "/api/v1/resident-agents"
	bind := func(id, extra string) string {
		return fmt.Sprintf(`{"projectId":%q,"name":"Maintainer","bindSessionId":%q%s}`, project, id, extra)
	}
	owner.account(route, bind(id, `,"openSession":true`), 400)
	owner.account(route, bind(id, `,"personalMemoryWrite":true`), 400)
	owner.account(route, bind(id, `,"memoryLibraryBindings":[{"libraryId":"memlib_foreign","mode":"write"}]`), 403)
	owner.account(route, bind(id, `,"memoryLibraryBindings":[{"libraryId":"memlib_a","mode":"read"},{"libraryId":"memlib_a","mode":"write"}]`), 400)
	owner.account(route, fmt.Sprintf(`{"name":"Personal","bindSessionId":%q}`, id), 404)
	restricted, _ := open("Configuration only")
	_, err := app.state.Exec(t.Context(), `UPDATE aib_cp_sessions SET meta=jsonb_set(meta,'{automationScopes}','["automation_config"]') WHERE id=$1`, restricted)
	require(t, err)
	owner.account(route, bind(restricted, ""), 409)
	invitation := owner.account("/api/v1/projects/"+project+"/invitations", `{"role":"admin","permanent":true}`, 201)
	other := &client{testing: t, url: owner.url}
	other.signIn("register", "resident-admin@example.test", invitation["inviteToken"].(string))
	other.account(route, bind(id, ""), 404)
	const key = "aa0c6414-0fc5-47cd-b438-8200f7cd03e3"
	_, result := owner.request("POST", route, bind(id, ""), "", key, 201)
	_, retry := owner.request("POST", route, bind(id, ""), "", key, 201)
	agent := result["agent"].(map[string]any)
	if agent["activeSessionId"] != id || agent["epoch"] != 1.0 || agent["harnessId"] != "codex" || agent["cwd"] != "/workspace" ||
		agent["id"] != retry["agent"].(map[string]any)["id"] {
		t.Fatal("binding changed identity or runtime configuration", agent)
	}
	owner.account(route, bind(id, ""), 409)
	path := route + "/" + agent["id"].(string)
	for range 2 {
		v := owner.account(path+"/ensure-session", "{}", 200)["session"].(map[string]any)
		if v["id"] != id || v["residentEpoch"] != 1.0 || v["nativeSessionId"] != "original" {
			t.Fatal("ensure did not reuse the original thread", v)
		}
	}
	s, err := app.control.Sessions.Runtime(t.Context(), secret)
	require(t, err)
	if s.ResidentID != agent["id"] || s.ResidentScope != "project" || s.NativeSessionID != "original" || s.ProjectID != project {
		t.Fatal("original credential lost its session", s.ID)
	}
	var opens, messages, answers int
	require(t, app.state.QueryRow(t.Context(), `SELECT count(*) FILTER (WHERE kind='open'),count(*) FILTER (WHERE kind='message'),
	 (SELECT count(*) FROM aib_cp_session_events WHERE session_id=$1 AND event_id='answer')
	 FROM aib_cp_commands WHERE session_id=$1`, id).Scan(&opens, &messages, &answers))
	if opens != 1 || messages != 0 || answers != 1 {
		t.Fatalf("bind opened %d threads, sent %d messages, preserved %d answers", opens, messages, answers)
	}
	owner.request("PATCH", path, `{"name":"Maintainer 2"}`, "", "fc9b5b08-cece-419a-83c8-821a82ce0c15", 200)
	session := "/api/v1/sessions/" + id
	other.request("GET", session, "", "", "", 404)
	for _, list := range []string{"/api/v1/sessions", route} {
		_, results := other.request("GET", list+"?projectId="+project, "", "", "", 200)
		if strings.Contains(fmt.Sprint(results), id) {
			t.Fatalf("binding published a private conversation through %s", list)
		}
	}
	share := owner.account(session+"/shares", `{"scope":"project","audience":"all","contentMode":"live","permission":"read"}`, 201)["share"].(map[string]any)["id"].(string)
	other.request("GET", session, "", "", "", 200)
	next := owner.account(path+"/rollover", `{"expectedEpoch":1}`, 200)["session"].(map[string]any)["id"].(string)
	other.request("GET", "/api/v1/sessions/"+next, "", "", "", 200)
	owner.account(session+"/shares/"+share+"/revoke", "{}", 200)
	other.request("GET", session, "", "", "", 404)
	other.request("GET", "/api/v1/sessions/"+next, "", "", "", 404)
	shared := owner.account(route, fmt.Sprintf(`{"projectId":%q,"machineId":%q,"name":"Team","harnessId":"codex","cwd":"/workspace","openSession":true}`, project, s.MachineID), 201)
	sharedID := shared["session"].(map[string]any)["id"].(string)
	other.request("GET", "/api/v1/sessions/"+sharedID, "", "", "", 200)
	_, roles := other.request("GET", route+"?projectId="+project, "", "", "", 200)
	if !strings.Contains(fmt.Sprint(roles), sharedID) || strings.Contains(fmt.Sprint(roles), next) {
		t.Fatal("expected only the explicitly created project role to be public to members")
	}
}

func TestResidentBindDelegatedConversation(t *testing.T) {
	app, owner, node, base, token, project, open := setupWorkProject(t)
	parent, caller := open("Coordinator")
	start := owner.account("/api/v1/sessions/"+parent+"/messages", `{"text":"Start the Case"}`, 202)
	node.request("POST", base+"/sessions/"+parent+"/events", `{"events":[{"eventId":"begin","type":"status","data":{"status":"running"}}]}`, token, "", 200)
	node.request("POST", base+"/commands/"+start["commandId"].(string)+"/result", `{"ok":true}`, token, "", 200)
	_, created := node.request("POST", "/api/v1/runtime/work-cases", `{"title":"Report","objective":"Delegate","maxSessions":2}`, caller, "3229b134-c27e-4838-b46e-c30956d181eb", 201)
	caseID := created["case"].(map[string]any)["id"].(string)
	_, reply := node.request("POST", "/api/v1/runtime/sessions/start", `{"title":"Analyst","harnessId":"codex","prompt":"Prepare a report"}`, caller, "81253f07-1c7f-486c-a5f3-08b276df2b5a", 201)
	child := reply["session"].(map[string]any)["id"].(string)
	cmd := waitNodeCommand(t, node, base, token, "open")
	secret := cmd["payload"].(map[string]any)["sessionToken"].(string)
	node.request("POST", base+"/commands/"+cmd["id"].(string)+"/result", `{"ok":true}`, token, "", 200)
	msg := waitNodeCommand(t, node, base, token, "message")
	node.request("POST", base+"/sessions/"+child+"/events", `{"events":[{"eventId":"begin","type":"status","data":{"status":"running"}}]}`, token, "", 200)

	const route = "/api/v1/resident-agents"
	bind := func(extra string, status int) map[string]any {
		t.Helper()
		return owner.account(route, fmt.Sprintf(`{"projectId":%q,"name":"Analyst","bindSessionId":%q%s}`, project, child, extra), status)
	}
	exec := func(query, id string) {
		t.Helper()
		_, err := app.state.Exec(t.Context(), query, id)
		require(t, err)
	}
	exec(`UPDATE aib_cp_sessions SET meta=jsonb_set(meta,'{session,caseRole}','"reviewer"') WHERE id=$1`, parent)
	bind("", 409)
	exec(`UPDATE aib_cp_sessions SET meta=(meta#-'{session,caseRole}')||'{"automationScopes":[]}' WHERE id=$1`, parent)
	bind("", 409)
	exec(`UPDATE aib_cp_sessions SET meta=meta-'automationScopes' WHERE id=$1`, parent)
	exec(`UPDATE aib_cp_workspaces SET needs_rebuild=true WHERE id=(SELECT workspace_id FROM aib_cp_sessions WHERE id=$1)`, child)
	bind("", 409)
	exec(`UPDATE aib_cp_workspaces SET needs_rebuild=false WHERE id=(SELECT workspace_id FROM aib_cp_sessions WHERE id=$1)`, child)
	bind(`,"automationScopes":["automation_config"]`, 400)
	bind(`,"roleKind":"router"`, 400)
	exec(`UPDATE aib_cp_sessions SET meta=jsonb_set(jsonb_set(meta,'{session,autoApprove}','true'),'{session,residentManagement}','true') WHERE id=$1`, child)
	agent := bind("", 201)["agent"].(map[string]any)
	s, err := app.control.Sessions.Runtime(t.Context(), secret)
	require(t, err)
	if s.ID != child || s.ParentSessionID != parent || s.DelegationDepth != 1 || s.ResidentID != agent["id"] ||
		s.ActiveWorkCaseID != caseID || s.AutomationScopes != nil || !s.AutoApprove || s.ResidentManagement {
		t.Fatal("promotion lost the delegated turn or changed its permissions")
	}
	var watches, opens, messages int
	require(t, app.state.QueryRow(t.Context(), `SELECT (SELECT count(*) FROM aib_cp_session_watches WHERE session_id=$1 AND watcher_session_id=$2),
		count(*) FILTER (WHERE kind='open'),count(*) FILTER (WHERE kind='message') FROM aib_cp_commands WHERE session_id=$1`, child, parent).Scan(&watches, &opens, &messages))
	if watches != 1 || opens != 1 || messages != 1 {
		t.Fatalf("expected one watch, open and prompt, got %d, %d, %d", watches, opens, messages)
	}
	node.request("POST", base+"/commands/"+msg["id"].(string)+"/result", `{"ok":true}`, token, "", 200)
	path := route + "/" + agent["id"].(string)
	next := owner.account(path+"/rollover", `{"expectedEpoch":1}`, 200)["session"].(map[string]any)
	if next["parentSessionId"] != parent || next["delegationDepth"] != 1.0 || next["autoApprove"] == true || next["residentManagement"] == true {
		t.Fatal("a new conversation reset the delegation lineage or inherited a session-specific grant")
	}
}

func TestResidentBindPersonalChildRequiresSeparateGrant(t *testing.T) {
	_, owner, node, base, token, _, _ := setupWorkProject(t)
	machine := strings.TrimPrefix(base, "/api/v1/machines/")
	owner.account("/api/v1/sessions", fmt.Sprintf(`{"machineId":%q,"harnessId":"codex","cwd":"/workspace","title":"Assistant"}`, machine), 201)
	cmd := waitNodeCommand(t, node, base, token, "open")
	node.request("POST", base+"/commands/"+cmd["id"].(string)+"/result", `{"ok":true}`, token, "", 200)
	caller := cmd["payload"].(map[string]any)["sessionToken"].(string)
	_, reply := node.request("POST", "/api/v1/runtime/sessions/start", `{"title":"Notes","harnessId":"codex","prompt":"Check the notes"}`, caller, "652d60ca-4c58-49ac-8d7d-c98f98ad9f40", 201)
	id := reply["session"].(map[string]any)["id"].(string)
	const route = "/api/v1/resident-agents"
	owner.account(route, fmt.Sprintf(`{"name":"Notes","roleKind":"router","bindSessionId":%q,"personalMemoryWrite":true}`, id), 400)
	role := owner.account(route, fmt.Sprintf(`{"name":"Notes","bindSessionId":%q}`, id), 201)["agent"].(map[string]any)
	path := route + "/" + role["id"].(string)
	owner.request("PATCH", path, `{"name":"Meeting notes"}`, "", "5be1aed5-7d1d-441f-8aaf-f15dfb87da51", 200)
	owner.request("PATCH", path, `{"roleKind":"router","personalMemoryWrite":true,"automationScopes":["project_delegate"]}`, "", "d54cedcb-aec7-49f0-9943-7c8a7f16c940", 200)
}

func TestResidentBindPersonalGrantOnExistingConversation(t *testing.T) {
	app, owner, node, base, token, _, _ := setupWorkProject(t)
	machine := strings.TrimPrefix(base, "/api/v1/machines/")
	id := owner.account("/api/v1/sessions", fmt.Sprintf(`{"machineId":%q,"harnessId":"codex","cwd":"/workspace","title":"Assistant"}`, machine), 201)["id"].(string)
	cmd := waitNodeCommand(t, node, base, token, "open")
	node.request("POST", base+"/commands/"+cmd["id"].(string)+"/result", `{"ok":true}`, token, "", 200)
	secret := cmd["payload"].(map[string]any)["sessionToken"].(string)
	role := owner.account("/api/v1/resident-agents", fmt.Sprintf(`{"name":"Assistant","roleKind":"router","bindSessionId":%q,"personalMemoryWrite":true}`, id), 201)["agent"].(map[string]any)
	path := "/api/v1/resident-agents/" + role["id"].(string)
	const projects = "/api/v1/runtime/my/projects"
	node.request("GET", projects, "", secret, "", 403)
	owner.request("PATCH", path, `{"automationScopes":["project_delegate"]}`, "", "06dafb0b-5f8a-41ed-842c-f2271e77fd9f", 200)
	node.request("GET", projects, "", secret, "", 200)
	owner.request("PATCH", path, `{"roleKind":"specialist"}`, "", "1f215ead-f6a7-4369-baeb-733675e7a135", 400)
	owner.request("PATCH", path, `{"automationScopes":[]}`, "", "d5cd9797-4909-4ae5-8a97-e1962cc8cd20", 200)
	node.request("GET", projects, "", secret, "", 403)
	s, err := app.control.Sessions.Runtime(t.Context(), secret)
	require(t, err)
	if s.ID != id || s.ResidentScope != "personal" || s.AutomationScopes == nil || len(*s.AutomationScopes) != 0 {
		t.Fatal("the grant change replaced the conversation or left an unrestricted credential")
	}
}

func TestResidentBindKeepsOriginalTimerRecipient(t *testing.T) {
	app, owner, node, base, token, project, open := setupWorkProject(t)
	id, secret := open("Daily report")
	_, out := node.request("POST", timerAPI, `{"message":"Check yesterday's report","cron":"0 10 * * *" }`, secret, "3a033c64-120b-475b-90ed-81c199be5652", 201)
	timer := out["timer"].(map[string]any)
	if timer["targetKind"] != "session" || timer["targetId"] != id {
		t.Fatal(timer)
	}
	agent := owner.account("/api/v1/resident-agents", fmt.Sprintf(`{"projectId":%q,"name":"Daily","bindSessionId":%q}`, project, id), 201)["agent"].(map[string]any)
	advance := func() {
		t.Helper()
		_, err := app.state.Exec(t.Context(), `UPDATE aib_message_timers SET next_fire_at=now()-interval '1 second' WHERE id=$1`, timer["id"])
		require(t, err)
		timers := messaging.Timers{Store: app.messageStore, NextCron: scripts.NextCronFire, Authorized: timerAuthorized}
		require(t, timers.Advance(t.Context()))
	}
	advance()
	cmd := waitNodeCommand(t, node, base, token, "message")
	if cmd["sessionId"] != id || !strings.Contains(fmt.Sprint(cmd["payload"]), "Check yesterday's report") {
		t.Fatal("original timer no longer delivered to the promoted conversation", cmd)
	}
	role := "/api/v1/resident-agents/" + agent["id"].(string)
	blocked := owner.account(role+"/rollover", `{"expectedEpoch":1}`, 409)
	if blocked["error"].(map[string]any)["code"] != "RESIDENT_MESSAGE_IN_FLIGHT" {
		t.Fatal("an unacknowledged timer must stay with the original conversation", blocked)
	}
	node.request("POST", base+"/commands/"+cmd["id"].(string)+"/result", `{"ok":true}`, token, "", 200)
	owner.account(role+"/rollover", `{"expectedEpoch":1}`, 200)
	advance()
	_, list := owner.request("GET", "/api/v1/projects/"+project+"/timers", "", "", "", 200)
	current := list["timers"].([]any)[0].(map[string]any)
	if current["targetKind"] != "session" || current["targetId"] != id || current["status"] != "disabled" {
		t.Fatal("session-only timer silently changed recipient", current)
	}
}

func TestResidentDisableBeforeOpening(t *testing.T) {
	app, owner, node, base, token, project, _ := setupWorkProject(t)
	input := fmt.Sprintf(`{"projectId":%q,"name":"Review","machineId":%q,"harnessId":"codex","cwd":"/workspace","openSession":true,"instructions":"This assignment was withdrawn."}`, project, strings.TrimPrefix(base, "/api/v1/machines/"))
	v := owner.account("/api/v1/resident-agents", input, 201)
	role := "/api/v1/resident-agents/" + v["agent"].(map[string]any)["id"].(string)
	id := v["session"].(map[string]any)["id"].(string)
	cmd := waitNodeCommand(t, node, base, token, "open")
	checkIntro := func(want int) {
		t.Helper()
		var count int
		require(t, app.state.QueryRow(t.Context(), `SELECT (SELECT count(*) FROM aib_cp_session_inbox WHERE session_id=$1 AND record->>'source'='resident')+
		 (SELECT count(*) FROM aib_cp_commands WHERE session_id=$1 AND kind='message')`, id).Scan(&count))
		if count != want {
			t.Fatalf("expected %d role prompts, got %d", want, count)
		}
	}
	checkIntro(1)
	owner.request("PATCH", role, `{"enabled":false}`, "", "85bd3fc1-8865-4248-9940-ed1645cc18af", 200)
	checkIntro(0)
	node.request("POST", base+"/commands/"+cmd["id"].(string)+"/result", `{"ok":true}`, token, "", 200)
	owner.request("PATCH", role, `{"enabled":true}`, "", "5d9a5dca-a46d-4b83-a629-395781c1da59", 200)
	checkIntro(0)
}

func TestResidentInstructionsAndHandoff(t *testing.T) {
	app, owner, node, base, token, project, _ := setupWorkProject(t)
	input := fmt.Sprintf(`{"projectId":%q,"name":"Review","machineId":%q,"harnessId":"codex","cwd":"/workspace","openSession":true,"instructions":"Check the current report."}`, project, strings.TrimPrefix(base, "/api/v1/machines/"))
	v := owner.account("/api/v1/resident-agents", input, 201)
	role := "/api/v1/resident-agents/" + v["agent"].(map[string]any)["id"].(string)
	old := v["session"].(map[string]any)["id"].(string)
	start := func(id string) string {
		t.Helper()
		var text string
		for _, kind := range []string{"open", "message"} {
			cmd := waitNodeCommand(t, node, base, token, kind)
			if cmd["sessionId"] != id {
				t.Fatal("unexpected resident conversation")
			}
			payload := cmd["payload"].(map[string]any)
			if kind == "open" && payload["projectId"] != project {
				t.Fatal("project lost when opening resident conversation")
			}
			if kind == "message" {
				text = payload["text"].(string)
				if payload["controllerMessage"] != true {
					t.Fatal("assignment should have a platform sender")
				}
				if id == old {
					blocked := owner.account(role+"/rollover", `{"expectedEpoch":1}`, 409)
					if blocked["error"].(map[string]any)["code"] != "RESIDENT_MESSAGE_IN_FLIGHT" {
						t.Fatal("role introduction was still in flight", blocked)
					}
				}
			}
			node.request("POST", base+"/commands/"+cmd["id"].(string)+"/result", `{"ok":true}`, token, "", 200)
		}
		var count int
		require(t, app.state.QueryRow(t.Context(), `SELECT count(*) FROM aib_cp_session_events WHERE session_id=$1
		 AND event_json#>>'{data,source}'='resident'`, id).Scan(&count))
		if count != 1 {
			t.Fatalf("expected one role introduction, got %d", count)
		}
		return text
	}
	if got := start(old); got != "Check the current report." {
		t.Fatal(got)
	}
	node.request("POST", base+"/sessions/"+old+"/events", `{"events":[
		{"eventId":"delta","type":"assistant_delta","text":"Only page two remains."},
		{"eventId":"answer","type":"assistant_message","text":"Only page two remains."},
		{"eventId":"idle","type":"status","data":{"status":"idle"}}
	]}`, token, "", 200)
	res := owner.account(role+"/rollover", `{"expectedEpoch":1,"note":"Verify the last result."}`, 200)
	next := res["session"].(map[string]any)["id"].(string)
	prompt := start(next)
	if next == old || !strings.Contains(prompt, old) || strings.Count(prompt, "Only page two remains.") != 1 ||
		!strings.Contains(prompt, "Verify the last result.") || strings.Count(prompt, "Check the current report.") != 1 {
		t.Fatalf("missing or repeated handoff context: %q", prompt)
	}
	owner.account(role+"/rollover", `{"expectedEpoch":1}`, 409)
	node.request("POST", base+"/sessions/"+next+"/events", `{"events":[
		{"eventId":"delta1","type":"assistant_delta","text":"Finished "},
		{"eventId":"delta2","type":"assistant_delta","text":"the report."},
		{"eventId":"idle2","type":"status","data":{"status":"idle"}}
	]}`, token, "", 200)
	res = owner.account(role+"/rollover", `{"expectedEpoch":2}`, 200)
	prompt = start(res["session"].(map[string]any)["id"].(string))
	if !strings.Contains(prompt, "Finished the report.") || strings.Contains(prompt, "Only page two remains.") {
		t.Fatalf("streaming result missing or earlier introduction leaked: %q", prompt)
	}
}

func TestResidentCaseOwnerFollowsOnlyExplicitBindings(t *testing.T) {
	app, owner, node, machine, token, project, open := setupWorkProject(t)
	id, _ := open("Lead")
	// Keep Case notices queued until the handover, independent of worker timing.
	node.request("POST", machine+"/sessions/"+id+"/events", `{"events":[{"eventId":"busy","type":"status","data":{"status":"running"}}]}`, token, "", 200)
	dev, secret := open("Developer")
	role := owner.account("/api/v1/resident-agents", fmt.Sprintf(`{"projectId":%q,"name":"Lead","bindSessionId":%q}`, project, id), 201)["agent"].(map[string]any)["id"].(string)
	const cases = "/api/v1/work-cases"
	create := func(extra string, status int) map[string]any {
		t.Helper()
		body := fmt.Sprintf(`{"title":"Audit","objective":"Audit the project","projectId":%q,%s}`, project, extra)
		reply := owner.account(cases, body, status)
		if status == 201 {
			return reply["case"].(map[string]any)
		}
		return nil
	}
	pin := fmt.Sprintf(`"ownerSessionId":%q`, id)
	bind := fmt.Sprintf(`"ownerResidentId":%q`, role)
	create(pin+","+bind, 400)
	create(`"ownerResidentId":"agt_unknown"`, 422)
	bound, pinned, paused := create(bind, 201), create(pin, 201), create(pin, 201)
	if bound["ownerSessionId"] != id || bound["ownerResidentId"] != role {
		t.Fatal(bound)
	}
	path := cases + "/" + paused["id"].(string) + "/manage"
	paused = owner.account(path, fmt.Sprintf(`{"action":"assign_owner","expectedVersion":%.0f,%s}`, paused["version"], bind), 200)["case"].(map[string]any)
	owner.account(path, fmt.Sprintf(`{"action":"pause","expectedVersion":%.0f}`, paused["version"]), 200)
	taskPath := cases + "/" + bound["id"].(string) + "/tasks"
	task := owner.account(taskPath, fmt.Sprintf(`{"title":"Repair","assigneeSessionId":%q,"reviewers":[{"key":"security","sessionId":%q}]}`, dev, id), 200)["tasks"].([]any)[0].(map[string]any)
	submit := fmt.Sprintf(`{"expectedVersion":%.0f,"summary":"Repaired","artifactRef":%q}`, task["version"], strings.Repeat("a", 40))
	node.request("POST", strings.Replace(taskPath, "/api/v1/", "/api/v1/runtime/", 1)+"/"+task["id"].(string)+"/submissions", submit, secret, "44365009-f629-4af3-a02f-e924303d5e14", 200)
	base := "/api/v1/resident-agents/" + role
	next := owner.account(base+"/rollover", `{"expectedEpoch":1}`, 200)["session"].(map[string]any)["id"].(string)
	for _, item := range []map[string]any{bound, pinned, paused} {
		_, result := owner.request("GET", cases+"/"+item["id"].(string), "", "", "", 200)
		card := result["case"].(map[string]any)
		if item["id"] == pinned["id"] {
			if card["ownerSessionId"] != id || card["ownerResidentId"] != nil {
				t.Fatal("session-only owner moved", card)
			}
		} else if card["ownerSessionId"] != next || card["ownerResidentId"] != role {
			t.Fatal("role owner did not move", card)
		}
		if item["id"] == paused["id"] && card["status"] != "paused" {
			t.Fatal("paused case was resumed")
		}
	}
	var reviewPinned bool
	require(t, app.state.QueryRow(t.Context(), `SELECT original_session_id=$1 AND assigned_session_id=$1 AND status='pending'
	 FROM aib_work_reviews WHERE case_id=$2`, id, bound["id"]).Scan(&reviewPinned))
	if !reviewPinned {
		t.Fatal("new role holder inherited a review")
	}
	owner.account(base+"/delete", "{}", 409)
}

func TestResidentCaseProtectsRoleAcrossSessionClose(t *testing.T) {
	_, owner, node, base, token, project, open := setupWorkProject(t)
	id, _ := open("Lead")
	const roles = "/api/v1/resident-agents"
	role := owner.account(roles, fmt.Sprintf(`{"projectId":%q,"name":"Lead","bindSessionId":%q}`, project, id), 201)["agent"].(map[string]any)["id"].(string)
	path := roles + "/" + role
	disable := func(n int, status int) {
		t.Helper()
		owner.request("PATCH", path, `{"enabled":false}`, "", fmt.Sprintf("84073438-1a6d-4580-aa53-%012d", n), status)
	}
	const cases = "/api/v1/work-cases"
	body := fmt.Sprintf(`{"title":"Follow-up","objective":"Check the report","projectId":%q,"ownerResidentId":%q}`, project, role)
	card := owner.account(cases, body, 201)["case"].(map[string]any)
	casePath := cases + "/" + card["id"].(string)
	disable(1, 409)
	owner.account(casePath+"/manage", fmt.Sprintf(`{"action":"pause","expectedVersion":%.0f}`, card["version"]), 200)
	disable(2, 409)
	owner.account("/api/v1/sessions/"+id+"/close", "{}", 202)
	closeCommand := waitNodeCommand(t, node, base, token, "close")
	node.request("POST", base+"/commands/"+closeCommand["id"].(string)+"/result", `{"ok":true}`, token, "", 200)
	disable(3, 409)
	owner.account(path+"/delete", "{}", 409)

	ensure := path + "/ensure-session"
	result := owner.account(ensure, "{}", 200)
	next := result["session"].(map[string]any)["id"].(string)
	if next == id || result["agent"].(map[string]any)["epoch"] != 2.0 || owner.account(ensure, "{}", 200)["session"].(map[string]any)["id"] != next {
		t.Fatal("ensuring a closed role must open one replacement and keep it")
	}
	_, view := owner.request("GET", casePath, "", "", "", 200)
	card = view["case"].(map[string]any)
	if card["ownerSessionId"] != next || card["ownerResidentId"] != role || card["status"] != "paused" {
		t.Fatal("the paused Case did not follow the replacement conversation", card)
	}
	disable(4, 409)
	// Pinning the very same Session drops only the role dependency.
	pin := fmt.Sprintf(`{"action":"assign_owner","sessionId":%q,"expectedVersion":%.0f}`, next, card["version"])
	owner.account(casePath+"/manage", pin, 200)
	disable(5, 200)
	owner.account(cases, body, 422)
	_, view = owner.request("GET", casePath, "", "", "", 200)
	card = view["case"].(map[string]any)
	if card["ownerSessionId"] != next || card["ownerResidentId"] != nil {
		t.Fatal("disabling the role changed the pinned Session owner", card)
	}
}
