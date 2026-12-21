package platform

import (
	"context"
	"errors"
	"os"
	"strings"
	"testing"
	"time"
)

func TestACPFaultPromptEndsWithPendingPermission(t *testing.T) {
	r, open := reclaimRuntime(t, 1)
	r.ctx = nativeContext(t)
	r.cfg.Harnesses[0].Args = v2Profile(t, "acp", "v2-peer-fault-acp").Args
	if err := r.execute(open); err != nil {
		t.Fatal(err)
	}
	err := r.execute(Command{SessionID: open.SessionID, Type: "message", Payload: map[string]any{"text": "probe"}})
	if err == nil || !strings.Contains(err.Error(), "prompt failed") {
		t.Fatalf("lost terminal RPC error: %v", err)
	}
	events := sessionStatusEvents(t, r, open.SessionID)
	if n := len(events); n < 2 || events[n-2].Data["status"] != "waiting_permission" || events[n-1].Data["status"] != "idle" {
		t.Fatalf("expected waiting permission then idle, got %+v", events)
	}
	if r.sessions[open.SessionID].adapter.(*ACP).HasPendingPermissions() {
		t.Fatal("failed turn left an active permission")
	}
	requests := sessionEventsOfType(t, r, open.SessionID, "permission_request")
	if len(requests) != 1 {
		t.Fatalf("expected one permission, got %d", len(requests))
	}
	requestID := stringValue(requests[0].Data, "requestId")
	option := arrayValue(requests[0].Data, "options")[0].(map[string]any)
	if err := r.sessions[open.SessionID].adapter.Permission(r.ctx, requestID, stringValue(option, "id")); err == nil {
		t.Fatal("accepted a late answer for a failed turn")
	}
}

// Send all terminal notifications before returning turn/start. This forces the
// same order even when the wire reader and the starting goroutine race.
func v2CodexFault(text string, id any, reply func(any, any), notify func(string, any)) {
	turn := func(turnID, status string) map[string]any {
		data := map[string]any{"id": turnID, "status": status}
		if status == "failed" {
			data["error"] = map[string]any{"message": "fixture: current turn failed"}
		}
		return map[string]any{"threadId": "native-v2", "turn": data}
	}
	switch text {
	case "stale prior turn":
		notify("turn/started", turn("prior", "inProgress"))
		notify("turn/completed", turn("prior", "completed"))
		notify("turn/completed", turn(text, "failed"))
	case "conflicting duplicate":
		notify("turn/completed", turn(text, "failed"))
		notify("turn/completed", turn(text, "completed"))
	default:
		notify("turn/started", turn(text, "inProgress"))
		notify("turn/completed", turn(text, "completed"))
	}
	reply(id, map[string]any{"turn": map[string]any{"id": text}})
}

func TestCodexFaultTurnCorrelation(t *testing.T) {
	ctx := nativeContext(t)
	adapter, err := NewCodex(v2Profile(t, "codex-app-server", "v2-peer-fault-codex"), t.TempDir(), newNativeSink().emit)
	if err != nil {
		t.Fatal(err)
	}
	defer adapter.Close()
	if _, _, err := adapter.Open(ctx, ""); err != nil {
		t.Fatal(err)
	}
	if err := adapter.Prompt(ctx, "prior"); err != nil {
		t.Fatal(err)
	}
	for _, fault := range []string{"stale prior turn", "conflicting duplicate"} {
		if err := adapter.Prompt(ctx, fault); err == nil || !strings.Contains(err.Error(), "current turn failed") {
			t.Errorf("%s changed the failed turn's outcome: %v", fault, err)
		}
	}
	if err := adapter.Prompt(ctx, "next"); err != nil {
		t.Fatalf("next turn: %v", err)
	}
}

func v2PiFault(request map[string]any, send func(any)) {
	if stringValue(request, "message") == "legacy flagged end" {
		send(map[string]any{"type": "agent_end", "willRetry": false})
		send(map[string]any{"type": "response", "id": request["id"], "command": "prompt", "success": true, "data": map[string]any{}})
		return
	}
	send(map[string]any{"type": "response", "id": request["id"], "command": "prompt", "success": true, "data": map[string]any{"disposition": "started"}})
	failed := map[string]any{"role": "assistant", "stopReason": "error", "errorMessage": "fixture: provider failed"}
	ok := map[string]any{"role": "assistant", "stopReason": "stop", "content": "recovered"}
	switch stringValue(request, "message") {
	case "exit after submission":
		os.Exit(19)
	case "invalid frame":
		send(nil)
		send(map[string]any{"type": "agent_end"})
	case "repeated error":
		send(map[string]any{"type": "message_end", "message": failed})
		send(map[string]any{"type": "turn_end", "message": failed})
		send(map[string]any{"type": "agent_end", "willRetry": false, "messages": []any{failed}})
		send(map[string]any{"type": "agent_settled"})
	case "pending settlement":
		send(map[string]any{"type": "agent_end", "willRetry": false, "messages": []any{ok}})
		send(map[string]any{"type": "extension_ui_request", "method": "notify", "message": "awaiting abort"})
	case "recovered":
		send(map[string]any{"type": "message_end", "message": failed})
		send(map[string]any{"type": "agent_end", "willRetry": true, "messages": []any{failed}})
		send(map[string]any{"type": "auto_retry_end", "success": true})
		send(map[string]any{"type": "message_end", "message": ok})
		send(map[string]any{"type": "agent_end", "willRetry": false, "messages": []any{failed, ok}})
		send(map[string]any{"type": "agent_settled"})
	default:
		// Older peers have only agent_end, with no retry flag or settlement.
		send(map[string]any{"type": "agent_end"})
	}
}

func TestPiFaultLateSettlement(t *testing.T) {
	ctx := nativeContext(t)
	sink := newNativeSink()
	adapter, err := NewPi(v2Profile(t, "pi-rpc", "v2-peer-fault-pi"), t.TempDir(), sink.emit)
	if err != nil {
		t.Fatal(err)
	}
	defer adapter.Close()
	if _, _, err := adapter.Open(ctx, ""); err != nil {
		t.Fatal(err)
	}
	done, err := adapter.StartPrompt(ctx, "pending settlement")
	if err != nil {
		t.Fatal(err)
	}
	sink.wait(t, "notice")
	select {
	case result := <-done:
		t.Fatalf("agent_end released the turn before agent_settled: %v", result)
	case <-time.After(50 * time.Millisecond):
	}
	if err := adapter.Prompt(ctx, "premature"); err == nil {
		t.Fatal("accepted another prompt before settlement")
	}
	if err := adapter.Interrupt(ctx); err != nil {
		t.Fatal(err)
	}
	if err := <-done; !errors.Is(err, context.Canceled) {
		t.Fatalf("abort did not settle the first turn: %v", err)
	}
	if err := adapter.Prompt(ctx, "repeated error"); err == nil || !strings.Contains(err.Error(), "provider failed") {
		t.Fatalf("previous settlement hid the next turn's failure: %v", err)
	}
	if err := adapter.Prompt(ctx, "legacy flagged end"); err != nil {
		t.Fatalf("legacy peers without prompt disposition must still complete: %v", err)
	}
}

func TestPiFaultTerminalFrames(t *testing.T) {
	for _, fault := range []string{"repeated error", "recovered", "exit after submission", "invalid frame"} {
		t.Run(fault, func(t *testing.T) {
			ctx := nativeContext(t)
			sink := newNativeSink()
			adapter, err := NewPi(v2Profile(t, "pi-rpc", "v2-peer-fault-pi"), t.TempDir(), sink.emit)
			if err != nil {
				t.Fatal(err)
			}
			defer adapter.Close()
			if _, _, err := adapter.Open(ctx, ""); err != nil {
				t.Fatal(err)
			}
			err = adapter.Prompt(ctx, fault)
			switch fault {
			case "repeated error":
				if err == nil || !strings.Contains(err.Error(), "provider failed") {
					t.Fatalf("lost provider failure: %v", err)
				}
				sink.mu.Lock()
				count := len(sink.events)
				sink.mu.Unlock()
				if count != 1 || sink.wait(t, "error").text != "fixture: provider failed" {
					t.Fatalf("one failed message produced %d events", count)
				}
			case "recovered":
				if err != nil || sink.wait(t, "assistant_message").text != "recovered" {
					t.Fatalf("successful retry reported failed: %v", err)
				}
			default:
				if err == nil || ctx.Err() != nil {
					t.Fatalf("expected prompt failure before deadline: %v", err)
				}
				if event := sink.wait(t, "status"); stringValue(event.data, "status") != "interrupted" {
					t.Fatal(event)
				}
				return
			}
			if err := adapter.Prompt(ctx, "next"); err != nil {
				t.Fatalf("next turn: %v", err)
			}
		})
	}
}
