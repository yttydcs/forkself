package app

import (
	"strings"
	"testing"
)

func TestAppPostgresMessageResumesStandalone(t *testing.T) {
	a, owner, node, base, token, project, open := setupWorkProject(t)
	session, oldToken := open("Reconnect")
	ack := func(cmd map[string]any) {
		t.Helper()
		node.request("POST", base+"/commands/"+cmd["id"].(string)+"/result", `{"ok":true}`, token, "", 200)
	}
	events := base + "/sessions/" + session + "/events"
	node.request("POST", events, `{"events":[
		{"eventId":"cap","type":"capabilities","data":{"prompt":true,"resume":true}},
		{"eventId":"native","type":"native_session","data":{"nativeSessionId":"original-thread"}},
		{"eventId":"stop","type":"status","data":{"status":"interrupted","reason":"execution_interrupted"}}
	]}`, token, "", 200)
	report := strings.Replace(workerReport(owner.url, "replacement"), `"name":"Worker",`, "", 1)
	node.request("POST", base+"/heartbeat", report, token, "", 200)

	path := "/api/v1/sessions/" + session + "/messages"
	key := "a7c44144-bd1a-4a71-93c2-ab788959111e"
	body := `{"text":"the new instruction"}`
	_, sent := owner.request("POST", path, body, "", key, 202)
	_, retry := owner.request("POST", path, body, "", key, 202)
	if sent["queued"] != true || sent["envelopeId"] == nil || retry["envelopeId"] != sent["envelopeId"] {
		t.Fatal("retry must return the original queued message")
	}
	resume := waitNodeCommand(t, node, base, token, "open")
	payload := resume["payload"].(map[string]any)
	if resume["sessionId"] != session || payload["resumeSessionId"] != "original-thread" || payload["cwd"] != "/workspace" || payload["scopeCwd"] != "/workspace" || payload["projectId"] != project || payload["suppressReplay"] != true {
		t.Fatal("the original project session must resume with its workspace and settings")
	}
	fresh, _ := payload["sessionToken"].(string)
	if fresh == "" || fresh == oldToken {
		t.Fatal("runtime token was not rotated")
	}
	checkCounts := func(messages int) {
		t.Helper()
		var opened, sent int
		require(t, a.state.QueryRow(t.Context(), `SELECT count(*) FILTER (WHERE kind='open'),count(*) FILTER (WHERE kind='message') FROM aib_cp_commands WHERE session_id=$1 AND instance_id='replacement'`, session).Scan(&opened, &sent))
		if opened != 1 || sent != messages {
			t.Fatalf("got %d resume opens, %d messages, expected 1 and %d", opened, sent, messages)
		}
	}
	checkCounts(0)
	ack(resume)
	actor, err := a.runtimeTableActor(t.Context(), fresh, true)
	require(t, err)
	if actor.SessionID != session || actor.RuntimeProject == nil || *actor.RuntimeProject != project {
		t.Fatal("lost project authority on resume")
	}
	if _, err := a.runtimeTableActor(t.Context(), oldToken, false); err == nil {
		t.Fatal("old token still valid")
	}
	msg := waitNodeCommand(t, node, base, token, "message")
	if msg["sessionId"] != session || msg["payload"].(map[string]any)["text"] != "the new instruction" {
		t.Fatal("the new instruction was not dispatched to the resumed session")
	}
	ack(msg)
	owner.request("POST", path, body, "", key, 202)
	checkCounts(1)
}

func TestAppPostgresStandaloneResumeGuards(t *testing.T) {
	a, owner, node, base, token, _, open := setupWorkProject(t)
	id, _ := open("Recovery guards")
	path := "/api/v1/sessions/" + id + "/messages"
	node.request("POST", base+"/sessions/"+id+"/events", `{"events":[
		{"eventId":"cap","type":"capabilities","data":{"prompt":true,"resume":true}},
		{"eventId":"native","type":"native_session","data":{"nativeSessionId":"same-instance"}},
		{"eventId":"stop","type":"status","data":{"status":"interrupted","reason":"harness_exited"}}
	]}`, token, "", 200)
	checkStopped := func() {
		t.Helper()
		var status string
		var pending, opens int
		require(t, a.state.QueryRow(t.Context(), `SELECT status,
			(SELECT count(*) FROM aib_cp_session_inbox WHERE session_id=$1),
			(SELECT count(*) FROM aib_cp_commands WHERE session_id=$1 AND kind='open')
			FROM aib_cp_sessions WHERE id=$1`, id).Scan(&status, &pending, &opens))
		if status != "interrupted" || pending != 0 || opens != 1 {
			t.Fatalf("unexpected recovery after denied request: %s, %d entries, %d opens", status, pending, opens)
		}
	}
	update := func(sql string) {
		t.Helper()
		_, err := a.state.Exec(t.Context(), sql, id)
		require(t, err)
	}
	body := `{"text":"resume on the same node","queueIfBusy":true}`
	update(`UPDATE aib_cp_workspaces SET needs_rebuild=true WHERE id=(SELECT workspace_id FROM aib_cp_sessions WHERE id=$1)`)
	owner.account(path, body, 403)
	checkStopped()
	update(`UPDATE aib_cp_workspaces SET needs_rebuild=false WHERE id=(SELECT workspace_id FROM aib_cp_sessions WHERE id=$1)`)
	update(`UPDATE aib_cp_sessions SET meta=jsonb_set(meta,'{session,configState}','"unknown"') WHERE id=$1`)
	owner.account(path, body, 409)
	checkStopped()
	update(`UPDATE aib_cp_sessions SET meta=meta #- '{session,configState}', archived_at=now() WHERE id=$1`)
	owner.account(path, body, 409)
	checkStopped()
	update(`UPDATE aib_cp_sessions SET archived_at=NULL WHERE id=$1`)
	owner.account(path, body, 202)
	cmd := waitNodeCommand(t, node, base, token, "open")
	if cmd["payload"].(map[string]any)["resumeSessionId"] != "same-instance" {
		t.Fatal("did not reopen on the original instance")
	}
	node.request("POST", base+"/commands/"+cmd["id"].(string)+"/result", `{"ok":false,"error":"native history unavailable"}`, token, "", 200)
	var status string
	var messages, queued int
	require(t, a.state.QueryRow(t.Context(), `SELECT status,
		(SELECT count(*) FROM aib_cp_commands WHERE session_id=$1 AND kind='message'),
		(SELECT count(*) FROM aib_cp_session_inbox WHERE session_id=$1 AND command_id IS NULL)
		FROM aib_cp_sessions WHERE id=$1`, id).Scan(&status, &messages, &queued))
	if status != "error" || messages != 0 || queued != 1 {
		t.Fatalf("failed native open must retain the undelivered message: %s, %d sent, %d queued", status, messages, queued)
	}
}
