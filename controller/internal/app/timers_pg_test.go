package app

import (
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/yttydcs/forkself/controller/internal/capabilities/messaging"
	"github.com/yttydcs/forkself/controller/internal/capabilities/scripts"
	"github.com/yttydcs/forkself/controller/internal/testkit"
)

const timerAPI = "/api/v1/runtime/timers"

func TestTimerAccessAndManagement(t *testing.T) {
	app, owner, node, _, _, project, open := setupWorkProject(t)
	session, secret := open("Timer")
	other, otherSecret := open("Other")
	const key = "142a66b9-5415-4f03-8755-b5c48752b1af"
	const body = `{"message":"Review updates","after":"30m"}`
	_, wire := node.request("POST", timerAPI, body, secret, key, 201)
	created := wire["timer"].(map[string]any)
	id := created["id"].(string)
	if created["status"] != "active" || created["targetKind"] != "session" || created["targetId"] != session || created["projectId"] != project || created["nextFireAt"] != created["at"] || created["lastFiredAt"] != nil || created["ownerId"] != nil {
		t.Fatal(created)
	}
	_, again := node.request("POST", timerAPI, body, secret, key, 201)
	if again["timer"].(map[string]any)["id"] != id {
		t.Fatal("replay created another timer")
	}
	_, empty := node.request("GET", timerAPI, "", otherSecret, "", 200)
	if len(empty["timers"].([]any)) != 0 {
		t.Fatal(empty)
	}
	runtime := timerAPI + "/" + id
	node.request("POST", runtime+"/pause", "{}", otherSecret, "e0785ad8-64ac-472e-9ec3-9be86c439fe2", 404)
	route := "/api/v1/projects/" + project + "/timers"
	_, list := owner.request("GET", route, "", "", "", 200)
	if len(list["timers"].([]any)) != 1 {
		t.Fatal(list)
	}
	path := route + "/" + id
	paused := owner.account(path+"/pause", "{}", 200)["timer"].(map[string]any)
	if paused["status"] != "paused" || paused["nextFireAt"] != nil {
		t.Fatal(paused)
	}
	_, resumed := node.request("POST", runtime+"/resume", "{}", secret, "060fe96c-406c-4858-a343-ed4abb1f73c1", 200)
	if resumed["timer"].(map[string]any)["status"] != "active" {
		t.Fatal(resumed)
	}
	if stop := owner.account(path+"/cancel", "{}", 200); stop["timer"].(map[string]any)["status"] != "canceled" {
		t.Fatal(stop)
	}
	owner.account(path+"/resume", "{}", 409)
	owner.account("/api/v1/event-sources/evsrc_"+id+"/emit", `{"summary":"Forge","eventType":"timer.due"}`, 404)
	owner.account("/api/v1/event-subscriptions/sub_"+id+"/delete", "{}", 403)
	for i, input := range []string{
		`{"message":"x","at":"2001-01-01T00:00:00Z"}`,
		`{"message":"x","at":"bad"}`,
		`{"message":"x","after":"-1h"}`,
		`{"message":"x","after":"1h","cron":"* * * * *"}`,
		`{"message":"x","after":"1h","tz":"UTC"}`,
		`{"message":"x","cron":"* * * * *","tz":"no/such"}`,
		`{"message":"x","cron":"@daily"}`,
		`{"message":" ","after":"1h"}`,
		fmt.Sprintf(`{"message":"x","after":"1h","targetId":%q}`, other),
	} {
		node.request("POST", timerAPI, input, secret, fmt.Sprintf("0e353a10-bebb-4eeb-a686-%012d", i), 400)
	}
	_, err := app.state.Exec(t.Context(), `UPDATE aib_cp_sessions SET meta=jsonb_set(meta,'{automationScopes}','["automation_config"]') WHERE id=$1`, other)
	require(t, err)
	node.request("GET", timerAPI, "", otherSecret, "", 403)
}

func TestTimerRealDeliveryAndRecovery(t *testing.T) {
	app, _, node, base, token, _, open := setupWorkProject(t)
	session, secret := open("Timer")
	_, out := node.request("POST", timerAPI, `{"message":"Review stale records","cron":"15 9 * * *","tz":"Asia/Shanghai"}`, secret, "8f4e292f-c290-4011-a1d6-1e9cef323952", 201)
	timer := out["timer"].(map[string]any)
	id := timer["id"].(string)
	if timer["at"] != nil || !strings.Contains(timer["nextFireAt"].(string), "T01:15:00Z") {
		t.Fatal(timer)
	}
	timers := messaging.Timers{Store: app.messageStore, NextCron: scripts.NextCronFire, Authorized: timerAuthorized}
	// Simulate a controller restart with a week's worth of missed checks.
	_, err := app.state.Exec(t.Context(), `UPDATE aib_message_timers SET next_fire_at=now()-interval '7 days' WHERE id=$1`, id)
	require(t, err)
	done := make(chan error, 2)
	for range 2 {
		go func() { done <- timers.Advance(t.Context()) }()
	}
	require(t, <-done)
	require(t, <-done)
	cmd := waitNodeCommand(t, node, base, token, "message")
	if cmd["sessionId"] != session || !strings.Contains(fmt.Sprint(cmd["payload"]), "Review stale records") {
		t.Fatal(cmd)
	}
	var count int
	require(t, app.state.QueryRow(t.Context(), `SELECT count(*) FROM aib_events e JOIN aib_event_deliveries d ON d.event_id=e.id WHERE e.event_type='timer.due' AND e.subject_id=$1 AND e.summary NOT LIKE '%Review stale records%'`, id).Scan(&count))
	if count != 1 {
		t.Fatalf("deliveries = %d", count)
	}
	_, list := node.request("GET", timerAPI, "", secret, "", 200)
	timer = list["timers"].([]any)[0].(map[string]any)
	next, err := time.Parse(time.RFC3339, timer["nextFireAt"].(string))
	require(t, err)
	if timer["lastFiredAt"] == nil || !next.After(time.Now()) {
		t.Fatal(timer)
	}
}

func TestTimerSingleAndRevocation(t *testing.T) {
	app, owner, node, _, _, project, open := setupWorkProject(t)
	session, secret := open("Live")
	gone, oldSecret := open("Archived")
	other, restricted := open("Restricted")
	for i, sec := range []string{secret, oldSecret, restricted} {
		node.request("POST", timerAPI, `{"message":"once","at":"2099-01-01T08:00:00+08:00"}`, sec, fmt.Sprintf("fdb321ed-cbdd-482e-a6b4-%012d", i), 201)
	}
	_, err := app.state.Exec(t.Context(), `UPDATE aib_cp_sessions SET archived_at=now() WHERE id=$1`, gone)
	require(t, err)
	_, err = app.state.Exec(t.Context(), `UPDATE aib_cp_sessions SET meta=jsonb_set(meta,'{automationScopes}','[]') WHERE id=$1`, other)
	require(t, err)
	_, err = app.state.Exec(t.Context(), `UPDATE aib_message_timers SET next_fire_at=now()-interval '10 seconds'`)
	require(t, err)
	timers := messaging.Timers{Store: app.messageStore, NextCron: scripts.NextCronFire, Authorized: timerAuthorized}
	require(t, timers.Advance(t.Context()))
	require(t, timers.Advance(t.Context()))
	_, list := owner.request("GET", "/api/v1/projects/"+project+"/timers", "", "", "", 200)
	for _, v := range list["timers"].([]any) {
		timer := v.(map[string]any)
		if timer["nextFireAt"] != nil || timer["at"] != "2099-01-01T00:00:00Z" {
			t.Fatal(timer)
		}
		if timer["targetId"] == session {
			if timer["status"] != "completed" || timer["lastFiredAt"] == nil {
				t.Fatal(timer)
			}
		} else if timer["status"] != "disabled" || timer["lastFiredAt"] != nil {
			t.Fatal(timer)
		}
	}
	var n int
	require(t, app.state.QueryRow(t.Context(), `SELECT count(*) FROM aib_events WHERE event_type='timer.due'`).Scan(&n))
	if n != 1 {
		t.Fatalf("want one event, got %d", n)
	}
}

func TestTimerFollowsResidentRollover(t *testing.T) {
	app, owner, node, base, token, project, _ := setupWorkProject(t)
	created := owner.account("/api/v1/resident-agents", fmt.Sprintf(`{"name":"Daily review","scope":"project","projectId":%q,"machineId":%q,"cwd":"/workspace","harnessId":"codex","openSession":true}`, project, strings.TrimPrefix(base, "/api/v1/machines/")), 201)
	id := created["agent"].(map[string]any)["id"].(string)
	nextOpen := func() string {
		t.Helper()
		cmd := waitNodeCommand(t, node, base, token, "open")
		node.request("POST", base+"/commands/"+cmd["id"].(string)+"/result", `{"ok":true}`, token, "", 200)
		return cmd["payload"].(map[string]any)["sessionToken"].(string)
	}
	first := nextOpen()
	_, out := node.request("POST", timerAPI, `{"message":"continue review","after":"30m"}`, first, "6f247b16-41ca-450f-859a-a2a4919f16fb", 201)
	timer := out["timer"].(map[string]any)
	if timer["targetKind"] != "resident_agent" || timer["targetId"] != id {
		t.Fatal(timer)
	}
	rolled := owner.account("/api/v1/resident-agents/"+id+"/rollover", `{}`, 200)
	newSession := rolled["session"].(map[string]any)["id"].(string)
	current := nextOpen()
	node.request("GET", timerAPI, "", first, "", 401)
	_, list := node.request("GET", timerAPI, "", current, "", 200)
	if len(list["timers"].([]any)) != 1 {
		t.Fatal(list)
	}
	_, err := app.state.Exec(t.Context(), `UPDATE aib_message_timers SET next_fire_at=now()-interval '1 second' WHERE id=$1`, timer["id"])
	require(t, err)
	cmd := waitNodeCommand(t, node, base, token, "message")
	if cmd["sessionId"] != newSession || !strings.Contains(fmt.Sprint(cmd["payload"]), "continue review") {
		t.Fatal(cmd)
	}
}

func TestTimerProjectResidentConfiguration(t *testing.T) {
	dsn, es := testkit.PostgresAndElasticsearch(t)
	cfg := appTestConfig(t, dsn)
	cfg.ElasticsearchURL, cfg.ElasticsearchUser, cfg.ElasticsearchPassword = es.URL, es.User, es.Password
	cfg.ElasticsearchIndex = es.Index
	app, owner, node, _, _, project, open := setupWorkProjectWithConfig(t, cfg)
	id, token := open("Project maintainer")
	_, result := node.request("POST", timerAPI, `{"message":"Check notes","after":"1h"}`, token, "1738c07e-6f56-47dc-85a7-085a5109a1aa", 201)
	timer := result["timer"].(map[string]any)
	in := fmt.Sprintf(`{"projectId":%q,"name":"Maintainer","bindSessionId":%q,"automationScopes":["automation_config"]}`, project, id)
	role := owner.account("/api/v1/resident-agents", in, 201)["agent"].(map[string]any)
	node.request("GET", "/api/v1/runtime/automation/discover?kind=residents", "", token, "", 200)
	node.request("GET", "/api/v1/tables?scope=project&projectId="+project, "", token, "", 200)
	node.request("POST", "/api/v1/runtime/work-cases", `{"title":"Review","objective":"Check changes"}`, token, "44511bfd-131c-40c2-9b92-96bd16004de8", 201)
	node.request("GET", timerAPI, "", token, "", 200)
	app.cancel()
	app.workers.Wait()
	_, err := app.state.Exec(t.Context(), `UPDATE aib_message_timers SET next_fire_at=now()-interval '1 second' WHERE id=$1`, timer["id"])
	require(t, err)
	timers := messaging.Timers{Store: app.messageStore, NextCron: scripts.NextCronFire, Authorized: timerAuthorized}
	require(t, timers.Advance(t.Context()))
	var status string
	require(t, app.state.QueryRow(t.Context(), "SELECT status FROM aib_message_timers WHERE id=$1", timer["id"]).Scan(&status))
	if status != "completed" {
		t.Fatal("pre-promotion timer stopped", status)
	}
	_, err = app.state.Exec(t.Context(), `UPDATE aib_cp_sessions SET meta=jsonb_set(meta,'{automationScopes}','[]') WHERE id=$1`, id)
	require(t, err)
	node.request("GET", timerAPI, "", token, "", 403)
	owner.request("PATCH", "/api/v1/resident-agents/"+role["id"].(string), `{"automationScopes":null}`, "", "234a2657-a41d-4672-b8da-e4906d095f01", 200)
	node.request("GET", timerAPI, "", token, "", 403)
	node.request("GET", "/api/v1/runtime/automation/discover?kind=residents", "", token, "", 403)
}

func TestTimerCanceledBeforeSessionCanRun(t *testing.T) {
	app, owner, node, _, _, project, open := setupWorkProject(t)
	id, secret := open("Busy")
	_, out := node.request("POST", timerAPI, `{"message":"review after approval","cron":"0 8 * * *"}`, secret, "daf2e315-b1d7-4498-a51f-01f5d03e66ea", 201)
	timerID := out["timer"].(map[string]any)["id"].(string)
	_, err := app.state.Exec(t.Context(), `UPDATE aib_cp_sessions SET status='waiting_permission' WHERE id=$1`, id)
	require(t, err)
	_, err = app.state.Exec(t.Context(), `UPDATE aib_message_timers SET next_fire_at=now()-interval '5 seconds' WHERE id=$1`, timerID)
	require(t, err)
	waitForInbox := func(want bool) {
		t.Helper()
		for deadline := time.Now().Add(10 * time.Second); time.Now().Before(deadline); time.Sleep(30 * time.Millisecond) {
			entries, err := app.control.Sessions.Inbox(t.Context(), id, 8)
			require(t, err)
			if (len(entries) > 0) == want {
				return
			}
		}
		t.Fatalf("inbox nonempty did not reach %v", want)
	}
	waitForInbox(true)
	owner.account("/api/v1/projects/"+project+"/timers/"+timerID+"/cancel", "{}", 200)
	_, err = app.state.Exec(t.Context(), `UPDATE aib_cp_sessions SET status='idle' WHERE id=$1`, id)
	require(t, err)
	waitForInbox(false)
	var started bool
	require(t, app.state.QueryRow(t.Context(), `SELECT EXISTS(SELECT FROM aib_cp_commands WHERE session_id=$1 AND kind='message')`, id).Scan(&started))
	if started {
		t.Fatal("canceled timer started a turn")
	}
}
