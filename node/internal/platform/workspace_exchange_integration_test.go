package platform

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"testing"
)

// Only the native model is simulated. Both Node sandboxes and storage relays,
// the Controller, runtime credentials, command queue and PostgreSQL are real.
func TestCrossMachineWorkspaceExchange(t *testing.T) {
	peer := startClusterPeer(t)
	node := func(name string) (*Runtime, string, string) {
		t.Helper()
		cfg := storageTestConfig(peer.url)
		cfg.Name = name
		cfg.Harnesses = []HarnessConfig{corePeer(t, "acp-peer")}
		n, err := NewRuntime(cfg, filepath.Join(t.TempDir(), "node-state.json"))
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = n.store.Close() })
		enrollment := peer.call("POST", "/api/v1/enrollment-tokens", map[string]any{"name": name})["enrollmentToken"].(string)
		report := n.machinePayload()
		report["harnesses"] = []Harness{{ID: "peer", Name: "ACP peer", Protocol: "acp", Available: true}}
		if err = n.client.Enroll(t.Context(), report, enrollment); err != nil {
			t.Fatal(err)
		}
		ctx, cancel := context.WithCancel(t.Context())
		n.ctx = ctx
		done := make(chan struct{})
		go func() { defer close(done); n.storageRelayLoop(ctx) }()
		t.Cleanup(func() { cancel(); <-done; n.shutdown(); n.wg.Wait() })
		id, _ := n.store.Credentials()
		return n, id, n.cfg.Roots[0]
	}
	a, id, dir := node("local")
	b, other, _ := node("remote")
	project := peer.call("POST", "/api/v1/projects", map[string]any{"name": "files", "initialLocations": []map[string]string{{"machineId": id, "cwd": dir, "mode": "attached"}}})["id"]
	spaces := peer.call("GET", "/api/v1/workspaces?projectId="+project.(string), nil)["workspaces"].([]any)
	ws := spaces[0].(map[string]any)
	peer.call("POST", "/api/v1/sessions", map[string]any{"machineId": id, "harnessId": "peer", "projectId": project, "workspaceId": ws["id"], "cwd": dir, "title": "Source"})
	cmd := waitClusterCommands(t, a.client, "open")[0]
	if err := a.open(cmd); err != nil {
		t.Fatal(err)
	}
	clusterAck(t, a.client, cmd, map[string]bool{"ok": true})
	t.Setenv("FORKSELF_RUNTIME_ENDPOINT", peer.url)
	t.Setenv("FORKSELF_RUNTIME_RELAY_KEY", "")
	local := stringValue(cmd.Payload, "sessionToken")
	cli := func(token string, wantError bool, args ...string) map[string]any {
		t.Helper()
		t.Setenv("FORKSELF_SESSION_TOKEN", token)
		var out bytes.Buffer
		err := RunAIB(t.Context(), append(args, "--format", "json"), nil, &out)
		if (err != nil) != wantError {
			t.Fatalf("%s %s: unexpected command outcome: %v, %.300s", args[0], args[1], err, out.String())
		}
		var data map[string]any
		if !wantError || out.Len() > 0 {
			if err = json.Unmarshal(out.Bytes(), &data); err != nil {
				t.Fatal(err)
			}
		}
		return data
	}
	put := func(root, name string, data []byte) {
		t.Helper()
		p := filepath.Join(root, name)
		if err := os.MkdirAll(filepath.Dir(p), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, data, 0600); err != nil {
			t.Fatal(err)
		}
	}
	payload := bytes.Repeat([]byte{0, 1, 42, 160, 255}, 180000)
	put(dir, "art/音频.bin", payload)
	put(dir, "art/empty", nil)
	put(dir, "art/.env", []byte("local-only"))
	// Read-only commands and a push must not implicitly create the peer workspace.
	cli(local, true, "files", "diff", "art", "--machine", other)
	cli(local, true, "files", "push", "art", "--machine", other)
	if count := len(peer.call("GET", "/api/v1/workspaces?projectId="+project.(string), nil)["workspaces"].([]any)); count != len(spaces) {
		t.Fatal("files created a workspace before a session was dispatched")
	}
	started := cli(local, false, "session", "start", "--machine", other, "--harness", "peer", "--prompt", "Review")
	child := started["session"].(map[string]any)["id"].(string)
	open := waitClusterCommands(t, b.client, "open")[0]
	dest := stringValue(open.Payload, "cwd")
	if !boolValue(open.Payload, "createDirectory") {
		t.Fatal("missing authorization for empty directory")
	}
	if err := b.open(open); err != nil {
		t.Fatal(err)
	}
	if entries, err := os.ReadDir(dest); err != nil || len(entries) != 0 {
		t.Fatal("an empty replica was expected", err)
	}
	clusterAck(t, b.client, open, map[string]bool{"ok": true})
	remote := stringValue(open.Payload, "sessionToken")
	diff := cli(local, false, "files", "diff", "art", "--machine", other, "--details")
	if diff["excluded"] != float64(1) || diff["summary"].(map[string]any)["localOnly"] != float64(2) {
		t.Fatal(diff)
	}
	pushed := cli(local, false, "files", "push", "art", "--machine", other)
	if pushed["summary"].(map[string]any)["transferred"] != float64(2) {
		t.Fatal(pushed)
	}
	if got, err := os.ReadFile(filepath.Join(dest, "art", "音频.bin")); err != nil || !bytes.Equal(got, payload) {
		t.Fatal("transfer mismatch", err)
	}
	if _, err := os.Stat(filepath.Join(dest, "art", ".env")); !os.IsNotExist(err) {
		t.Fatal("private metadata copied")
	}
	put(dest, "art/empty", []byte("remote update"))
	pulled := cli(local, false, "files", "pull", "art", "--machine", other)
	if pulled["summary"].(map[string]any)["remoteChanged"] != float64(1) || pulled["summary"].(map[string]any)["equal"] != float64(1) {
		t.Fatal(pulled)
	}
	put(dir, "art/empty", []byte("ours"))
	put(dest, "art/empty", []byte("theirs"))
	rejected := cli(local, true, "files", "push", "art", "--machine", other)
	if rejected["summary"].(map[string]any)["conflict"] != float64(1) {
		t.Fatal(rejected)
	}
	if got, _ := os.ReadFile(filepath.Join(dest, "art/empty")); string(got) != "theirs" {
		t.Fatal("conflict overwrote destination")
	}
	cli(local, false, "files", "push", "art/empty", "--machine", other, "--expect-sha256", fmt.Sprintf("%x", sha256.Sum256([]byte("theirs"))))
	put(dir, "note.txt", []byte("read me"))
	sent := cli(local, false, "files", "send", "note.txt", "--to", child)["id"].(string)
	if _, err := os.Stat(filepath.Join(dest, "note.txt")); !os.IsNotExist(err) {
		t.Fatal("send eagerly wrote file")
	}
	if len(cli(remote, false, "files", "inbox")["items"].([]any)) != 1 {
		t.Fatal("missing delivery")
	}
	cli(local, true, "files", "list", "--against", sent)
	cli(remote, false, "files", "pull", "note.txt", "--against", sent)
	if got, _ := os.ReadFile(filepath.Join(dest, "note.txt")); string(got) != "read me" {
		t.Fatal("delivery content mismatch")
	}
	asset := cli(local, false, "files", "publish", "note.txt", "--name", "review")["id"].(string)
	if cli(remote, false, "files", "diff", ".", "--against", asset)["summary"].(map[string]any)["equal"] != float64(1) {
		t.Fatal("published manifest mismatch")
	}
	put(dest, "note.txt", []byte("local edit"))
	cli(remote, true, "files", "pull", "note.txt", "--against", asset)
	cli(remote, false, "files", "pull", "note.txt", "--against", asset, "--expect-sha256", fmt.Sprintf("%x", sha256.Sum256([]byte("local edit"))))
	if got, err := os.ReadFile(filepath.Join(dest, "note.txt")); err != nil || string(got) != "read me" {
		t.Fatal("published asset restore", err)
	}

	for i := 0; i < 1200; i++ {
		put(dir, fmt.Sprintf("batch/%04d.txt", i), []byte("one"))
	}
	put(dest, "batch/0001.txt", []byte("two"))
	paged := cli(local, false, "files", "diff", "batch", "--machine", "remote", "--details", "--limit", "10", "--offset", "1198")
	summary := paged["summary"].(map[string]any)
	if summary["localOnly"] != float64(1199) || summary["unknown"] != float64(1) || len(paged["entries"].([]any)) != 2 {
		t.Fatal(summary)
	}
	if _, err := os.Stat(filepath.Join(dest, "batch/1000.txt")); !os.IsNotExist(err) {
		t.Fatal("read-only diff copied content")
	}
	cli(local, true, "files", "push", "batch/0001.txt", "--machine", other)
	if got, _ := os.ReadFile(filepath.Join(dest, "batch/0001.txt")); string(got) != "two" {
		t.Fatal("unrelated existing content overwritten")
	}
	for day := 0; day < 7; day++ {
		peer.call("POST", "/test/clock", map[string]any{"seconds": 86400})
	}
	cli(remote, true, "files", "list", "--against", sent)
	remaining := cli(remote, false, "files", "inbox")["items"].([]any)
	if len(remaining) != 1 || remaining[0].(map[string]any)["id"] != asset {
		t.Fatal("only the published delivery should remain after seven days")
	}
}
