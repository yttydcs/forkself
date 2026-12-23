package platform

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"
)

func codexQuestionFrame(id any, thread, turn string) map[string]any {
	return map[string]any{"id": id, "method": "item/tool/requestUserInput", "params": map[string]any{
		"threadId": thread, "turnId": turn, "itemId": "private-item", "isBlocking": true,
		"questions": []any{
			map[string]any{"id": "private-target", "header": "Build", "question": "Which target?", "options": []any{
				map[string]any{"label": "Desktop", "description": "Native Windows client"},
				map[string]any{"label": "Web", "description": "Browser"},
			}},
			map[string]any{"id": "private-path", "header": "", "question": "Where?", "options": nil},
		},
	}}
}

// Intentionally issue the server request before returning turn/start. A handler
// that waits for an answer or for turn/start inside the reader deadlocks here.
func TestCodexQuestionPeer(t *testing.T) {
	if os.Args[len(os.Args)-1] != "codex-question-peer" {
		return
	}
	scan := bufio.NewScanner(os.Stdin)
	enc := json.NewEncoder(os.Stdout)
	for scan.Scan() {
		var m map[string]any
		if json.Unmarshal(scan.Bytes(), &m) != nil {
			os.Exit(2)
		}
		reply := func(result any) { _ = enc.Encode(map[string]any{"id": m["id"], "result": result}) }
		switch stringValue(m, "method") {
		case "initialize":
			reply(map[string]any{})
		case "config/read":
			reply(map[string]any{"config": map[string]any{"model": "fixture-model"}})
		case "model/list":
			reply(map[string]any{"data": []any{map[string]any{"model": "fixture-model", "isDefault": true}}})
		case "thread/start":
			cwd, _ := os.Getwd()
			reply(map[string]any{"thread": map[string]any{"id": "thread", "cwd": cwd}, "model": "fixture-model"})
		case "turn/start":
			_ = enc.Encode(codexQuestionFrame(96, "thread", "old"))
			_ = enc.Encode(codexQuestionFrame(97, "thread", "turn"))
			reply(map[string]any{"turn": map[string]any{"id": "turn"}})
		case "":
			if m["id"] != float64(97) {
				os.Exit(3)
			}
			_ = enc.Encode(map[string]any{"method": "item/agentMessage/delta", "params": map[string]any{"threadId": "thread", "delta": scan.Text()}})
			_ = enc.Encode(map[string]any{"method": "turn/completed", "params": map[string]any{"threadId": "thread", "turn": map[string]any{"id": "turn", "status": "completed"}}})
		}
	}
	os.Exit(0)
}

func TestCodexQuestionWireRoundTrip(t *testing.T) {
	sink := newNativeSink()
	profile := nativeProfile(t, "codex-question-peer")
	profile.Args = []string{"-test.run=^TestCodexQuestionPeer$", "--", "codex-question-peer"}
	adapter, err := NewCodex(profile, t.TempDir(), sink.emit)
	if err != nil {
		t.Fatal(err)
	}
	c := adapter.(*Codex)
	defer c.Close()
	ctx := nativeContext(t)
	if err := c.Configure(SessionOptions{AutoApprove: true}); err != nil {
		t.Fatal(err)
	}
	if _, _, err := c.Open(ctx, ""); err != nil {
		t.Fatal(err)
	}
	completion, err := c.StartPrompt(ctx, "ask")
	if err != nil {
		t.Fatal(err)
	}
	event := sink.wait(t, "question_request")
	id := stringValue(event.data, "requestId")
	raw, _ := json.Marshal(event.data)
	if !strings.HasPrefix(id, "codex-question-") || strings.Contains(string(raw), "private-") || c.HasPendingPermissions() || !c.HasPendingQuestion() {
		t.Fatalf("unexpected question %s", raw)
	}
	questions := event.data["questions"].([]sessionQuestion)
	if !reflect.DeepEqual(questions, []sessionQuestion{
		{Question: "Build · Which target?", Options: []string{"Desktop — Native Windows client", "Web — Browser"}},
		{Question: "Where?", Options: []string{}},
	}) {
		t.Fatal(questions)
	}
	r := Runtime{ctx: ctx, sessions: map[string]*ownedSession{"test": {ready: true, busy: true, adapter: c}}}
	cmd := Command{Type: "question_answer", SessionID: "test", Payload: map[string]any{"requestId": id, "answers": []any{[]any{questions[0].Options[1]}, []any{"~/输出"}}}}
	if err := r.execute(cmd); err != nil {
		t.Fatal(err)
	}
	if err := r.execute(cmd); err == nil {
		t.Fatal("duplicate reply")
	}
	if err := <-completion; err != nil {
		t.Fatal(err)
	}
	echo := sink.wait(t, "assistant_delta").text
	var got map[string]any
	if json.Unmarshal([]byte(echo), &got) != nil || got["id"] != float64(97) {
		t.Fatal(echo)
	}
	answers := map[string]any{"private-target": map[string]any{"answers": []any{"Web"}}, "private-path": map[string]any{"answers": []any{"~/输出"}}}
	if !reflect.DeepEqual(objectValue(got, "result"), map[string]any{"answers": answers}) {
		t.Fatal(echo)
	}
	sink.mu.Lock()
	defer sink.mu.Unlock()
	for _, e := range sink.events {
		if e.kind == "question_canceled" || e.kind == "permission_request" {
			t.Fatalf("unexpected %s", e.kind)
		}
	}
}

func codexQuestionFixture() (*Codex, *nativeSink, *approvalOutput) {
	sink := newNativeSink()
	out := &approvalOutput{}
	c := &Codex{emit: sink.emit, wire: &Wire{in: out}, nativeID: "thread", turnID: "turn", turnDone: make(chan error, 1), autoApprove: true}
	return c, sink, out
}

func TestCodexQuestionValidation(t *testing.T) {
	for _, tc := range []string{"secret", "bad secret flag", "duplicate ID", "duplicate label", "empty", "oversized", "over budget", "old controller"} {
		t.Run(tc, func(t *testing.T) {
			c, sink, out := codexQuestionFixture()
			frame := codexQuestionFrame("rpc", "thread", "turn")
			params := objectValue(frame, "params")
			questions := arrayValue(params, "questions")
			first := questions[0].(map[string]any)
			switch tc {
			case "secret":
				first["isSecret"] = true
			case "bad secret flag":
				first["isSecret"] = "true"
			case "duplicate ID":
				first["id"] = "private-path"
			case "duplicate label":
				arrayValue(first, "options")[1].(map[string]any)["label"] = "Desktop"
			case "empty":
				first["question"] = " "
			case "oversized":
				first["question"] = strings.Repeat("问", 1366)
			case "over budget":
				first["question"] = strings.Repeat("问", 1200)
				questions[1].(map[string]any)["question"] = strings.Repeat("问", 1200)
			case "old controller":
				c.nativeQuestions = new(atomic.Bool)
			}
			c.onMessage(frame)
			var rpc map[string]any
			if len(sink.events) != 0 || c.HasPendingQuestion() || json.Unmarshal(out.Bytes(), &rpc) != nil || rpc["error"] == nil || strings.Contains(out.String(), "private-") {
				t.Fatalf("unexpected response %q, events %v", out.String(), sink.events)
			}
		})
	}
}

func TestCodexQuestionControllerNegotiation(t *testing.T) {
	var supported atomic.Bool
	peer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if !supported.Load() {
			fmt.Fprint(w, `{"commands":[]}`)
			return
		}
		fmt.Fprint(w, `{"commands":[],"nativeQuestions":true}`)
	}))
	defer peer.Close()
	store := batchStore(t, peer.URL)
	r := Runtime{store: store, client: NewClient(peer.URL, store)}
	c, _, out := codexQuestionFixture()
	c.nativeQuestions = r.client.nativeQuestions
	c.emit = func(kind, text string, data map[string]any) error { return r.emit("session-a", kind, text, data) }
	c.onMessage(codexQuestionFrame("first", "thread", "turn"))
	if _, ok := store.First(); ok || !strings.Contains(out.String(), "error") {
		t.Fatal("queued a question without negotiation")
	}
	for i, enabled := range []bool{false, true, false} {
		supported.Store(enabled)
		if _, err := r.client.Commands(t.Context()); err != nil {
			t.Fatal(err)
		}
		out.Reset()
		c.onMessage(codexQuestionFrame(i, "thread", "turn"))
		if c.HasPendingQuestion() != enabled || (out.Len() == 0) != enabled {
			t.Fatalf("support %t, response %s", enabled, out.String())
		}
		if enabled {
			if _, ok := store.First(); !ok {
				t.Fatal("missing question event")
			}
			c.onMessage(map[string]any{"method": "serverRequest/resolved", "params": map[string]any{"threadId": "thread", "requestId": i}})
		}
	}
}

func TestCodexQuestionScopeAndReplay(t *testing.T) {
	c, sink, out := codexQuestionFixture()
	for _, entry := range [][2]string{{"other", "turn"}, {"thread", "old"}, {"", "turn"}, {"thread", ""}} {
		c.onMessage(codexQuestionFrame("rpc", entry[0], entry[1]))
	}
	if len(sink.events) > 0 || out.Len() > 0 || c.HasPendingQuestion() {
		t.Fatal("replayed question escaped its turn")
	}
	ask := codexQuestionFrame("rpc", "thread", "turn")
	c.onMessage(ask)
	c.onMessage(ask)
	if len(sink.events) != 1 || out.Len() != 0 {
		t.Fatal(sink.events, out.String())
	}
	id := stringValue(sink.events[0].data, "requestId")
	c.onMessage(codexQuestionFrame("second", "thread", "turn"))
	if !strings.Contains(out.String(), "error") || !strings.Contains(out.String(), "second") || len(sink.events) != 1 {
		t.Fatal(out.String())
	}
	out.Reset()
	valid := [][]string{{"Desktop"}, {"test"}}
	if err := c.AnswerQuestion(t.Context(), "wrong", valid); err == nil {
		t.Fatal("foreign reply")
	}
	for _, a := range [][][]string{nil, {{"Desktop"}}, {{"Desktop", "Web"}, {"answer"}}, {{"Other"}, {" "}}, {{"Other"}, {strings.Repeat("a", 8000)}}} {
		if err := c.AnswerQuestion(t.Context(), id, a); err == nil {
			t.Fatal("accepted invalid answer", a)
		}
	}
	if out.Len() > 0 || !c.HasPendingQuestion() {
		t.Fatal(out.String())
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if err := c.AnswerQuestion(ctx, id, valid); err == nil {
		t.Fatal("canceled command sent")
	}
	if err := c.AnswerQuestion(t.Context(), id, valid); err != nil {
		t.Fatal(err)
	}
	c.onMessage(ask)
	if c.HasPendingQuestion() || strings.Count(out.String(), "\n") != 1 || !strings.Contains(out.String(), "Desktop") {
		t.Fatal(out.String())
	}
}

func TestCodexQuestionBlocksResumeUpdate(t *testing.T) {
	c, _, _ := codexQuestionFixture()
	s := &ownedSession{adapter: c, ready: true, busy: true, nativeSessionID: "thread", turnStartCommandID: "start", caps: Capabilities{Resume: true, Prompt: true}}
	r := Runtime{sessions: map[string]*ownedSession{"session": s}}
	c.onMessage(codexQuestionFrame("pending", "thread", "turn"))
	update := selfUpdatePayload{guardIdle: true, resumeAfterUpdate: true}
	if err := r.beginNodeSwitch(update); err == nil || !strings.Contains(err.Error(), "question") {
		t.Fatalf("lost pending question at update: %v", err)
	}
	c.onMessage(map[string]any{"method": "serverRequest/resolved", "params": map[string]any{"threadId": "thread", "requestId": "pending"}})
	if err := r.beginNodeSwitch(update); err != nil {
		t.Fatal(err)
	}
}

func TestCodexQuestionCancellation(t *testing.T) {
	for _, kind := range []string{"resolved", "turn/completed", "exit", "close"} {
		t.Run(kind, func(t *testing.T) {
			c, sink, out := codexQuestionFixture()
			c.onMessage(codexQuestionFrame(float64(14), "thread", "turn"))
			id := stringValue(sink.wait(t, "question_request").data, "requestId")
			resolve := func(thread string, id any) {
				c.onMessage(map[string]any{"method": "serverRequest/resolved", "params": map[string]any{"threadId": thread, "requestId": id}})
			}
			resolve("other", float64(14))
			resolve("thread", "14")
			resolve("thread", float64(15))
			if !c.HasPendingQuestion() {
				t.Fatal("canceled another question")
			}
			c.permissions = map[string]codexPermission{"unrelated": {id: "14"}}
			switch kind {
			case "resolved":
				resolve("thread", float64(14))
			case "turn/completed":
				c.onMessage(map[string]any{"method": kind, "params": map[string]any{"threadId": "thread", "turn": map[string]any{"id": "turn", "status": "interrupted"}}})
			case "exit":
				c.onExit(fmt.Errorf("fixture exit"))
			case "close":
				c.wire = nil
				_ = c.Close()
			}
			resolve("thread", float64(14))
			if !c.HasPendingPermissions() {
				t.Fatal("numeric question resolved a string permission ID")
			}
			if c.HasPendingQuestion() || stringValue(sink.wait(t, "question_canceled").data, "requestId") != id {
				t.Fatal(sink.events)
			}
			if err := c.AnswerQuestion(t.Context(), id, [][]string{{"Desktop"}, {"test"}}); err == nil || out.Len() != 0 {
				t.Fatal("late reply sent")
			}
			canceled := 0
			for _, e := range sink.events {
				if e.kind == "question_canceled" {
					canceled++
				}
			}
			if canceled != 1 {
				t.Fatal(sink.events)
			}
		})
	}
}
