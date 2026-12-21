package app

import (
	"fmt"
	"testing"

	"github.com/yttydcs/forkself/controller/internal/testkit"
)

func TestAppPostgresArchiveIdle(t *testing.T) {
	app, owner := serveApp(t, appTestConfig(t, testkit.Postgres(t)))
	owner.signIn("bootstrap", "archive@example.test", "")
	node, machine, token := extensionNode(t, owner)
	base := "/api/v1/machines/" + machine
	const sessions = "/api/v1/sessions/"
	const closeIdle = `{"closeIfIdle":true}`
	const success = `{"ok":true}`
	settle := func(command map[string]any, body string) {
		t.Helper()
		node.request("POST", base+"/commands/"+command["id"].(string)+"/result", body, token, "", 200)
	}
	open := func() string {
		t.Helper()
		id := owner.account("/api/v1/sessions", fmt.Sprintf(`{"machineId":%q,"harnessId":"codex","cwd":"/workspace","title":"Idle archive"}`, machine), 201)["id"].(string)
		settle(waitNodeCommand(t, node, base, token, "open"), success)
		return id
	}
	check := func(id, status string, archived bool) {
		t.Helper()
		_, value := owner.request("GET", sessions+id, "", "", "", 200)
		if value["status"] != status || (value["archivedAt"] != nil) != archived {
			t.Fatalf("wanted %s, archived=%v, got %v", status, archived, value)
		}
	}
	queue := func(id string) map[string]any {
		t.Helper()
		out := owner.account(sessions+id+"/archive", closeIdle, 202)
		if out["id"] != id || out["status"] != "closing" || out["archivedAt"] != nil || out["lastSequence"] == nil {
			t.Fatalf("unexpected pending view: %v", out)
		}
		cmd := waitNodeCommand(t, node, base, token, "close")
		if cmd["sessionId"] != id || len(cmd["payload"].(map[string]any)) != 0 || cmd["archiveOnClose"] != nil {
			t.Fatalf("unexpected Node close command: %v", cmd)
		}
		return cmd
	}
	blocked := func(id, body string) {
		t.Helper()
		out := owner.account(sessions+id+"/archive", body, 409)
		if out["error"].(map[string]any)["code"] != "SESSION_ACTIVE" {
			t.Fatalf("unexpected archive error: %v", out)
		}
	}

	id := open()
	project := owner.account("/api/v1/projects", `{"name":"Archive access"}`, 201)["id"].(string)
	invite := owner.account("/api/v1/projects/"+project+"/invitations", `{"role":"viewer"}`, 201)
	other := &client{testing: t, url: owner.url}
	other.signIn("register", "other-archive@example.test", invite["inviteToken"].(string))
	other.account(sessions+id+"/archive", closeIdle, 404)
	owner.account(sessions+id+"/archive", `{"closeIfIdle":"true"}`, 400)
	blocked(id, "{}")
	blocked(id, `{"closeIfIdle":false}`)
	check(id, "idle", false)
	cmd := queue(id)
	blocked(id, closeIdle)
	node.request("POST", base+"/sessions/"+id+"/events", `{"events":[{"eventId":"closed","type":"status","data":{"status":"closed"}}]}`, token, "", 200)
	check(id, "closed", false)
	settle(cmd, success)
	check(id, "closed", true)
	owner.account(sessions+id+"/unarchive", "{}", 200)
	settle(cmd, success)
	check(id, "closed", false)

	id = open()
	settle(queue(id), success)
	check(id, "closed", true)
	id = open()
	settle(queue(id), `{"ok":false,"error":"close failed"}`)
	check(id, "error", false)
	id = open()
	owner.account(sessions+id+"/close", "{}", 202)
	settle(waitNodeCommand(t, node, base, token, "close"), success)
	check(id, "closed", false)
	owner.account(sessions+id+"/archive", "{}", 200)
	check(id, "closed", true)

	id = open()
	exec := func(sql string) {
		t.Helper()
		_, err := app.state.Exec(t.Context(), sql, id)
		require(t, err)
	}
	exec(`UPDATE aib_cp_sessions SET status='running' WHERE id=$1`)
	blocked(id, closeIdle)
	check(id, "running", false)
	exec(`UPDATE aib_cp_sessions SET status='idle' WHERE id=$1`)
	exec(`INSERT INTO aib_cp_session_inbox(session_id,id,record) VALUES($1,'pending','{}')`)
	blocked(id, closeIdle)
	exec(`DELETE FROM aib_cp_session_inbox WHERE session_id=$1`)
	exec(`UPDATE aib_cp_sessions SET meta=jsonb_set(meta,'{session,caseId}','"case-test"') WHERE id=$1`)
	blocked(id, closeIdle)
	exec(`UPDATE aib_cp_sessions SET meta=jsonb_set(meta #- '{session,caseId}','{session,residentScope}','"personal"') WHERE id=$1`)
	blocked(id, closeIdle)
	exec(`UPDATE aib_cp_sessions SET meta=jsonb_set(meta #- '{session,residentScope}','{hibernated}','true') WHERE id=$1`)
	out := owner.account(sessions+id+"/archive", closeIdle, 200)
	if out["id"] != id || out["status"] != "closed" || out["archivedAt"] == nil {
		t.Fatalf("expected immediate archive for hibernation, got %v", out)
	}
	check(id, "closed", true)
	var queued bool
	require(t, app.state.QueryRow(t.Context(), `SELECT EXISTS(SELECT FROM aib_cp_commands WHERE session_id=$1 AND kind='close')`, id).Scan(&queued))
	if queued {
		t.Fatal("unexpected close command for a blocked or sleeping session")
	}
}
