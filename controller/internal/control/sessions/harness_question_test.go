package sessions

import (
	"strings"
	"testing"
	"time"

	"github.com/yttydcs/forkself/controller/internal/contract"
)

func questionToolEvent(id, kind string) contract.IncomingEvent {
	data := map[string]any{
		"sessionUpdate": "tool_call", "status": "in_progress", "name": "ask_question", "toolCallId": "call_123",
		"rawInput": map[string]any{"parentSessionId": "not-the-parent", "questions": []any{
			map[string]any{"question": "环境？", "options": []any{"(Recommended) SIT", "UAT"}, "is_multi_select": false},
			map[string]any{"question": "用例？", "options": []any{"首页", "工作台"}, "is_multi_select": true},
			map[string]any{"question": "备注？", "options": []any{}, "is_multi_select": false},
		}},
	}
	if kind == "tool_result" {
		data["sessionUpdate"], data["status"] = "tool_call_update", "pending"
	}
	return contract.IncomingEvent{EventID: id, Type: kind, Data: data}
}

func TestHarnessQuestionValidation(t *testing.T) {
	raw := func(text string, options ...any) map[string]any {
		return map[string]any{"questions": []any{map[string]any{"question": text, "options": options, "is_multi_select": false}}}
	}
	for _, data := range []any{
		nil, map[string]any{}, map[string]any{"questions": make([]any, 17)},
		raw("", "Yes"), raw("Question", 1), raw("Question", "A", " A "), raw("Question", "x\x00y"),
		raw("Question", make([]any, 33)...), raw(strings.Repeat("文", 1100), strings.Repeat("答", 1100)),
	} {
		if parseHarnessQuestions(data) != nil {
			t.Fatal("accepted malformed or oversized question")
		}
	}
	first := questionToolEvent("call", "tool_call")
	for _, key := range []string{"status", "toolCallId", "name", "sessionUpdate", "rawOutput", "rawInput"} {
		last := questionToolEvent("pending", "tool_result")
		last.Data[key] = "other"
		if trackQuestionTool(trackQuestionTool(nil, first), last) != nil {
			t.Fatalf("accepted incompatible %s", key)
		}
	}
}

func TestHarnessQuestionProjectionPG(t *testing.T) {
	ctx, now := t.Context(), time.Now().UTC()
	r := budgetFixture(t)
	if _, err := r.pool.Exec(ctx, `UPDATE aib_cp_machines SET token_hash=$1 WHERE id='m'`, digest([]byte("node-token"))); err != nil {
		t.Fatal(err)
	}
	// A restored session retains its platform backup timestamp.
	if _, err := r.pool.Exec(ctx, `UPDATE aib_cp_sessions SET harness_id='antigravity',parent_session_id='b',work_case_id='slow',archive_updated_at=now() WHERE id='a'`); err != nil {
		t.Fatal(err)
	}
	node := Node{Instance: Instance{MachineID: "m", InstanceID: "i"}, Token: "node-token"}
	appendEvents := func(id string, events ...contract.IncomingEvent) {
		t.Helper()
		if _, err := r.Append(ctx, node, id, Ingest{Events: events}, now); err != nil {
			t.Fatal(err)
		}
	}
	status := func(id, state string) contract.IncomingEvent {
		return contract.IncomingEvent{EventID: id, Type: "status", Data: map[string]any{"status": state}}
	}
	check := func(open string, count int) {
		t.Helper()
		var actual string
		var n int
		err := r.pool.QueryRow(ctx, `SELECT coalesce(meta->>'openHarnessQuestion',''),
          (SELECT count(*) FROM aib_cp_session_message_outbox WHERE payload->>'kind' LIKE 'harness_question%')
          FROM aib_cp_sessions WHERE id='a'`).Scan(&actual, &n)
		if err != nil || actual != open || n != count {
			t.Fatalf("open=%q rows=%d, want %q and %d: %v", actual, n, open, count, err)
		}
	}
	call := questionToolEvent("ask1", "tool_call")
	update := questionToolEvent("upd1", "tool_result")
	start, stop := status("start", "running"), status("stop", "idle")
	appendEvents("c", start, call, update, stop) // Another harness.
	appendEvents("a", start, call)
	appendEvents("a", update)
	appendEvents("a", contract.IncomingEvent{EventID: "answer", Type: "assistant_delta", Text: "1. SIT 2. UAT"})
	check("", 0)
	appendEvents("a", stop)
	appendEvents("a", start, call, update, stop)
	appendEvents("a", status("idle", "idle"))
	check("ask_ask1", 1)
	var projected bool
	err := r.pool.QueryRow(ctx, `SELECT payload @> '{"kind":"harness_question","workCaseId":"slow","requestId":"ask_ask1",
      "details":{"sourceEventId":"ask1","parentSessionId":"b","questions":[
      {"question":"环境？","options":["(Recommended) SIT","UAT"],"multiple":false},
      {"question":"用例？","options":["首页","工作台"],"multiple":true},{"question":"备注？","options":[],"multiple":false}]}}'
      FROM aib_cp_session_message_outbox WHERE session_id='a' AND row_key='ask1'`).Scan(&projected)
	if err != nil || !projected {
		t.Fatalf("untrusted or incomplete question payload: %v", err)
	}
	appendEvents("a", contract.IncomingEvent{EventID: "old", Type: "user_message", Data: map[string]any{"replayed": true}})
	check("ask_ask1", 1)
	appendEvents("a", contract.IncomingEvent{EventID: "next", Type: "user_message", Text: "UAT"}, status("run2", "running"))
	check("", 2)
	var superseded map[string]any
	err = r.pool.QueryRow(ctx, `SELECT payload FROM aib_cp_session_message_outbox WHERE session_id='a' AND row_key='next'`).Scan(&superseded)
	if err != nil || superseded["kind"] != "harness_question_superseded" || superseded["requestId"] != "ask_ask1" {
		t.Fatalf("request mismatch: %v %v", superseded, err)
	}
	for _, ending := range []string{"completed", "canceled", "failed", "turnFailed", "other_tool", "no_update", "replayed", "bad_input"} {
		call := questionToolEvent(ending+"_call", "tool_call")
		update := questionToolEvent(ending+"_update", "tool_result")
		stop := status(ending+"_stop", "idle")
		batch := []contract.IncomingEvent{status(ending+"_start", "running"), call, update}
		switch ending {
		case "completed", "canceled", "failed":
			done := questionToolEvent(ending+"_done", "tool_result")
			done.Data["status"] = ending
			batch = append(batch, done)
		case "turnFailed":
			stop.Data[ending] = true
		case "other_tool":
			batch = append(batch, contract.IncomingEvent{EventID: "other", Type: "tool_call"})
		case "no_update":
			batch = batch[:2]
		case "replayed":
			call.Data[ending], update.Data[ending] = true, true
		case "bad_input":
			update.Data["rawInput"] = map[string]any{"questions": false}
		}
		appendEvents("a", append(batch, stop)...)
		check("", 2)
	}
	appendEvents("a", status("last_start", "running"), questionToolEvent("last", "tool_call"),
		questionToolEvent("last_pending", "tool_result"), status("last_stop", "idle"))
	check("ask_last", 3)
	for _, source := range []string{"timer", "messaging", "work_case", "interaction:intr_123"} {
		entry := InboxEntry{ID: "inbox_" + source, Kind: "message", Source: source, Text: "notice", Attributes: []byte(`{"workCaseId":"slow"}`)}
		msg, err := entry.notification(Session{HarnessID: "antigravity"})
		if err != nil || msg.Payload["controllerMessage"] != true || msg.EventData["source"] != source {
			t.Fatalf("notification lost its origin: %#v %v", msg, err)
		}
		prefix := strings.ReplaceAll(source, ":", "_")
		appendEvents("a", contract.IncomingEvent{EventID: prefix + "_msg", Type: "user_message", Text: entry.Text, Data: msg.EventData},
			status(prefix+"_begin", "running"), status(prefix+"_end", "idle"))
		check("ask_last", 3)
	}
	appendEvents("a", status("resume", "running"), questionToolEvent("replacement", "tool_call"),
		questionToolEvent("replacement_pending", "tool_result"))
	check("ask_last", 3)
	appendEvents("a", status("replacement_stop", "idle"))
	check("ask_replacement", 5)
	err = r.pool.QueryRow(ctx, `SELECT payload FROM aib_cp_session_message_outbox
      WHERE session_id='a' AND payload->>'kind'='harness_question_superseded' AND payload->>'requestId'='ask_last'`).Scan(&superseded)
	if err != nil {
		t.Fatalf("missing supersession of previous question: %v", err)
	}
	appendEvents("a", status("close", "closed"))
	check("", 6)
	var canceled bool
	err = r.pool.QueryRow(ctx, `SELECT EXISTS(SELECT FROM aib_cp_session_message_outbox
      WHERE session_id='a' AND payload @> '{"kind":"harness_question_canceled","requestId":"ask_replacement"}')`).Scan(&canceled)
	if err != nil || !canceled {
		t.Fatalf("missing cancellation of last question: %v", err)
	}
	if _, err := r.ChangeArchive(ctx, "u", "a", true, now); err != nil {
		t.Fatal(err)
	}
	check("", 6)
	// Archiving can be the first save after an out-of-band terminal transition.
	if _, err := r.pool.Exec(ctx, `UPDATE aib_cp_sessions SET status='closed',harness_id='antigravity',
      meta=meta||'{"openHarnessQuestion":"ask_abandoned"}' WHERE id='b'`); err != nil {
		t.Fatal(err)
	}
	if _, err := r.ChangeArchive(ctx, "u", "b", true, now); err != nil {
		t.Fatal(err)
	}
	err = r.pool.QueryRow(ctx, `SELECT NOT (meta ? 'openHarnessQuestion') AND EXISTS(SELECT FROM aib_cp_session_message_outbox
      WHERE session_id='b' AND payload @> '{"kind":"harness_question_canceled","requestId":"ask_abandoned"}')
      FROM aib_cp_sessions WHERE id='b'`).Scan(&canceled)
	if err != nil || !canceled {
		t.Fatalf("missing archive cancellation: %v", err)
	}
}
