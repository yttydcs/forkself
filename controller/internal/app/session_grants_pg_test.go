package app

import (
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/control/sessions"
	"github.com/yttydcs/forkself/controller/internal/pgutil"
)

func TestSessionGrantsPG(t *testing.T) {
	ctx := t.Context()
	app, owner, node, _, _, _, open := setupWorkProject(t)
	sid, token := open("Grant target")
	_, isolated := open("Separate")
	app.cancel()
	app.workers.Wait()
	const grants = "/api/v1/session-grants"
	const path = "/api/v1/runtime/automation/"
	const inventory = path + "discover?scope=system&kind=channels"
	const local = path + "discover?kind=channels"
	const channels = "/api/v1/channels"
	list := func() map[string]any {
		t.Helper()
		_, out := owner.request("GET", grants, "", "", "", 200)
		return out
	}
	put := func(cap, mode string, status int) {
		t.Helper()
		owner.request("PUT", grants, fmt.Sprintf(`{"kind":"session","id":%q,"capability":%q,"mode":%q}`, sid, cap, mode), "", "", status)
	}
	ask := func(cap, duration string, status int) map[string]any {
		t.Helper()
		_, out := node.request("POST", path+"request-access", fmt.Sprintf(`{"capability":%q,"duration":%q}`, cap, duration), token, "", status)
		return out
	}
	read := func(p string, status int) {
		t.Helper()
		node.request("GET", p, "", token, "", status)
	}
	respond := func(id string, status int) {
		t.Helper()
		owner.account("/api/v1/messages/interactions/"+id+"/respond", `{"optionId":"always","via":"web"}`, status)
	}
	init := list()
	if !strings.Contains(fmt.Sprint(init["subjects"]), "Grant target") || !strings.Contains(fmt.Sprint(init["capabilities"]), "platform.inspect") {
		t.Fatal(init)
	}
	node.request("GET", grants, "", token, "", 403)
	node.request("PUT", grants, `{"kind":"session","id":"test","capability":"automation_config","mode":"always"}`, token, "", 403)
	put("all", "always", 400)
	put("messages.inspect", "forever", 400)
	ask("all", "hour", 400)
	ask("messages.inspect", "week", 400)
	read(channels, 403)
	put("messages.inspect", "hour", 200)
	read(channels, 200)
	read(local, 403)
	node.request("GET", channels, "", isolated, "", 403)
	if g := list()["grants"].([]any); len(g) != 1 || g[0].(map[string]any)["expiresAt"] == nil {
		t.Fatal(g)
	}
	if ask("messages.inspect", "hour", 200)["status"] != "granted" {
		t.Fatal("preset ignored")
	}
	id := ask("messages.inspect", "always", 200)["interactionId"].(string)
	put("messages.inspect", "revoke", 200)
	respond(id, 409)
	read(channels, 403)
	id = ask("messages.inspect", "always", 200)["interactionId"].(string)
	respond(id, 200)
	read(channels, 200)
	if ask("messages.inspect", "always", 200)["status"] != "granted" {
		t.Fatal("permanent grant ignored")
	}
	put("messages.inspect", "revoke", 200)
	read(channels, 403)
	id = ask("messages.inspect", "hour", 200)["interactionId"].(string)
	put("messages.inspect", "hour", 200)
	put("messages.inspect", "hour", 200)
	respond(id, 409)
	var notices int
	require(t, app.state.QueryRow(ctx, `SELECT count(*) FROM aib_cp_session_receipts WHERE session_id=$1 AND kind='inbox' AND receipt_id=$2`, sid, "interaction_"+id).Scan(&notices))
	if notices != 1 {
		t.Fatalf("settings edit produced %d callbacks", notices)
	}
	read(channels, 200)
	read(inventory, 403)
	put("platform.inspect", "always", 200)
	read(inventory, 200)
	read(inventory+"&scopeId=foo", 400)
	read(path+"discover?scope=system&kind=workspaces", 403)
	read(local, 403)
	node.request("GET", inventory, "", isolated, "", 403)
	node.request("POST", path+"validate", "{}", token, "", 403)
	_, err := app.state.Exec(ctx, `UPDATE aib_cp_users SET is_site_admin=false WHERE id=(SELECT owner_id FROM aib_cp_sessions WHERE id=$1)`, sid)
	require(t, err)
	read(inventory, 403)
	ask("platform.inspect", "always", 403)
	put("platform.inspect", "hour", 403)
	if d := list(); strings.Contains(fmt.Sprint(d), "platform.inspect") {
		t.Fatal(d)
	}
	put("automation_config", "always", 200)
	read(local, 200)
	put("automation_config", "revoke", 200)
	read(local, 403)
}

func TestSessionGrantDelegationPG(t *testing.T) {
	ctx := t.Context()
	app, owner, node, _, _, _, open := setupWorkProject(t)
	first, a := open("Admin")
	second, b := open("Delegate")
	third, c := open("Reader")
	app.cancel()
	app.workers.Wait()
	const grants = "/api/v1/session-grants"
	grant := func(token, id, capability, mode string, status int) {
		t.Helper()
		client := node
		if token == "" {
			client = owner
		}
		client.request("PUT", grants, fmt.Sprintf(`{"kind":"session","id":%q,"capability":%q,"mode":%q}`, id, capability, mode), token, "", status)
	}
	grant("", first, "platform.admin", "hour", 200)
	_, permissions := node.request("GET", "/api/v1/runtime/automation/permissions", "", a, "", 200)
	if c := permissions["capabilities"].([]any); len(c) != len(capabilityCatalog) {
		t.Fatal(c)
	} else {
		for _, raw := range c {
			item := raw.(map[string]any)
			if item["granted"] != true || item["expiresAt"] == nil || item["id"] == nil {
				t.Fatal(item)
			}
		}
	}
	node.request("GET", grants, "", a, "", 200)
	node.request("GET", "/api/v1/channels", "", a, "", 200)
	node.request("GET", "/api/v1/auth/sessions", "", a, "", 401)
	grant(a, first, "platform.admin", "always", 403)
	grant(a, second, "platform.admin", "always", 403)
	grant(a, second, "platform.admin", "hour", 200)
	grant(b, first, "platform.admin", "revoke", 403)
	grant(b, third, "messages.inspect", "hour", 200)
	node.request("GET", "/api/v1/channels", "", c, "", 200)
	grant("", first, "platform.admin", "hour", 200)
	node.request("GET", "/api/v1/channels", "", c, "", 200)
	_, out := owner.request("GET", grants, "", "", "", 200)
	if !strings.Contains(fmt.Sprint(out["grants"]), "delegatedBy:"+second) {
		t.Fatal(out)
	}
	var expiryCount int
	require(t, app.state.QueryRow(ctx, "SELECT count(distinct expires_at) FROM aib_cp_session_capabilities WHERE parent_grant_id IS NOT NULL").Scan(&expiryCount))
	if expiryCount != 1 {
		t.Fatal("descendant outlived source")
	}
	grant("", first, "platform.admin", "always", 200)
	node.request("GET", "/api/v1/channels", "", c, "", 200)
	grant(b, third, "messages.inspect", "always", 403)
	grant("", first, "platform.admin", "hour", 200)
	node.request("GET", "/api/v1/channels", "", c, "", 403)
	grant(a, second, "platform.admin", "hour", 200)
	grant(b, third, "messages.inspect", "hour", 200)
	_, err := app.state.Exec(ctx, `UPDATE aib_cp_session_capabilities SET expires_at=now()-interval '1 hour' WHERE subject_id=$1`, first)
	require(t, err)
	node.request("GET", "/api/v1/channels", "", c, "", 403)
	grant("", first, "platform.admin", "always", 200)
	node.request("GET", grants, "", b, "", 403)
	grant(a, second, "platform.admin", "always", 200)
	grant(b, third, "messages.inspect", "always", 200)
	grant("", third, "automation_config", "always", 200)
	grant(b, third, "automation_config", "revoke", 403)
	node.request("GET", "/api/v1/channels", "", c, "", 200)
	grant("", first, "platform.admin", "revoke", 200)
	node.request("GET", "/api/v1/channels", "", c, "", 403)
	node.request("GET", "/api/v1/runtime/automation/discover?kind=channels", "", c, "", 200)
	grant(b, third, "platform.admin", "always", 403)
}

func TestSessionGrantResidentPG(t *testing.T) {
	ctx := t.Context()
	app, owner, node, _, _, project, open := setupWorkProject(t)
	sid, token := open("Resident")
	app.cancel()
	app.workers.Wait()
	const grants = "/api/v1/session-grants"
	const path = "/api/v1/runtime/automation/"
	r := sessions.Resident{ID: "agt_persistent", Scope: "project", ProjectID: project, Details: sessions.ResidentDetails{Enabled: true, Name: "Resident", RoleKind: "specialist"}}
	require(t, app.state.QueryRow(ctx, "SELECT owner_id FROM aib_cp_sessions WHERE id=$1", sid).Scan(&r.OwnerID))
	require(t, pgutil.Transact(ctx, app.state, func(tx pgx.Tx) error {
		_, err := app.control.Sessions.BindResidentTx(ctx, tx, r, sid, time.Now())
		return err
	}))
	_, out := node.request("POST", path+"request-access", `{"duration":"always"}`, token, "", 200)
	owner.account("/api/v1/messages/interactions/"+out["interactionId"].(string)+"/respond", `{"optionId":"always"}`, 200)
	_, inventory := owner.request("GET", grants, "", "", "", 200)
	if !strings.Contains(fmt.Sprint(inventory["subjects"]), r.ID) || !strings.Contains(fmt.Sprint(inventory["grants"]), r.ID) {
		t.Fatal(inventory)
	}
	_, err := app.state.Exec(ctx, `UPDATE aib_cp_resident_agents SET epoch=epoch+1 WHERE id=$1`, r.ID)
	require(t, err)
	node.request("GET", path+"discover?kind=residents", "", token, "", 403)
	_, err = app.state.Exec(ctx, `UPDATE aib_cp_sessions SET resident_epoch=resident_epoch+1 WHERE id=$1`, sid)
	require(t, err)
	node.request("GET", path+"discover?kind=residents", "", token, "", 200)
	owner.request("PUT", grants, fmt.Sprintf(`{"kind":"resident","id":%q,"capability":"automation_config","mode":"revoke"}`, r.ID), "", "", 200)
	node.request("GET", path+"discover?kind=residents", "", token, "", 403)

	// Answer the card and grant from a different tab concurrently. In either
	// order the requester should receive one reply and the preset should stick.
	for i := 0; i < 5; i++ {
		_, ask := node.request("POST", path+"request-access", `{"capability":"messages.inspect"}`, token, "", 200)
		id := ask["interactionId"].(string)
		req, err := http.NewRequestWithContext(ctx, "POST", owner.url+"/api/v1/messages/interactions/"+id+"/respond", strings.NewReader(`{"optionId":"always","via":"web"}`))
		require(t, err)
		req.AddCookie(owner.cookie)
		req.Header.Set("Origin", owner.url)
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("X-CSRF-Token", owner.csrf)
		req.Header.Set("X-AIBuilder-Request", "1")
		req.Header.Set("Idempotency-Key", fmt.Sprintf("127a32a9-02ae-4121-b621-%012d", i))
		done := make(chan error, 1)
		go func() {
			res, err := http.DefaultClient.Do(req)
			if err == nil {
				res.Body.Close()
				if res.StatusCode != 200 && res.StatusCode != 409 {
					err = fmt.Errorf("inline grant returned %d", res.StatusCode)
				}
			}
			done <- err
		}()
		edit := func(mode string) {
			t.Helper()
			owner.request("PUT", grants, fmt.Sprintf(`{"kind":"resident","id":%q,"capability":"messages.inspect","mode":%q}`, r.ID, mode), "", "", 200)
		}
		edit("always")
		require(t, <-done)
		node.request("GET", "/api/v1/channels", "", token, "", 200)
		var notices int
		require(t, app.state.QueryRow(ctx, `SELECT count(*) FROM aib_cp_session_receipts WHERE session_id=$1 AND kind='inbox' AND receipt_id=$2`, sid, "interaction_"+id).Scan(&notices))
		if notices != 1 {
			t.Fatalf("concurrent approvals produced %d callbacks", notices)
		}
		edit("revoke")
	}
}
