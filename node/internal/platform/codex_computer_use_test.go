package platform

import (
	"context"
	"encoding/json"
	"reflect"
	"strings"
	"testing"
)

func computerUseFrame() map[string]any {
	return map[string]any{"id": float64(19), "method": "mcpServer/elicitation/request", "params": map[string]any{
		"mode": "form", "serverName": "cua_repl", "threadId": "thread", "turnId": "turn",
		"message": "private message", "requestedSchema": map[string]any{"type": "object", "properties": map[string]any{}},
		"_meta": map[string]any{
			"codex_approval_kind": "mcp_tool_call", "connector_id": "computer-use",
			"tool_params":         map[string]any{"app": "Calculator.App"},
			"tool_params_display": []any{map[string]any{"name": "app", "display_name": "App", "value": "计算器"}},
			"persist":             []any{"session", "always"}, "x-codex-turn-metadata": "private metadata",
		},
	}}
}

func computerUseAdapter() (*Codex, *nativeSink, *approvalOutput) {
	out, sink := &approvalOutput{}, newNativeSink()
	c := &Codex{nativeID: "thread", turnID: "turn", turnDone: make(chan error, 1), wire: &Wire{in: out},
		permissions: map[string]codexPermission{}, emit: sink.emit}
	return c, sink, out
}

func TestCodexComputerUseManualDecisions(t *testing.T) {
	for choice, result := range map[string]map[string]any{
		"mcp-allow-once": {"action": "accept", "content": map[string]any{}},
		"mcp-decline":    {"action": "decline", "content": nil},
	} {
		t.Run(choice, func(t *testing.T) {
			c, sink, out := computerUseAdapter()
			ctx := context.Background()
			c.onMessage(computerUseFrame())
			c.onMessage(computerUseFrame())
			n, remaining, err := c.SetAutoApprove(ctx, false)
			if err != nil || n != 0 || remaining != 1 || out.Len() != 0 || len(sink.events) != 2 {
				t.Fatalf("unexpected approval or duplicate: %d/%d %v %s", n, remaining, err, out)
			}
			card := sink.wait(t, "permission_request").data
			key := stringValue(card, "requestId")
			raw, err := json.Marshal(card)
			if err != nil || !strings.Contains(stringValue(card, "title"), "计算器") ||
				stringValue(objectValue(card, "details"), "app") != "Calculator.App" || len(arrayValue(card, "options")) != 2 ||
				strings.Contains(string(raw), "private") || strings.Contains(string(raw), "persist") {
				t.Fatalf("invalid card: %s", raw)
			}
			if err := c.Permission(ctx, key, "acceptForSession"); err == nil || out.Len() != 0 {
				t.Fatal("accepted persistent permission")
			}
			if err := c.Permission(ctx, key, choice); err != nil {
				t.Fatal(err)
			}
			c.onMessage(computerUseFrame())
			if c.HasPendingPermissions() || c.Permission(ctx, key, choice) == nil {
				t.Fatal("replayed permission")
			}
			var reply map[string]any
			if err := json.Unmarshal(out.Bytes(), &reply); err != nil || reply["id"] != float64(19) || !reflect.DeepEqual(reply["result"], result) {
				t.Fatalf("unexpected native response %s", out)
			}
			if stringValue(sink.wait(t, "permission_resolved").data, "requestId") != key {
				t.Fatal("wrong permission resolved")
			}
		})
	}
}

func TestCodexComputerUseAutoApproveFollowsSession(t *testing.T) {
	ctx := context.Background()
	c, sink, out := computerUseAdapter()
	wire := c.wire
	c.wire = nil
	if err := c.Configure(SessionOptions{AutoApprove: true}); err != nil {
		t.Fatal(err)
	}
	c.wire = wire
	for i := range 18 {
		frame := computerUseFrame()
		frame["id"] = float64(i)
		if i%2 == 1 {
			meta := objectValue(objectValue(frame, "params"), "_meta")
			objectValue(meta, "tool_params")["app"] = "Editor.App"
			arrayValue(meta, "tool_params_display")[0].(map[string]any)["value"] = "Editor"
		}
		c.onMessage(frame)
		c.onMessage(frame)
		var reply map[string]any
		want := map[string]any{"action": "accept", "content": map[string]any{}}
		if err := json.Unmarshal(out.Bytes(), &reply); err != nil || reply["id"] != frame["id"] ||
			!reflect.DeepEqual(reply["result"], want) || len(sink.events) != 0 || c.HasPendingPermissions() {
			t.Fatalf("operation %d should be approved exactly once without a card or persistent grant: %s", i, out)
		}
		out.Reset()
	}
	if _, _, err := c.SetAutoApprove(ctx, false); err != nil {
		t.Fatal(err)
	}
	c.onMessage(computerUseFrame())
	if !c.HasPendingPermissions() || out.Len() != 0 {
		t.Fatal("disabled switch did not restore manual approval")
	}
	key := stringValue(sink.wait(t, "permission_request").data, "requestId")
	n, pending, err := c.SetAutoApprove(ctx, true)
	if err != nil || n != 1 || pending != 0 || c.HasPendingPermissions() {
		t.Fatalf("approved %d, pending %d: %v", n, pending, err)
	}
	if stringValue(sink.wait(t, "permission_resolved").data, "requestId") != key || c.Permission(ctx, key, "mcp-decline") == nil {
		t.Fatal("pending card not resolved")
	}
	var reply map[string]any
	if err := json.Unmarshal(out.Bytes(), &reply); err != nil || !reflect.DeepEqual(reply["result"], map[string]any{"action": "accept", "content": map[string]any{}}) {
		t.Fatalf("unexpected pending response %s", out)
	}
}

func TestCodexComputerUseToggleDuringPublication(t *testing.T) {
	c, sink, out := computerUseAdapter()
	c.emit = func(kind, text string, data map[string]any) error {
		if kind == "permission_request" {
			n, remaining, err := c.SetAutoApprove(context.Background(), true)
			if err != nil || n != 0 || remaining != 1 || out.Len() != 0 {
				t.Fatalf("early approval: %d %d %v", n, remaining, err)
			}
		}
		return sink.emit(kind, text, data)
	}
	c.onMessage(computerUseFrame())
	if len(sink.events) != 4 || sink.events[2].kind != "permission_resolved" || sink.events[3].data["status"] != "running" || c.HasPendingPermissions() || !strings.Contains(out.String(), `"action":"accept"`) {
		t.Fatalf("unexpected publication order: %v %s", sink.events, out)
	}
}

func TestCodexComputerUseRejectsUnrelatedElicitations(t *testing.T) {
	for name, mutate := range map[string]func(map[string]any, map[string]any){
		"URL":       func(p, m map[string]any) { p["mode"] = "url" },
		"server":    func(p, m map[string]any) { p["serverName"] = "other" },
		"thread":    func(p, m map[string]any) { p["threadId"] = "other" },
		"turn":      func(p, m map[string]any) { p["turnId"] = "old" },
		"connector": func(p, m map[string]any) { m["connector_id"] = "other" },
		"kind":      func(p, m map[string]any) { m["codex_approval_kind"] = "other" },
		"missing":   func(p, m map[string]any) { delete(p, "requestedSchema") },
		"fields": func(p, m map[string]any) {
			objectValue(p, "requestedSchema")["properties"] = map[string]any{"password": true}
		},
		"extra":   func(p, m map[string]any) { objectValue(m, "tool_params")["another"] = "other" },
		"empty":   func(p, m map[string]any) { m["tool_params_display"] = nil },
		"invalid": func(p, m map[string]any) { objectValue(m, "tool_params")["app"] = "App\nOther" },
	} {
		t.Run(name, func(t *testing.T) {
			c, _, out := computerUseAdapter()
			c.autoApprove = true
			frame := computerUseFrame()
			p := objectValue(frame, "params")
			mutate(p, objectValue(p, "_meta"))
			c.onMessage(frame)
			if c.HasPendingPermissions() || strings.Contains(out.String(), "accept") {
				t.Fatalf("unsafe request: %s", out)
			}
		})
	}
}

func TestCodexComputerUseExpiredCard(t *testing.T) {
	for _, event := range []map[string]any{
		{"method": "serverRequest/resolved", "params": map[string]any{"threadId": "thread", "requestId": float64(19)}},
		{"method": "turn/completed", "params": map[string]any{"turn": map[string]any{"id": "turn", "status": "completed"}}},
	} {
		c, sink, out := computerUseAdapter()
		c.onMessage(computerUseFrame())
		key := stringValue(sink.wait(t, "permission_request").data, "requestId")
		c.onMessage(event)
		if c.Permission(context.Background(), key, "mcp-allow-once") == nil || out.Len() != 0 {
			t.Fatalf("answered after %s", event["method"])
		}
		if n, left, err := c.SetAutoApprove(context.Background(), true); err != nil || n != 0 || left != 0 || out.Len() != 0 {
			t.Fatalf("auto-approved an expired request after %s", event["method"])
		}
	}
}
