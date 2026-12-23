package app

import (
	"fmt"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/yttydcs/forkself/controller/internal/capabilities/messaging"
)

func waitSessionQuestion(t *testing.T, owner *client, sessionID, ref string) map[string]any {
	t.Helper()
	path := "/api/v1/messages/interactions?questionsOnly=1&sessionId=" + sessionID
	for deadline := time.Now().Add(4 * time.Second); ; time.Sleep(25 * time.Millisecond) {
		_, out := owner.request("GET", path, "", "", "", 200)
		items := out["interactions"].([]any)
		if ref == "" && len(items) == 0 {
			return nil
		}
		if len(items) == 1 && items[0].(map[string]any)["requestRef"] == ref {
			return items[0].(map[string]any)
		}
		if time.Now().After(deadline) {
			t.Fatalf("expected open question %q, got %v", ref, items)
		}
	}
}

func TestSessionAskPG(t *testing.T) {
	a, owner, node, base, token, _, open := setupWorkProject(t)
	sid, secret := open("Question without Case")
	other, otherSecret := open("Another session")
	events := base + "/sessions/" + sid + "/events"
	node.request("POST", events, `{"events":[{"eventId":"can_prompt","type":"capabilities","data":{"prompt":true}},{"eventId":"start","type":"status","data":{"status":"running"}}]}`, token, "", 200)
	path := "/api/v1/sessions/" + sid + "/messages/ask"
	const key = "1dce7762-011c-4ff5-90cf-010203040506"
	const another = "1dce7762-011c-4ff5-90cf-010203040507"
	const body = `{"questions":[{"question":"平台","options":["Windows","Linux"],"is_multi_select":true},{"question":"版本","options":[]}]}`
	owner.request("POST", path, body, "", key, 403)
	node.request("POST", path, body, otherSecret, key, 403)
	node.request("POST", path, body, secret, "invalid", 400)
	for _, invalid := range []string{`null`, `[]`, `{`, `{}{}`, `{"questions":[]}`, `{"questions":[{"question":"Q","options":["a"," a"]}]}`,
		`{"questions":[{"question":"Q","options":[],"nativeRequestId":"mine"}]}`, `{"questions":[],"parentSessionId":"other"}`} {
		node.request("POST", path, invalid, secret, key, 400)
	}
	_, err := a.state.Exec(t.Context(), `UPDATE aib_cp_sessions SET meta=jsonb_set(meta,'{automationScopes}','["automation_config"]') WHERE id=$1`, other)
	require(t, err)
	node.request("POST", "/api/v1/sessions/"+other+"/messages/ask", body, otherSecret, key, 403)
	_, created := node.request("POST", path, body, secret, key, 202)
	ref := created["requestId"].(string)
	if !strings.HasPrefix(ref, "ask_cli_") || created["queued"] != true {
		t.Fatal(created)
	}
	node.request("POST", path, strings.Replace(body, "版本", "日期", 1), secret, key, 409)
	node.request("POST", path, body, secret, another, 409)
	node.request("POST", events, `{"events":[{"eventId":"stop","type":"status","data":{"status":"idle"}}]}`, token, "", 200)
	item := waitSessionQuestion(t, owner, sid, ref)
	if item["harnessQuestion"] != true || item["caseStage"] != "human" || item["details"].(map[string]any)["nativeRequestId"] != nil {
		t.Fatal(item)
	}
	answer := "/api/v1/messages/interactions/" + item["id"].(string) + "/respond"
	owner.account(answer, `{"questionAnswers":[["Linux"],["1"]]}`, 400)
	owner.account(answer, `{"answerText":"Linux 1"}`, 200)
	_, retry := node.request("POST", path, body, secret, key, 202)
	if !reflect.DeepEqual(created, retry) {
		t.Fatal("retry created another question")
	}
	waitSessionQuestion(t, owner, sid, "")
	cmd := waitNodeCommand(t, node, base, token, "message")
	payload := cmd["payload"].(map[string]any)
	if cmd["sessionId"] != sid || !strings.Contains(payload["text"].(string), "Linux 1") || payload["controllerMessage"] != true {
		t.Fatalf("reply did not return to source session: %v", cmd)
	}
}

func TestSessionAskReleaseAndParentPG(t *testing.T) {
	a, owner, node, base, token, _, open := setupWorkProject(t)
	lead, leadToken := open("Parent")
	sid, secret := open("Child")
	_, err := a.state.Exec(t.Context(), `UPDATE aib_cp_sessions SET parent_session_id=$2 WHERE id=$1`, sid, lead)
	require(t, err)
	node.request("POST", base+"/sessions/"+lead+"/events", `{"events":[{"eventId":"can_prompt","type":"capabilities","data":{"prompt":true}}]}`, token, "", 200)
	ask := func(key string) string {
		t.Helper()
		_, created := node.request("POST", "/api/v1/sessions/"+sid+"/messages/ask", `{"questions":[{"question":"请确认","options":[]}]}`, secret, key, 202)
		item := waitSessionQuestion(t, owner, sid, created["requestId"].(string))
		if item["caseStage"] != "parent_session" || item["details"].(map[string]any)["parentSessionId"] != lead {
			t.Fatal(item)
		}
		return item["id"].(string)
	}
	id := ask("1dce7762-011c-4ff5-90cf-010203040510")
	require(t, messaging.UpdateMessageInteraction(t.Context(), a.state, id, "expired", messaging.InteractionResolution{Via: "system", ResolvedAt: time.Now()}))
	second := ask("1dce7762-011c-4ff5-90cf-010203040511")
	node.request("POST", "/api/v1/sessions/"+lead+"/messages/escalate",
		fmt.Sprintf(`{"interactionId":%q,"reason":"User decision"}`, second), leadToken, "1dce7762-011c-4ff5-90cf-010203040512", 200)
	_, out := owner.request("GET", "/api/v1/messages/interactions?questionsOnly=1&humanOnly=1&sessionId="+sid, "", "", "", 200)
	if items := out["interactions"].([]any); len(items) != 1 || items[0].(map[string]any)["id"] != second {
		t.Fatal("escalated question did not reach the human owner")
	}
	owner.account("/api/v1/messages/interactions/"+second+"/respond", `{"answerText":"确认"}`, 200)
}

func TestNativeQuestionParentAnswerPG(t *testing.T) {
	a, owner, node, base, token, _, open := setupWorkProject(t)
	parent, secret := open("Parent")
	child, _ := open("Child")
	_, err := a.state.Exec(t.Context(), `UPDATE aib_cp_sessions SET parent_session_id=$2 WHERE id=$1`, child, parent)
	require(t, err)
	node.request("POST", base+"/sessions/"+parent+"/events", `{"events":[{"eventId":"can_prompt","type":"capabilities","data":{"prompt":true}}]}`, token, "", 200)
	node.request("POST", base+"/sessions/"+child+"/events", `{"events":[{"eventId":"start","type":"status","data":{"status":"running"}},
		{"eventId":"question","type":"question_request","data":{"requestId":"codex-question-parent","questions":[{"question":"A","options":[]},{"question":"B","options":[]}]}}]}`, token, "", 200)
	item := waitSessionQuestion(t, owner, child, "ask_codex-question-parent")
	if item["caseStage"] != "parent_session" {
		t.Fatal(item)
	}
	node.request("POST", "/api/v1/sessions/"+parent+"/messages/answer", fmt.Sprintf(`{"interactionId":%q,"answerText":"One\nTwo"}`, item["id"]), secret, "1dce7762-011c-4ff5-90cf-010203040513", 200)
	cmd := waitNodeCommand(t, node, base, token, "question_answer")
	if cmd["sessionId"] != child || !reflect.DeepEqual(cmd["payload"].(map[string]any)["answers"], []any{[]any{"One"}, []any{"Two"}}) {
		t.Fatal(cmd)
	}
	owner.account("/api/v1/messages/interactions/"+item["id"].(string)+"/respond", `{"questionAnswers":[["late"],["reply"]]}`, 409)
}

func TestNativeQuestionSingleSlotPG(t *testing.T) {
	a, owner, node, base, token, project, open := setupWorkProject(t)
	parent, _ := open("Single slot parent")
	child, _ := open("Single slot child")
	_, err := a.state.Exec(t.Context(), `UPDATE aib_cp_sessions SET parent_session_id=$2 WHERE id=$1`, child, parent)
	require(t, err)
	_, err = a.state.Exec(t.Context(), `INSERT INTO aib_cp_session_budgets(scope,scope_id,max_sessions,foreground_reserve,max_per_account) VALUES('project',$1,1,0,0)`, project)
	require(t, err)
	node.request("POST", base+"/sessions/"+parent+"/events", `{"events":[{"eventId":"can_prompt","type":"capabilities","data":{"prompt":true}}]}`, token, "", 200)
	node.request("POST", base+"/sessions/"+child+"/events", `{"events":[{"eventId":"start","type":"status","data":{"status":"running"}},
		{"eventId":"question","type":"question_request","data":{"requestId":"codex-question-single","questions":[{"question":"A","options":[]}]}}]}`, token, "", 200)
	item := waitSessionQuestion(t, owner, child, "ask_codex-question-single")
	if item["caseStage"] != "human" {
		t.Fatalf("the awaiting child permanently blocks its own responder: %v", item)
	}
	owner.account("/api/v1/messages/interactions/"+item["id"].(string)+"/respond", `{"questionAnswers":[["One"]]}`, 200)
	if cmd := waitNodeCommand(t, node, base, token, "question_answer"); cmd["sessionId"] != child {
		t.Fatal(cmd)
	}
}

func TestNativeQuestionPG(t *testing.T) {
	a, owner, node, base, token, _, open := setupWorkProject(t)
	sid, _ := open("Native question")
	path := base + "/sessions/" + sid + "/events"
	_, wire := node.request("GET", base+"/commands", "", token, "", 200)
	if wire["nativeQuestions"] != true {
		t.Fatal("missing native question capability")
	}
	node.request("POST", path, `{"events":[{"eventId":"start","type":"status","data":{"status":"running"}}]}`, token, "", 200)
	ask := func(suffix string) string {
		t.Helper()
		body := fmt.Sprintf(`{"events":[{"eventId":"request_%[1]s","type":"question_request","data":{"requestId":"codex-question-%[1]s","questions":[{"question":"环境","options":["SIT","UAT"]},{"question":"其他","options":[]}]}}]}`, suffix)
		node.request("POST", path, body, token, "", 200)
		node.request("POST", path, body, token, "", 200)
		item := waitSessionQuestion(t, owner, sid, "ask_codex-question-"+suffix)
		if item["details"].(map[string]any)["nativeRequestId"] != "codex-question-"+suffix {
			t.Fatal(item)
		}
		return "/api/v1/messages/interactions/" + item["id"].(string) + "/respond"
	}
	first := ask("first")
	node.request("POST", path, `{"events":[{"eventId":"cancel","type":"question_canceled","data":{"requestId":"codex-question-first"}}]}`, token, "", 200)
	waitSessionQuestion(t, owner, sid, "")
	const valid = `{"questionAnswers":[["SIT"],["1\n2"]]}`
	owner.account(first, valid, 409)
	current := ask("second")
	node.request("POST", path, `{"events":[{"eventId":"late_cancel","type":"question_canceled","data":{"requestId":"codex-question-first"}}]}`, token, "", 200)
	for _, body := range []string{`{"questionAnswers":["SIT","2"]}`, `{"questionAnswers":[["SIT"]]}`, `{"questionAnswers":[["SIT","UAT"],["2"]]}`, `{"answerText":"one"}`,
		`{"questionAnswers":[["SIT"],[" "]]}`, `{"questionAnswers":[["SIT"],["2"]],"answerText":"other"}`} {
		owner.account(current, body, 400)
	}
	const key = "1dce7762-011c-4ff5-90cf-010203040506"
	_, result := owner.request("POST", current, valid, "", key, 200)
	_, retry := owner.request("POST", current, valid, "", key, 200)
	if retry["replayed"] != true || result["outcome"] != "won" {
		t.Fatal(result, retry)
	}
	owner.account(current, valid, 409)
	cmd := waitNodeCommand(t, node, base, token, "question_answer")
	payload := cmd["payload"].(map[string]any)
	if cmd["sessionId"] != sid || cmd["id"] != result["commandId"] || payload["requestId"] != "codex-question-second" ||
		!reflect.DeepEqual(payload["answers"], []any{[]any{"SIT"}, []any{"1\n2"}}) {
		t.Fatal(cmd)
	}
	node.request("POST", base+"/commands/"+cmd["id"].(string)+"/result", `{"ok":true}`, token, "", 200)
	waitSessionQuestion(t, owner, sid, "")
	last := ask("last")
	node.request("POST", path, `{"events":[{"eventId":"idle","type":"status","data":{"status":"idle"}},
		{"eventId":"next","type":"status","data":{"status":"running"}}]}`, token, "", 200)
	waitSessionQuestion(t, owner, sid, "")
	owner.account(last, valid, 409)
	var commands, inbox int
	require(t, a.state.QueryRow(t.Context(), `SELECT (SELECT count(*) FROM aib_cp_commands WHERE session_id=$1 AND kind='question_answer'),
 (SELECT count(*) FROM aib_cp_session_receipts WHERE session_id=$1 AND kind='inbox')`, sid).Scan(&commands, &inbox))
	if commands != 1 || inbox != 0 {
		t.Fatalf("expected one RPC and no new turns, got %d commands and %d inbox entries", commands, inbox)
	}
}
