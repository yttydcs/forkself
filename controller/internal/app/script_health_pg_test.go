package app

import (
	"fmt"
	"strings"
	"testing"
)

func TestScriptHealthResidentNotificationsPG(t *testing.T) {
	for _, scope := range []string{"personal", "project"} {
		t.Run(scope, func(t *testing.T) {
			a, owner, node, base, token, project, open := setupWorkProject(t)
			machine := strings.TrimPrefix(base, "/api/v1/machines/")
			var session string
			if scope == "project" {
				session, _ = open("Monitor")
			} else {
				project = ""
				session = owner.account("/api/v1/sessions", fmt.Sprintf(`{"machineId":%q,"harnessId":"codex","cwd":"/workspace","title":"Monitor"}`, machine), 201)["id"].(string)
				cmd := waitNodeCommand(t, node, base, token, "open")
				node.request("POST", base+"/commands/"+cmd["id"].(string)+"/result", `{"ok":true}`, token, "", 200)
			}
			role := owner.account("/api/v1/resident-agents", fmt.Sprintf(`{"scope":%q,"projectId":%q,"name":"Monitor","roleKind":"healer","bindSessionId":%q}`, scope, project, session), 201)
			resident := role["agent"].(map[string]any)["id"].(string)
			script := owner.account("/api/v1/scripts", fmt.Sprintf(`{"scope":%q,"projectId":%q,"machineId":%q,"name":"Probe","runtime":"python","code":"print('private-source')"}`, scope, project, machine), 201)["script"].(map[string]any)["id"].(string)

			route := func(name, sources, kind, id string) string {
				t.Helper()
				out := owner.account("/api/v1/messages/routes", fmt.Sprintf(`{"name":%q,"scope":%q,"projectId":%q,"deliveryClass":"notification",
                    "sources":[%s],"targets":[{"targetKind":%q,"targetId":%q}]}`, name, scope, project, sources, kind, id), 201)
				return out["route"].(map[string]any)["id"].(string)
			}
			route("Legacy unfiltered", fmt.Sprintf(`{"sourceKind":"script","sourceRef":%q}`, script), "session", session)
			const types = `["script.run.failed","script.run.timed_out"]`
			sources := fmt.Sprintf(`{"sourceKind":"script","sourceRef":%q,"emitterMode":"lifecycle","eventTypes":%s}`, script, types)
			route("Self loop", sources, "script", script)
			if scope == "project" {
				// Both bindings match the same failure and should enqueue one notification.
				sources += fmt.Sprintf(`,{"sourceKind":"project_health","sourceRef":%q,"emitterMode":"lifecycle","eventTypes":%s}`, project, types)
			}
			subscribed := route("Failed probes", sources, "resident_agent", resident)

			for _, status := range []string{"succeeded", "canceled", "failed", "timed_out"} {
				run := reportScriptHealthRun(t, owner, node, base, token, script, status)

				var events, deliveries, matching, leaks int
				require(t, a.state.QueryRow(t.Context(), `
					SELECT count(DISTINCT e.id), count(d.id),
						count(*) FILTER (WHERE e.scope=$2 AND e.project_id=$3 AND e.subject_kind='script' AND e.subject_id=$4
							AND e.event_type='script.run.'||$5 AND e.payload->>'status'=$5 AND e.severity='error'
							AND d.route_id=$6 AND d.target_kind='resident_agent' AND d.target_id=$7),
						count(*) FILTER (WHERE row_to_json(e)::text LIKE '%private-%')
					FROM aib_events e LEFT JOIN aib_event_deliveries d ON d.event_id=e.id
					WHERE e.payload->>'runId'=$1`, run, scope, project, script, status, subscribed, resident).
					Scan(&events, &deliveries, &matching, &leaks))
				want := 0
				if status == "failed" || status == "timed_out" {
					want = 1
				}
				if events != want || deliveries != want || matching != want || leaks != 0 {
					t.Fatalf("%s: events=%d deliveries=%d matching=%d leaks=%d, want %d notifications and no leaks", status, events, deliveries, matching, leaks, want)
				}
				if status == "failed" {
					cmd := waitNodeCommand(t, node, base, token, "message")
					text, _ := cmd["payload"].(map[string]any)["text"].(string)
					if cmd["sessionId"] != session || !strings.Contains(text, "script.run.failed") ||
						!strings.Contains(text, script) || !strings.Contains(text, run) || strings.Contains(text, "private-") {
						t.Fatal("the original resident session did not receive a sanitized failure notification")
					}
					node.request("POST", base+"/commands/"+cmd["id"].(string)+"/result", `{"ok":true}`, token, "", 200)
				}
			}
		})
	}
}

func reportScriptHealthRun(t *testing.T, owner, node *client, base, token, script, status string) string {
	t.Helper()
	run := owner.account("/api/v1/scripts/"+script+"/run", `{"input":{"detail":"private-input"}}`, 201)["run"].(map[string]any)["id"].(string)
	start := waitNodeCommand(t, node, base, token, "script_start")
	if start["payload"].(map[string]any)["runId"] != run {
		t.Fatal("wrong script dispatched")
	}
	path := base + "/script-runs/" + run
	node.request("GET", path+"/payload", "", token, "", 200)
	post := func(body string) {
		t.Helper()
		node.request("POST", path+"/events", body, token, "", 200)
	}
	post(`{"instanceId":"test-instance","seq":1,"type":"started"}`)
	post(`{"instanceId":"test-instance","seq":2,"type":"log","stream":"stderr","chunk":"private-stderr"}`)
	result := `"exitCode":0`
	if status != "succeeded" {
		result = `"exitCode":1,"errorMessage":"private-error"`
	}
	terminal := fmt.Sprintf(`{"instanceId":"test-instance","seq":3,"type":"finished","status":%q,%s}`, status, result)
	post(terminal)
	post(terminal)
	return run
}
