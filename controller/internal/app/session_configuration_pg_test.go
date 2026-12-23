package app

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/control/sessions"
	"github.com/yttydcs/forkself/controller/internal/pgutil"
)

func TestSessionConfigurationPG(t *testing.T) {
	ctx := t.Context()
	a, owner, node, _, _, project, open := setupWorkProject(t)
	sid, secret := open("Planner")
	_, other := open("Other")
	channel := owner.account("/api/v1/channels", fmt.Sprintf(`{"name":"Inbound","projectId":%q,"scope":"project","provider":"feishu","inboundEnabled":true,"config":{"verificationToken":"test-only-not-for-inventory"}}`, project), 201)["channel"].(map[string]any)
	source := channel["eventSourceId"].(string)
	r := sessions.Resident{ID: "agt_destination", OwnerID: channel["ownerId"].(string), ProjectID: project, Scope: "project", Details: sessions.ResidentDetails{Enabled: true, Name: "Destination", Instructions: "secret-instructions"}}
	require(t, pgutil.Transact(ctx, a.state, func(tx pgx.Tx) error {
		_, _, err := a.control.Sessions.CreateResidentTx(ctx, tx, r, time.Now())
		return err
	}))
	a.cancel()
	a.workers.Wait()
	const path = "/api/v1/runtime/automation/"
	const inbox = "/api/v1/messages/interactions"
	post := func(op, body string, want int) map[string]any {
		t.Helper()
		_, reply := node.request("POST", path+op, body, secret, "", want)
		return reply
	}
	access := func(token string, want int) map[string]any {
		t.Helper()
		_, out := node.request("GET", path+"discover?kind=channels", "", token, "", want)
		return out
	}
	access(secret, 403)
	post("request-access", `{"projectId":"elsewhere"}`, 400)
	post("request-access", `{"reason":"`+strings.Repeat("长", 501)+`"}`, 400)
	body := fmt.Sprintf(`{"sourceId":%q,"residentId":%q,"chatId":"oc_group"}`, source, r.ID)
	post("route-preview", body, 403)
	ask := post("request-access", `{"reason":"配置入站"}`, 200)
	id := ask["interactionId"].(string)
	if ask["status"] != "pending" || post("request-access", "{}", 200)["interactionId"] != id {
		t.Fatal(ask)
	}
	_, index := owner.request("GET", inbox+"?questionsOnly=1&sessionIndex=1", "", "", "", 200)
	if fmt.Sprint(index["sessionIds"]) != "["+sid+"]" {
		t.Fatal(index)
	}
	_, list := owner.request("GET", inbox+"?questionsOnly=1&sessionId="+sid, "", "", "", 200)
	row := list["interactions"].([]any)[0].(map[string]any)
	if row["id"] != id || row["caseStage"] != "human" || row["canRespond"] != true || row["details"].(map[string]any)["configurationAction"] != "access" {
		t.Fatal(row)
	}
	for _, choice := range row["options"].([]any) {
		if choice.(map[string]any)["externalAllowed"] != false {
			t.Fatal(choice)
		}
	}
	respond := func(id, option string, status int) {
		t.Helper()
		result := owner.account(inbox+"/"+id+"/respond", fmt.Sprintf(`{"via":"web","optionId":%q}`, option), status)
		if status == 200 && result["outcome"] != "won" {
			t.Fatal(result)
		}
	}
	owner.account(inbox+"/"+id+"/respond", `{"via":"feishu","optionId":"allow"}`, 403)
	owner.account(inbox+"/"+id+"/respond", `{"answerText":"allow"}`, 400)
	node.request("POST", inbox+"/"+id+"/respond", `{"optionId":"allow"}`, secret, "", 401)
	access(secret, 403)
	respond(id, "deny", 200)
	access(secret, 403)
	id = post("request-access", "{}", 200)["interactionId"].(string)
	respond(id, "allow", 200)
	respond(id, "allow", 409)
	access(other, 403)
	if post("request-access", "{}", 200)["status"] != "granted" {
		t.Fatal("grant missing")
	}
	node.request("GET", path+"discover?scope=personal&kind=channels", "", secret, "", 403)
	node.request("GET", path+"discover?scope=system&kind=channels", "", secret, "", 403)
	check := func(kind, expected string) {
		t.Helper()
		_, out := node.request("GET", path+"discover?kind="+kind, "", secret, "", 200)
		raw, err := json.Marshal(out)
		require(t, err)
		if !strings.Contains(string(raw), expected) || strings.Contains(string(raw), "test-only-not-for-inventory") || strings.Contains(string(raw), "secret-instructions") || strings.Contains(string(raw), "oc_group") {
			t.Fatalf("unsafe/incomplete discovery: %s", raw)
		}
	}
	check("channels", source)
	check("event_sources", source)
	check("residents", r.ID)
	_, err := a.state.Exec(ctx, `INSERT INTO aib_res_account_pools(id,record)
 VALUES('unshared',jsonb_build_object('ownerId',$1::text,'provider','codex','name','secret-instructions'))`, r.OwnerID)
	require(t, err)
	check("accountPools", "items")
	for _, invalid := range []string{`""`, `null`, `" "`, `"oc_"`} {
		post("route-request", strings.Replace(body, `"oc_group"`, invalid, 1), 400)
	}
	node.request("POST", path+"validate", `{"baseVersion":0,"changes":{"protocols":[`+reviewProtocol+","+milestoneProtocol+`]}}`, secret, "", 200)
	if post("route-preview", body, 200)["status"] != "preview" {
		t.Fatal("missing preview")
	}
	id = post("route-request", body, 200)["interactionId"].(string)
	post("route-request", strings.Replace(body, "oc_group", "oc_other", 1), 409)
	count := func(want int) {
		t.Helper()
		var n int
		require(t, a.state.QueryRow(ctx, "select count(*) from aib_route_targets where target_id=$1", r.ID).Scan(&n))
		if n != want {
			t.Fatalf("created %d routes, want %d", n, want)
		}
	}
	count(0)
	respond(id, "deny", 200)
	count(0)
	id = post("route-request", body, 200)["interactionId"].(string)
	respond(id, "allow", 200)
	count(1)
	if post("route-request", body, 200)["status"] != "exists" {
		t.Fatal("duplicate route request")
	}
	check("message_routes", r.ID)
	_, index = owner.request("GET", inbox+"?questionsOnly=1&sessionIndex=1", "", "", "", 200)
	if len(index["sessionIds"].([]any)) != 0 {
		t.Fatal(index)
	}
	var messages int
	require(t, a.state.QueryRow(ctx, "SELECT count(*) FROM aib_cp_session_inbox WHERE session_id=$1", sid).Scan(&messages))
	if messages != 4 {
		t.Fatalf("got %d callbacks, want four", messages)
	}
	second := owner.account("/api/v1/channels", fmt.Sprintf(`{"name":"Second","projectId":%q,"scope":"project","provider":"feishu","inboundEnabled":true,"config":{"verificationToken":"test-other"}}`, project), 201)["channel"].(map[string]any)
	otherChat := strings.Replace(body, source, second["eventSourceId"].(string), 1)
	staleRoute := post("route-request", otherChat, 200)["interactionId"].(string)
	_, err = a.state.Exec(ctx, `UPDATE aib_cp_session_capabilities SET expires_at=now()-interval '1 hour' WHERE subject_id=$1`, sid)
	require(t, err)
	access(secret, 403)
	newAccess := post("request-access", `{"duration":"always"}`, 200)["interactionId"].(string)
	respond(staleRoute, "allow", 409)
	respond(newAccess, "deny", 200)
	owner.request("PUT", "/api/v1/session-grants", fmt.Sprintf(`{"kind":"session","id":%q,"capability":"messages.route","mode":"hour"}`, sid), "", "", 200)
	post("route-preview", strings.Replace(body, "oc_group", "oc_second", 1), 409)
	if post("route-preview", otherChat, 200)["status"] != "preview" {
		t.Fatal("expected a preview")
	}
	count(1)
	if post("route-request", otherChat, 200)["status"] != "applied" {
		t.Fatal("expected pre-authorized route")
	}
	count(2)
	if post("route-request", otherChat, 200)["status"] != "exists" {
		t.Fatal("repeated the same route")
	}
	access(secret, 403)
}

func TestResidentConfigurationPG(t *testing.T) {
	ctx := t.Context()
	a, owner, node, _, _, project, open := setupWorkProject(t)
	sid, token := open("Investigator")
	a.cancel()
	a.workers.Wait()
	const api = "/api/v1/runtime/automation/"
	ask := func() string {
		t.Helper()
		_, result := node.request("POST", api+"request-access", "{}", token, "", 200)
		return result["interactionId"].(string)
	}
	access := func(want int) {
		t.Helper()
		node.request("GET", api+"discover?kind=residents", "", token, "", want)
	}
	stale := ask()
	r := sessions.Resident{ID: "agt_live", Scope: "project", ProjectID: project,
		Details: sessions.ResidentDetails{Enabled: true, Name: "Investigator", RoleKind: "specialist"}}
	require(t, a.state.QueryRow(ctx, "SELECT owner_id FROM aib_cp_sessions WHERE id=$1", sid).Scan(&r.OwnerID))
	require(t, pgutil.Transact(ctx, a.state, func(tx pgx.Tx) error {
		_, err := a.control.Sessions.BindResidentTx(ctx, tx, r, sid, time.Now())
		return err
	}))
	fresh := ask()
	if fresh == stale {
		t.Fatal("old approval followed new identity")
	}
	respond := func(id, option string, status int) {
		t.Helper()
		owner.account("/api/v1/messages/interactions/"+id+"/respond", fmt.Sprintf(`{"optionId":%q}`, option), status)
	}
	respond(stale, "allow", 409)
	respond(fresh, "deny", 200)
	access(403)
	grant := func(scopes *[]string) {
		t.Helper()
		res, err := a.control.Sessions.Resident(ctx, r.ID)
		require(t, err)
		res.Details.AutomationScopes = scopes
		_, _, err = a.control.Sessions.ChangeResident(ctx, r.OwnerID, r.ID, &res.Details, time.Now())
		require(t, err)
	}
	grant(&[]string{"automation_config"})
	access(200)
	grant(nil)
	access(403)
	respond(ask(), "allow", 200)
	access(200)
	_, err := a.state.Exec(ctx, "UPDATE aib_cp_resident_agents SET epoch=epoch+1 WHERE id=$1", r.ID)
	require(t, err)
	access(403)
}
