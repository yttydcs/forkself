package platform

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"os"
	"strings"
	"testing"
)

func TestACPCancelResponsePeer(t *testing.T) {
	if os.Args[len(os.Args)-1] != "acp-cancel-response" {
		return
	}
	in := bufio.NewScanner(os.Stdin)
	out := json.NewEncoder(os.Stdout)
	var pending any
	replyError := func(id, code any) {
		_ = out.Encode(map[string]any{"jsonrpc": "2.0", "id": id, "error": map[string]any{"code": code, "message": "Request cancelled"}})
	}
	for in.Scan() {
		var msg map[string]any
		if json.Unmarshal(in.Bytes(), &msg) != nil {
			os.Exit(2)
		}
		id := msg["id"]
		switch stringValue(msg, "method") {
		case "initialize":
			_ = out.Encode(map[string]any{"jsonrpc": "2.0", "id": id, "result": map[string]any{"protocolVersion": 1}})
		case "session/new":
			_ = out.Encode(map[string]any{"jsonrpc": "2.0", "id": id, "result": map[string]any{"sessionId": "native"}})
		case "session/prompt":
			block := arrayValue(objectValue(msg, "params"), "prompt")[0].(map[string]any)
			switch stringValue(block, "text") {
			case "wait":
				pending = id
			case "native":
				replyError(id, -32800)
			case "string":
				replyError(id, "-32800")
			case "fractional":
				replyError(id, -32800.5)
			default:
				replyError(id, -32000)
			}
		case "session/cancel":
			replyError(pending, -32800)
		case "session/list":
			replyError(id, -32800)
		default:
			os.Exit(3)
		}
	}
	os.Exit(0)
}

func TestACPPromptCancellationCodeAndAttribution(t *testing.T) {
	r, open := reclaimRuntime(t, 1)
	r.ctx = nativeContext(t)
	r.cfg.Harnesses[0].Args = []string{"-test.run=^TestACPCancelResponsePeer$", "--", "acp-cancel-response"}
	if err := r.execute(open); err != nil {
		t.Fatal(err)
	}
	for _, text := range []string{"wait", "native", "string", "fractional", "other"} {
		future, err := r.beginPrompt(Command{ID: text, SessionID: open.SessionID, Type: "message", Payload: map[string]any{"text": text}})
		if err != nil {
			t.Fatal(err)
		}
		interruptID := ""
		if text == "wait" {
			interruptID = "stop"
			if err := r.execute(Command{ID: interruptID, SessionID: open.SessionID, Type: "interrupt"}); err != nil {
				t.Fatal(err)
			}
		}
		err = <-future
		canceled := text == "wait" || text == "native"
		if errors.Is(err, context.Canceled) != canceled || !canceled && (err == nil || !strings.Contains(err.Error(), "Request cancelled")) {
			t.Fatalf("%s: unexpected result %v", text, err)
		}
		statuses := sessionStatusEvents(t, r, open.SessionID)
		last := statuses[len(statuses)-1].Data
		if last["status"] != "idle" || boolValue(last, "turnInterrupted") != canceled || boolValue(last, "turnFailed") == canceled || stringValue(last, "interruptCommandId") != interruptID {
			t.Fatalf("%s: incorrect terminal status %v", text, last)
		}
	}
	wire := r.sessions[open.SessionID].adapter.(*ACP).wire
	if _, err := wire.Call(r.ctx, "session/list", map[string]any{}); err == nil || errors.Is(err, context.Canceled) || !strings.Contains(err.Error(), "-32800") {
		t.Fatalf("unexpected conversion of another method's error: %v", err)
	}
}
