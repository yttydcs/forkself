package platform

import (
	"encoding/json"
	"strings"
	"testing"
	"time"
)

func TestRequiredModelOpen(t *testing.T) {
	for _, tc := range []struct{ protocol, peer, model string }{
		{"acp", "acp-fallback", "missing"},
		{"acp", "acp-mismatch", "reasoning"},
		{"codex-app-server", "codex-turn", "missing"},
		{"pi-rpc", "pi", "fixture/missing"},
	} {
		t.Run(tc.peer, func(t *testing.T) {
			profile := nativeCatalogProfile(t, tc.protocol, tc.peer)
			r := catalogRuntime(t, profile)
			var c Command
			if err := json.Unmarshal([]byte(`{"id":"open-fixture","type":"open","sessionId":"child","machineId":"node-fixture","requireModel":true,"payload":{}}`), &c); err != nil {
				t.Fatal(err)
			}
			c.Payload["harnessId"], c.Payload["cwd"], c.Payload["modelId"] = profile.ID, r.cfg.Roots[0], tc.model
			err := r.open(c)
			if err == nil || !strings.Contains(err.Error(), tc.model) || !strings.Contains(err.Error(), "不可用") {
				t.Fatalf("expected an explicit rejection for %q, got %v", tc.model, err)
			}
			if events := catalogFixtureEvents(t, r); events["notice"] != 0 || events["native_session"] != 0 {
				t.Fatal("opened a substitute model", events)
			}
		})
	}
}

func TestRequiredModelInboxPrompt(t *testing.T) {
	for _, tc := range []struct{ protocol, peer, model, method string }{
		{"acp", "retry-acp", "reasoning", "session/prompt"},
		{"codex-app-server", "retry-codex", "m123", "turn/start"},
		{"pi-rpc", "retry-pi", "fixture/reasoning", "prompt"},
	} {
		t.Run(tc.peer, func(t *testing.T) {
			profile := nativeCatalogProfile(t, tc.protocol, tc.peer)
			r := catalogRuntime(t, profile)
			open := Command{ID: "open-fixture", Type: "open", MachineID: "node-fixture", SessionID: "child", RequireModel: true,
				Payload: map[string]any{"harnessId": profile.ID, "cwd": r.cfg.Roots[0], "modelId": tc.model}}
			if err := r.open(open); err != nil {
				t.Fatal(err)
			}
			future, err := r.beginPrompt(Command{ID: "first", Type: "message", SessionID: open.SessionID, Payload: map[string]any{"text": "first inbox message"}})
			if err != nil {
				t.Fatal(err)
			}
			select {
			case err = <-future:
			case <-time.After(10 * time.Second):
				t.Fatal("unsettled prompt")
			}
			if err == nil || !strings.Contains(err.Error(), tc.model) || !strings.Contains(err.Error(), "不可用") {
				t.Fatalf("expected model rejection, got %v", err)
			}
			prompts := 0
			for _, call := range catalogCalls(t, r.cfg.Roots[0]) {
				if call["method"] == tc.method || call["type"] == tc.method {
					prompts++
				}
			}
			if events := catalogFixtureEvents(t, r); prompts != 1 || events["notice"] != 0 || events["error"] != 1 {
				t.Fatalf("prompts=%d events=%v", prompts, events)
			}
		})
	}
}

func TestRequiredModelAllowsOptionFallback(t *testing.T) {
	profile := nativeCatalogProfile(t, "acp", "acp-fallback")
	r := catalogRuntime(t, profile)
	open := Command{ID: "open-fixture", Type: "open", MachineID: "node-fixture", SessionID: "child", RequireModel: true,
		Payload: map[string]any{"harnessId": profile.ID, "cwd": r.cfg.Roots[0], "modelId": "reasoning", "configOptions": map[string]string{"thought_level": "unsupported"}}}
	var confirmed NativeConfigResult
	if err := r.openWithConfig(open, &confirmed); err != nil || confirmed.ModelID != "reasoning" || confirmed.ConfigOptions["thought_level"] != "deep" {
		t.Fatal(confirmed, err)
	}
}
