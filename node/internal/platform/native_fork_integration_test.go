package platform

import (
	"context"
	"path/filepath"
	"testing"
	"time"
)

// Exercise the negotiated wire contract with the real session store, command
// exchange and event outbox. Only the Codex subprocess is a protocol fixture.
func TestNativeForkControllerRoundTrip(t *testing.T) {
	peer := startClusterPeer(t)
	profile := v2Profile(t, "codex-app-server", "fork-test-integration")
	profile.Args[0] = "-test.run=^TestNativeForkPeer$"
	cfg := storageTestConfig(peer.url)
	cfg.Capacity = 2
	cfg.Harnesses = []HarnessConfig{profile}
	r, err := NewRuntime(cfg, filepath.Join(t.TempDir(), "node-state.json"))
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
	r.ctx = ctx
	t.Cleanup(func() { cancel(); r.shutdown(); r.wg.Wait(); _ = r.store.Close() })
	r.refreshProfile(profile)
	enroll := peer.call("POST", "/api/v1/enrollment-tokens", map[string]any{"name": cfg.Name})
	if err := r.client.Enroll(ctx, r.machinePayload(), enroll["enrollmentToken"].(string)); err != nil {
		t.Fatal(err)
	}
	if _, err := r.client.Commands(ctx); err != nil || !r.nativeForkEnabled() {
		t.Fatal("native fork not negotiated", err)
	}
	if err := r.client.Heartbeat(ctx, r.heartbeatPayload()); err != nil {
		t.Fatal(err)
	}
	machine, _ := r.store.Credentials()
	const sessions = "/api/v1/sessions"
	open := func(body map[string]any) string {
		t.Helper()
		body["machineId"], body["harnessId"], body["cwd"] = machine, profile.ID, r.cfg.Roots[0]
		id := peer.call("POST", sessions, body)["id"].(string)
		cmd := waitClusterCommands(t, r.client, "open")[0]
		if cmd.SessionID != id {
			t.Fatal("wrong session")
		}
		if err := r.open(cmd); err != nil {
			t.Fatal(err)
		}
		if err := r.drainOutbox(ctx); err != nil {
			t.Fatal(err)
		}
		clusterAck(t, r.client, cmd, map[string]bool{"ok": true})
		return id
	}
	source := open(map[string]any{"title": "Original"})
	for _, turn := range []string{"a", "b"} {
		if err := r.emit(source, "assistant_message", turn, codexForkPoint(turn, map[string]any{"phase": "final_answer"})); err != nil {
			t.Fatal(err)
		}
	}
	if err := r.drainOutbox(ctx); err != nil {
		t.Fatal(err)
	}
	events := peer.call("GET", sessions+"/"+source+"/events", nil)["events"].([]any)
	var cutoff any
	for _, raw := range events {
		e := raw.(map[string]any)
		if e["text"] == "a" && objectValue(e, "data")["forkAnchor"] == "a" {
			cutoff = e["sequence"]
		}
	}
	if cutoff == nil {
		t.Fatal("native fork anchor missing from platform history")
	}
	id := open(map[string]any{"title": "Branch", "handoffFromSessionId": source, "handoffMode": "branch", "handoffUpToSequence": cutoff})
	child := peer.call("GET", sessions+"/"+id, nil)
	if child["nativeSessionId"] != "child" || child["handoffUpToSequence"] != cutoff || child["nativeBranch"] != true || child["status"] != "idle" {
		t.Fatal("invalid native branch", child)
	}
	for _, raw := range peer.call("GET", sessions+"/"+id+"/events", nil)["events"].([]any) {
		if raw.(map[string]any)["type"] == "assistant_message" {
			t.Fatal("parent reply was replayed as a new result")
		}
	}
}
