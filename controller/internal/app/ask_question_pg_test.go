package app

import (
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"
)

func TestHarnessQuestionRoundtripPG(t *testing.T) {
	a, owner, node, base, token, project, _ := setupWorkProject(t)
	machine := strings.TrimPrefix(base, "/api/v1/machines/")
	report := strings.Replace(workerReport(owner.url, "test-instance"), `"harnesses":[`, `"harnesses":[{"id":"antigravity","name":"Antigravity CLI","available":true,"protocol":"acp"},`, 1)
	node.request("POST", base+"/heartbeat", strings.Replace(report, `"name":"Worker",`, "", 1), token, "", 200)
	var workspace string
	require(t, a.state.QueryRow(t.Context(), `SELECT id FROM aib_cp_workspaces WHERE project_id=$1`, project).Scan(&workspace))
	sid := owner.account("/api/v1/sessions", fmt.Sprintf(`{"projectId":%q,"workspaceId":%q,"machineId":%q,"harnessId":"antigravity","cwd":"/workspace","title":"Questions"}`, project, workspace, machine), 201)["id"].(string)
	cmd := waitNodeCommand(t, node, base, token, "open")
	node.request("POST", base+"/commands/"+cmd["id"].(string)+"/result", `{"ok":true}`, token, "", 200)
	events := base + "/sessions/" + sid + "/events"
	node.request("POST", events, `{"events":[{"eventId":"capabilities","type":"capabilities","data":{"prompt":true}}]}`, token, "", 200)
	list := "/api/v1/messages/interactions?questionsOnly=1&sessionId=" + sid + "&status=open"
	waitOpen := func(ref string) map[string]any {
		t.Helper()
		for deadline := time.Now().Add(4 * time.Second); ; time.Sleep(20 * time.Millisecond) {
			_, out := owner.request("GET", list, "", "", "", 200)
			items, _ := out["interactions"].([]any)
			if out["openCount"] == float64(len(items)) && out["humanCount"] == float64(len(items)) {
				if ref == "" && len(items) == 0 {
					return nil
				}
				if len(items) == 1 && items[0].(map[string]any)["requestRef"] == ref {
					return items[0].(map[string]any)
				}
			}
			if time.Now().After(deadline) {
				t.Fatalf("expected open human question %q, got %v", ref, out)
			}
		}
	}
	ask := func(prefix string) string {
		t.Helper()
		const input = `{"questions":[{"question":"环境？","options":["(Recommended) SIT","UAT","PRD"],"is_multi_select":false},{"question":"规模？","options":["16","20","39"],"is_multi_select":false}]}`
		body := fmt.Sprintf(`{"events":[
			{"eventId":"%[1]s_start","type":"status","data":{"status":"running"}},
			{"eventId":"%[1]s_call","type":"tool_call","data":{"sessionUpdate":"tool_call","name":"ask_question","kind":"other","title":"Run ask_question","status":"in_progress","toolCallId":"call_%[1]s","rawInput":%[2]s,"args":%[2]s}},
			{"eventId":"%[1]s_pending","type":"tool_result","data":{"sessionUpdate":"tool_call_update","name":"ask_question","kind":"other","title":"Run ask_question","status":"pending","toolCallId":"call_%[1]s"}},
			{"eventId":"%[1]s_delta","type":"assistant_delta","text":"1. 环境？\n2. 规模？"},
			{"eventId":"%[1]s_end","type":"status","data":{"status":"idle"}}
		]}`, prefix, input)
		node.request("POST", events, body, token, "", 200)
		node.request("POST", events, body, token, "", 200)
		item := waitOpen("ask_" + prefix + "_call")
		if item["harnessQuestion"] != true || item["caseStage"] != "human" || item["canRespond"] != true {
			t.Fatalf("wrong question or recipient: %v", item)
		}
		details := item["details"].(map[string]any)
		handoffs, _ := details["handoffs"].([]any)
		questions, _ := details["questions"].([]any)
		if len(handoffs) != 1 || handoffs[0].(map[string]any)["stage"] != "human" || len(questions) != 2 || questions[0].(map[string]any)["options"].([]any)[0] != "(Recommended) SIT" {
			t.Fatalf("incomplete question: %v", details)
		}
		return item["id"].(string)
	}
	replaced := ask("initial")
	node.request("POST", events, `{"events":[
		{"eventId":"background_start","type":"status","data":{"status":"running"}},
		{"eventId":"background_stop","type":"status","data":{"status":"idle"}}
	]}`, token, "", 200)
	if waitOpen("ask_initial_call")["id"] != replaced {
		t.Fatal("background wake changed the pending question")
	}
	old := ask("first")
	owner.account("/api/v1/messages/interactions/"+replaced+"/respond", `{"answerText":"obsolete"}`, 409)
	node.request("POST", events, `{"events":[{"eventId":"manual_reply","type":"user_message","text":"换个问题"}]}`, token, "", 200)
	waitOpen("")
	var status string
	require(t, a.data.QueryRow(t.Context(), `SELECT status FROM aib_interactions WHERE id=$1`, old).Scan(&status))
	if status != "superseded" {
		t.Fatalf("stale question status %q", status)
	}
	owner.account("/api/v1/messages/interactions/"+old+"/respond", `{"answerText":"too late"}`, 409)

	id := ask("second")
	path := "/api/v1/messages/interactions/" + id + "/respond"
	answers := []string{"SIT 16", "UAT 20"}
	key := func(i int) string { return fmt.Sprintf("1dce7762-011c-4ff5-90cf-%012d", i+1) }
	body := func(i int) string { return fmt.Sprintf(`{"answerText":%q}`, answers[i]) }
	type result struct {
		i, status int
		err       error
	}
	start, done := make(chan struct{}), make(chan result, len(answers))
	for i := range answers {
		req, err := http.NewRequestWithContext(t.Context(), "POST", owner.url+path, strings.NewReader(body(i)))
		require(t, err)
		req.AddCookie(owner.cookie)
		req.Header.Set("Origin", owner.url)
		req.Header.Set("X-CSRF-Token", owner.csrf)
		req.Header.Set("X-AIBuilder-Request", "1")
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Idempotency-Key", key(i))
		go func() {
			<-start
			res, err := http.DefaultClient.Do(req)
			if err != nil {
				done <- result{i, 0, err}
				return
			}
			done <- result{i, res.StatusCode, res.Body.Close()}
		}()
	}
	close(start)
	first, second := <-done, <-done
	require(t, first.err)
	require(t, second.err)
	if second.status == 200 {
		first, second = second, first
	}
	if first.status != 200 || second.status != 409 {
		t.Fatalf("answer race returned %d and %d", first.status, second.status)
	}
	_, replay := owner.request("POST", path, body(first.i), "", key(first.i), 200)
	if replay["outcome"] != "won" {
		t.Fatalf("lost successful response on replay: %v", replay)
	}
	waitOpen("")
	var receipts int
	var text string
	require(t, a.state.QueryRow(t.Context(), `SELECT count(*),coalesce(max(b.record->>'text') FILTER (WHERE r.receipt_id=$2),'')
		FROM aib_cp_session_receipts r LEFT JOIN aib_cp_session_inbox b ON b.session_id=r.session_id AND b.id=r.entity_id
		WHERE r.session_id=$1 AND r.kind='inbox'`, sid, "interaction_"+id).Scan(&receipts, &text))
	if receipts != 1 || !strings.Contains(text, answers[first.i]) || strings.Contains(text, answers[second.i]) {
		t.Fatalf("unexpected inbox: count=%d text=%q", receipts, text)
	}
	reply := waitNodeCommand(t, node, base, token, "message")
	payload := reply["payload"].(map[string]any)
	if reply["sessionId"] != sid || payload["text"] != text || payload["controllerMessage"] != true {
		t.Fatalf("reply did not wake original session with a controller-attributed answer: %v", reply["sessionId"])
	}
	var marked bool
	require(t, a.state.QueryRow(t.Context(), `SELECT meta ? 'openHarnessQuestion' FROM aib_cp_sessions WHERE id=$1`, sid).Scan(&marked))
	if marked {
		t.Fatal("resolved question retained an open marker")
	}
	node.request("POST", base+"/commands/"+reply["id"].(string)+"/result", `{"ok":true}`, token, "", 200)
	last := ask("last")
	node.request("POST", events, `{"events":[{"eventId":"close","type":"status","data":{"status":"closed"}}]}`, token, "", 200)
	waitOpen("")
	require(t, a.data.QueryRow(t.Context(), `SELECT status FROM aib_interactions WHERE id=$1`, last).Scan(&status))
	if status != "canceled" {
		t.Fatalf("last question status %q after close", status)
	}
}
