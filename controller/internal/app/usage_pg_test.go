package app

import (
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/yttydcs/forkself/controller/internal/testkit"
)

func TestProjectUsagePostgres(t *testing.T) {
	cfg := appTestConfig(t, testkit.Postgres(t))
	now := time.Date(2026, 10, 9, 3, 0, 0, 0, time.UTC)
	cfg.Now = func() time.Time { return now }
	app, owner, node, base, token, project, open := setupWorkProjectWithConfig(t, cfg)
	sid, secret := open("Worker")
	url := "/api/v1/usage?projectId=" + project
	runtime := "/api/v1/runtime/usage?projectId=" + project
	request := func(path string) map[string]any {
		t.Helper()
		_, body := owner.request("GET", path, "", "", "", 200)
		return body
	}
	_, batch := node.request("GET", base+"/commands", "", token, "", 200)
	if batch["tokenUsage"] != true {
		t.Fatal("Node cannot negotiate token tracking")
	}
	empty := request(url)
	if empty["summary"].(map[string]any)["usageCount"] != 0.0 || empty["tasks"] == nil || empty["rows"] == nil {
		t.Fatal(empty)
	}
	for _, query := range []string{"&view=other", "&view=tasks&sort=tokens", "&projectId=other", "&limit=0", "&since=wrong", "&since=2025-01-01T00:00:00Z", "&private=true", "&offset=-1"} {
		owner.request("GET", url+query, "", "", "", 400)
	}
	owner.request("GET", url+"&caseId=unknown", "", "", "", 404)
	node.request("GET", "/api/v1/runtime/usage?projectId=another", "", secret, "", 403)
	eventPath := base + "/sessions/" + sid + "/events"
	post := func(events string, want int) {
		t.Helper()
		node.request("POST", eventPath, `{"events":[`+events+`]}`, token, "", want)
	}
	post(`{"eventId":"window","type":"context_usage","data":{"usedTokens":90000,"totalTokens":90000}}`, 200)
	if request(url)["summary"].(map[string]any)["usageCount"] != 0.0 {
		t.Fatal("context snapshot was treated as metered usage")
	}
	const delta = `{"eventId":"delta","type":"token_usage","createdAt":"2026-10-09T00:00:00Z","data":{"usageId":"native_1","modelId":"pi/test","inputTokens":12,"cachedTokens":3,"cacheWriteTokens":5,"outputTokens":8,"totalTokens":28}}`
	post(strings.Replace(delta, `:28`, `:29`, 1), 400)
	post(delta, 200)
	post(delta, 200)
	post(strings.Replace(delta, "delta", "replay", 1), 200)
	post(strings.NewReplacer("delta", "conflict", ":28", ":29", ":12", ":13").Replace(delta)+
		`,{"eventId":"after_conflict","type":"notice","text":"delivered"},{"eventId":"idle_again","type":"status","data":{"status":"idle"}}`, 200)
	post(`{"eventId":"start","type":"status","createdAt":"2026-10-08T23:59:54Z","data":{"status":"running"}},
          {"eventId":"tool","type":"tool_call","createdAt":"2026-10-09T00:00:01Z","text":"read"},
          {"eventId":"result","type":"tool_result","createdAt":"2026-10-09T00:00:02Z","data":{"isError":true}},
          {"eventId":"end","type":"status","createdAt":"2026-10-09T00:00:04Z","data":{"status":"idle","turnFailed":true}}`, 200)
	const window = "&since=2026-10-08T23:59:57Z&until=2026-10-09T00:00:04Z"
	_, got := node.request("GET", runtime+window+"&view=days", "", secret, "", 200)
	summary := got["summary"].(map[string]any)
	for name, value := range map[string]float64{"totalTokens": 28, "usageCount": 1, "measuredSessions": 1, "sessionCount": 1, "runMs": 7000, "toolCalls": 1, "toolFailures": 1, "failedTurns": 0, "inputTokens": 12, "cachedTokens": 3, "cacheWriteTokens": 5, "outputTokens": 8} {
		if summary[name] != value {
			t.Fatalf("%s: %v", name, got)
		}
	}
	rows := got["rows"].([]any)
	if len(rows) != 2 || rows[0].(map[string]any)["runMs"] != 3000.0 || rows[1].(map[string]any)["runMs"] != 4000.0 || rows[1].(map[string]any)["completedCount"] != 0.0 {
		t.Fatal(rows)
	}
	if v := request(url + "&view=sessions"); v["summary"].(map[string]any)["failedTurns"] != 1.0 || v["rows"].([]any)[0].(map[string]any)["label"] != "Worker" {
		t.Fatal(v)
	}
	if v := request(url + "&view=models&limit=1"); v["rows"].([]any)[0].(map[string]any)["id"] != "pi/test" {
		t.Fatal(v)
	}
	if v := request(url + "&view=sessions&offset=1"); v["total"] != 1.0 || len(v["rows"].([]any)) != 0 {
		t.Fatal(v)
	}
	_, events := node.request("GET", "/api/v1/runtime/sessions/"+sid+"/read?view=events", "", secret, "", 200)
	delivered := false
	for _, e := range events["events"].([]any) {
		if e.(map[string]any)["eventId"] == "after_conflict" {
			delivered = true
		}
		if e.(map[string]any)["type"] == "token_usage" {
			t.Fatal("metering appeared in the transcript")
		}
	}
	if !delivered {
		t.Fatal("conflicting meter blocked subsequent messages")
	}
	inv := owner.account("/api/v1/projects/"+project+"/invitations", `{"role":"viewer","permanent":true}`, 201)
	viewer := &client{testing: t, url: owner.url}
	viewer.signIn("register", "usage-observer@example.test", inv["inviteToken"].(string))
	_, v := viewer.request("GET", url+"&view=sessions", "", "", "", 200)
	if v["total"] != 0.0 || v["summary"].(map[string]any)["totalTokens"] != 0.0 {
		t.Fatal("other user's usage leaked", v)
	}
	c := owner.account("/api/v1/work-cases", fmt.Sprintf(`{"projectId":%q,"title":"Scoped","objective":"Test","ownerSessionId":%q}`, project, sid), 201)
	work := c["case"].(map[string]any)["id"].(string)
	_, err := app.state.Exec(t.Context(), `UPDATE aib_cp_sessions SET work_case_id=$2,status='running' WHERE id=$1`, sid, work)
	require(t, err)
	post(strings.NewReplacer("delta", "new_delta", "native_1", "native_2").Replace(delta), 200)
	for _, view := range []string{"cases", "residents", "models", "sessions", "tasks"} {
		v := request(url + "&view=" + view + "&caseId=" + work)
		if v["summary"].(map[string]any)["totalTokens"] != 28.0 {
			t.Fatal(v)
		}
		if view == "cases" && v["rows"].([]any)[0].(map[string]any)["label"] != "Scoped" {
			t.Fatal(v)
		}
	}
	if v := request(url + "&view=cases"); v["total"] != 2.0 || v["summary"].(map[string]any)["totalTokens"] != 56.0 {
		t.Fatal(v)
	}
	post(`{"eventId":"before_move","type":"status","createdAt":"2026-10-09T01:00:00Z","data":{"status":"running"}}`, 200)
	_, err = app.state.Exec(t.Context(), `UPDATE aib_cp_sessions SET work_case_id='',updated_at='2026-10-09 01:01:00+00' WHERE id=$1`, sid)
	require(t, err)
	post(`{"eventId":"after_move","type":"status","createdAt":"2026-10-09T01:02:00Z","data":{"status":"idle"}}`, 200)
	moved := request(url + "&view=cases&since=2026-10-09T01:00:00Z")
	parts := moved["rows"].([]any)
	if len(parts) != 2 || moved["summary"].(map[string]any)["runMs"] != 120000.0 ||
		parts[0].(map[string]any)["runMs"] != 60000.0 || parts[1].(map[string]any)["runMs"] != 60000.0 {
		t.Fatal("running session must split across Case changes", moved)
	}
}

func TestUsageRunBoundariesPostgres(t *testing.T) {
	cfg := appTestConfig(t, testkit.Postgres(t))
	cfg.Now = func() time.Time { return time.Date(2026, 11, 13, 13, 0, 0, 0, time.UTC) }
	app, owner, node, base, token, project, open := setupWorkProjectWithConfig(t, cfg)
	sid, secret := open("Unmetered")
	node.request("POST", base+"/sessions/"+sid+"/events", `{"events":[
	  {"eventId":"a","type":"status","createdAt":"2026-11-13T12:00:00Z","data":{"status":"running"}},
	  {"eventId":"b","type":"status","createdAt":"2026-11-13T12:00:01Z","data":{"status":"running"}},
	  {"eventId":"c","type":"permission_request","createdAt":"2026-11-13T12:00:02Z","data":{"requestId":"perm_test","options":[{"id":"yes","name":"Yes"}]}},
	  {"eventId":"d","type":"permission_resolved","createdAt":"2026-11-13T12:01:02Z","data":{"requestId":"perm_test"}},
	  {"eventId":"e","type":"tool_call","text":"ignored","data":{"replayed":true}},
	  {"eventId":"f","type":"tool_call","text":"reasoning"},
	  {"eventId":"g","type":"tool_result","createdAt":"2026-11-13T12:01:02Z","data":{"exitCode":1}}
	]}`, token, "", 200)
	url := "/api/v1/usage?projectId=" + project
	_, first := owner.request("GET", url+"&until=2026-11-13T12:01:03Z", "", "", "", 200)
	m := first["summary"].(map[string]any)
	if m["runMs"] != 3000.0 || m["sessionCount"] != 1.0 || m["measuredSessions"] != 0.0 || m["toolCalls"] != 0.0 || m["toolFailures"] != 1.0 {
		t.Fatal(first)
	}
	_, err := app.state.Exec(t.Context(), `UPDATE aib_cp_sessions SET meta=jsonb_set(meta,'{automationScopes}','["automation_config"]') WHERE id=$1`, sid)
	require(t, err)
	node.request("GET", "/api/v1/runtime/usage?projectId="+project, "", secret, "", 403)
	_, err = app.state.Exec(t.Context(), `UPDATE aib_cp_sessions SET status='interrupted', updated_at='2026-11-13 12:01:06+00' WHERE id=$1`, sid)
	require(t, err)
	_, last := owner.request("GET", url, "", "", "", 200)
	if last["summary"].(map[string]any)["runMs"] != 6000.0 {
		t.Fatal("controller stop must close active spans", last)
	}
}
