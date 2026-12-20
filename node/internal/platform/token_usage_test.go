package platform

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"maps"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func assertTokenEvents(t *testing.T, sink *nativeSink, want ...map[string]any) {
	t.Helper()
	sink.mu.Lock()
	defer sink.mu.Unlock()
	var got []nativeEvent
	for _, e := range sink.events {
		if e.kind == "token_usage" {
			got = append(got, e)
		}
	}
	if len(got) != len(want) {
		t.Fatalf("got %d token events %+v, want %d", len(got), got, len(want))
	}
	for i, event := range got {
		if event.text != "" || !maps.Equal(event.data, want[i]) {
			t.Errorf("event %d got %+v, want %v", i, event, want[i])
		}
	}
}

func TestPiTokenUsagePerAssistantResponse(t *testing.T) {
	sink := newNativeSink()
	p := &Pi{emit: sink.emit}
	msg := usageNotification(t, `{"role":"assistant","provider":"vendor","model":"alias","responseModel":"actual","responseId":"r1","stopReason":"toolUse","usage":{"input":2,"cacheRead":8,"cacheWrite":1,"output":4,"reasoning":3,"totalTokens":15}}`)
	for _, kind := range []string{"message_update", "message_end", "turn_end", "agent_end"} {
		p.onMessage(map[string]any{"type": kind, "message": msg, "messages": []any{msg}})
	}
	p.onMessage(usageNotification(t, `{"type":"message_end","message":{"role":"assistant","model":"other","stopReason":"aborted","usage":{"input":3,"output":1}}}`))
	p.onMessage(usageNotification(t, `{"type":"message_end","message":{"role":"user","usage":{"input":10,"output":1}}}`))
	id := stringValue(piTokenUsage(msg), "usageId")
	if id == "" {
		t.Fatal("missing native response receipt")
	}
	assertTokenEvents(t, sink,
		map[string]any{"modelId": "vendor/actual", "usageId": id, "inputTokens": int64(2), "cachedTokens": int64(8), "cacheWriteTokens": int64(1), "outputTokens": int64(4), "totalTokens": int64(15)},
		map[string]any{"modelId": "other", "inputTokens": int64(3), "cachedTokens": int64(0), "cacheWriteTokens": int64(0), "outputTokens": int64(1), "totalTokens": int64(4)})
}

func TestPiTokenUsageReceiptIsProviderScoped(t *testing.T) {
	key := func(provider, id string) string {
		msg := map[string]any{"provider": provider, "responseId": id, "usage": map[string]any{"input": 8.0, "output": 1.0}}
		return stringValue(piTokenUsage(msg), "usageId")
	}
	long := strings.Repeat("x", 256)
	first := key("a", long)
	if first == "" || len(first) > 256 || first != key("a", long) || first == key("b", long) || key("a:", "b") == key("a", ":b") || key("a", "") != "" {
		t.Fatal("Pi usage receipt must be stable, bounded, and scoped to the native provider")
	}
}

func TestTokenUsageExcludesReplayedTools(t *testing.T) {
	for _, suppress := range []bool{false, true} {
		r, open := reclaimRuntime(t, 1)
		open.Payload["resumeSessionId"] = "history-tools"
		open.Payload["suppressReplay"] = suppress
		if err := r.store.SaveNativeBinding(profileFingerprint(r.cfg.Harnesses[0]), "history-tools", r.cfg.Roots[0], ""); err != nil {
			t.Fatal(err)
		}
		if err := r.execute(open); err != nil {
			t.Fatal(err)
		}
		acp := r.sessions[open.SessionID].adapter.(*ACP)
		for _, kind := range []string{"tool_call", "tool_result"} {
			if err := acp.emit(kind, "", map[string]any{"toolCallId": "live-tool"}); err != nil {
				t.Fatal(err)
			}
			events := sessionEventsOfType(t, r, open.SessionID, kind)
			if !suppress {
				if len(events) != 2 || events[0].Data["replayed"] != true || events[0].Data["truncated"] != true || events[0].Data["toolCallId"] != "old-tool" {
					t.Fatalf("historical %s lost replay marker", kind)
				}
				events = events[1:]
			}
			if len(events) != 1 || events[0].Data["toolCallId"] != "live-tool" || events[0].Data["replayed"] == true {
				t.Fatalf("live %s misclassified", kind)
			}
		}
	}
}

func TestPiTokenUsageRejectsIncompleteOrInvalidBreakdowns(t *testing.T) {
	for _, raw := range []string{
		`{"totalTokens":20}`, `{"input":0,"output":0}`, `{"input":1,"output":2,"totalTokens":50}`,
		`{"input":5,"cacheRead":-1,"output":2}`, `{"input":1.5,"output":2}`, `{"input":"5","output":1}`,
		`{"input":9007199254740991,"output":1}`, `{"input":1e20,"output":0}`,
	} {
		if data := piTokenUsage(map[string]any{"usage": usageNotification(t, raw)}); data != nil {
			t.Errorf("invalid usage %s emitted %v", raw, data)
		}
	}
}

func TestACPTokenUsageOnlyCountsExplicitPerCallUpdate(t *testing.T) {
	sink := newNativeSink()
	a := &ACP{nativeID: "native", emit: sink.emit}
	for _, update := range []string{
		`{"sessionUpdate":"usage_update","used":22,"size":100,"cumulativeUsage":{"inputTokens":53,"outputTokens":7,"totalTokens":60}}`,
		`{"sessionUpdate":"token_usage","model":"m","usage":{"inputTokens":20,"cachedReadTokens":12,"cachedWriteTokens":3,"outputTokens":4,"thoughtTokens":1,"totalTokens":24}}`,
		`{"sessionUpdate":"token_usage","usage":{"totalTokens":100}}`,
		`{"sessionUpdate":"token_usage","usage":{"inputTokens":8,"cachedReadTokens":9,"outputTokens":3,"totalTokens":11}}`,
		`{"sessionUpdate":"token_usage","usage":{"inputTokens":8,"outputTokens":3,"totalTokens":9}}`,
	} {
		a.receive(usageNotification(t, `{"method":"session/update","params":{"sessionId":"native","update":`+update+`}}`))
	}
	assertTokenEvents(t, sink, map[string]any{"modelId": "m", "inputTokens": int64(5), "cachedTokens": int64(12), "cacheWriteTokens": int64(3), "outputTokens": int64(4), "totalTokens": int64(24)})
}

func TestACPTokenUsageOptsInWithoutCountingPromptResult(t *testing.T) {
	sink := newNativeSink()
	adapter, err := NewACP(corePeer(t, "acp-peer"), t.TempDir(), sink.emit)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = adapter.Close() })
	ctx := nativeContext(t)
	if _, _, err = adapter.Open(ctx, ""); err != nil {
		t.Fatal(err)
	}
	if err = adapter.Prompt(ctx, "usage"); err != nil {
		t.Fatal(err)
	}
	assertTokenEvents(t, sink, map[string]any{"modelId": "m", "inputTokens": int64(10), "cachedTokens": int64(0), "cacheWriteTokens": int64(0), "outputTokens": int64(2), "totalTokens": int64(12)})
}

func TestCodexTokenUsageTracksCumulativeBreakdownAcrossTurns(t *testing.T) {
	sink := newNativeSink()
	c := &Codex{nativeID: "native", turnID: "t1", turnDone: make(chan error, 1), emit: sink.emit}
	c.usage.model = "original"
	notify := func(id, raw string) {
		c.onMessage(usageNotification(t, `{"method":"thread/tokenUsage/updated","params":{"threadId":"native","turnId":"`+id+`","tokenUsage":`+raw+`}}`))
	}
	first := `{"total":{"totalTokens":33,"inputTokens":30,"cachedInputTokens":17,"cacheWriteInputTokens":2,"outputTokens":3,"reasoningOutputTokens":1},"last":{"totalTokens":10,"inputTokens":8,"outputTokens":2}}`
	notify("t1", first)
	notify("t1", first)
	notify("t1", `{"last":{"totalTokens":100,"inputTokens":80,"outputTokens":20}}`)
	notify("t1", `{"total":{"totalTokens":999,"inputTokens":30,"cachedInputTokens":17,"cacheWriteInputTokens":2,"outputTokens":3}}`)
	notify("t1", `{"total":{"inputTokens":30,"cachedInputTokens":31,"outputTokens":3}}`)
	notify("t1", `{"total":{"inputTokens":1,"outputTokens":1}}`)
	notify("other", `{"total":{"inputTokens":999,"outputTokens":999}}`)
	c.turnID = "t2"
	c.onMessage(usageNotification(t, `{"method":"model/rerouted","params":{"threadId":"native","turnId":"t2","toModel":"rerouted"}}`))
	notify("t2", `{"total":{"input_tokens":45,"cached_input_tokens":22,"cache_write_input_tokens":5,"output_tokens":7,"total_tokens":52}}`)
	assertTokenEvents(t, sink,
		map[string]any{"modelId": "original", "inputTokens": int64(11), "cachedTokens": int64(17), "cacheWriteTokens": int64(2), "outputTokens": int64(3), "totalTokens": int64(33)},
		map[string]any{"modelId": "rerouted", "inputTokens": int64(7), "cachedTokens": int64(5), "cacheWriteTokens": int64(3), "outputTokens": int64(4), "totalTokens": int64(19)})
}

func TestCodexTokenUsageResumeDoesNotChargeHistory(t *testing.T) {
	for _, replayBeforeTurn := range []bool{true, false} {
		sink := newNativeSink()
		c := &Codex{nativeID: "native", emit: sink.emit, usage: codexTokenMeter{needsBaseline: true}}
		if !replayBeforeTurn {
			c.turnDone, c.turnID = make(chan error, 1), "t"
		}
		c.onMessage(usageNotification(t, `{"method":"thread/tokenUsage/updated","params":{"threadId":"native","turnId":"t","tokenUsage":{"total":{"inputTokens":80,"outputTokens":20},"last":{"inputTokens":40,"outputTokens":4}}}}`))
		c.turnDone, c.turnID = make(chan error, 1), "t"
		c.onMessage(usageNotification(t, `{"method":"thread/tokenUsage/updated","params":{"threadId":"native","turnId":"t","token_usage":{"total":{"inputTokens":86,"outputTokens":22}}}}`))
		assertTokenEvents(t, sink, map[string]any{"inputTokens": int64(6), "cachedTokens": int64(0), "cacheWriteTokens": int64(0), "outputTokens": int64(2), "totalTokens": int64(8)})
	}
}

func TestCodexTokenUsageBeforeTurnStartReply(t *testing.T) {
	sink := newNativeSink()
	adapter, err := NewCodex(nativeProfile(t, "native-codex"), t.TempDir(), sink.emit)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = adapter.Close() })
	ctx := nativeContext(t)
	if _, _, err = adapter.Open(ctx, ""); err != nil {
		t.Fatal(err)
	}
	if err = adapter.Prompt(ctx, "usage-early"); err != nil {
		t.Fatal(err)
	}
	assertTokenEvents(t, sink, map[string]any{"modelId": "accepted-model", "inputTokens": int64(12), "cachedTokens": int64(0), "cacheWriteTokens": int64(0), "outputTokens": int64(3), "totalTokens": int64(15)})
}

func TestTokenUsageNegotiationAndOutboxRetry(t *testing.T) {
	polls, bodies := make(chan string, 2), make(chan []byte, 2)
	polls <- `{"commands":[]}`
	polls <- `{"commands":[],"tokenUsage":true}`
	peer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if req.Method == http.MethodGet {
			_, _ = io.WriteString(w, <-polls)
			return
		}
		raw, err := io.ReadAll(req.Body)
		if err != nil {
			t.Error(err)
		}
		bodies <- raw
		if len(bodies) == 1 {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		_, _ = io.WriteString(w, `{"ok":true}`)
	}))
	defer peer.Close()
	s := batchStore(t, peer.URL)
	r := &Runtime{store: s, client: NewClient(peer.URL, s)}
	for _, enabled := range []bool{false, true} {
		if _, err := r.client.Commands(t.Context()); err != nil {
			t.Fatal(err)
		}
		if err := r.emit("session-a", "token_usage", "", tokenCounts{input: 1, output: 2}.event("m", "id")); err != nil {
			t.Fatal(err)
		}
		if _, ok := s.First(); ok != enabled {
			t.Fatalf("outbox queued=%t, support=%t", ok, enabled)
		}
	}
	if _, err := r.client.FlushOne(t.Context()); err == nil {
		t.Fatal("failed delivery was acknowledged")
	}
	if sent, err := r.client.FlushOne(t.Context()); err != nil || !sent {
		t.Fatalf("retry sent=%t err=%v", sent, err)
	}
	first, second := <-bodies, <-bodies
	var batch struct {
		Events []Event `json:"events"`
	}
	if !bytes.Equal(first, second) || json.Unmarshal(first, &batch) != nil || len(batch.Events) != 1 || batch.Events[0].EventID == "" || batch.Events[0].CreatedAt == "" || batch.Events[0].Type != "token_usage" {
		t.Fatalf("expected one stable token receipt, got %s then %s", first, second)
	}
}

func TestUsageTurnFailureExcludesCancellation(t *testing.T) {
	for _, result := range []error{nil, context.Canceled, errors.New("failed prompt")} {
		r, cmd := reclaimRuntime(t, 1)
		a := &steeringAdapter{}
		addReclaimSession(t, r, cmd.SessionID, time.Now()).adapter = a
		future, err := r.beginPrompt(Command{ID: "turn", Type: "message", SessionID: cmd.SessionID, Payload: map[string]any{"text": "hold"}})
		if err != nil {
			t.Fatal(err)
		}
		a.active <- result
		if err := <-future; !errors.Is(err, result) {
			t.Fatalf("turn result=%v, want %v", err, result)
		}
		status := sessionStatusEvents(t, r, cmd.SessionID)
		wantFailure := result != nil && result != context.Canceled
		if len(status) != 2 || status[1].Data["status"] != "idle" || boolValue(status[1].Data, "turnFailed") != wantFailure {
			t.Fatalf("unexpected statuses for %v: %+v", result, status)
		}
	}
}
