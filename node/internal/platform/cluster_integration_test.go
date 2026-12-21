package platform

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"
)

const clusterPeerProof = "test-owner-credential-at-least-32-characters"

type clusterPeer struct {
	t                 *testing.T
	url, cookie, csrf string
	seq               atomic.Int64
}

func startClusterPeer(t *testing.T) *clusterPeer {
	t.Helper()
	if strings.TrimSpace(os.Getenv("AIB_TEST_POSTGRES_DSN")) == "" {
		if os.Getenv("AIB_TEST_REQUIRE_SERVICES") == "1" {
			t.Fatal("AIB_TEST_POSTGRES_DSN is required for the Controller peer")
		}
		t.Skip("set AIB_TEST_POSTGRES_DSN to run the Controller peer")
	}
	root := t.TempDir()
	// The peer may need its own Go toolchain after the home directory is isolated.
	for _, key := range []string{"GOCACHE", "GOMODCACHE"} {
		cache, err := exec.Command("go", "env", key).Output()
		if err != nil {
			t.Fatal(err)
		}
		t.Setenv(key, strings.TrimSpace(string(cache)))
	}
	for _, key := range []string{"HOME", "USERPROFILE", "LOCALAPPDATA", "APPDATA", "XDG_CONFIG_HOME", "CODEX_HOME", "GEMINI_CLI_HOME", "CLAUDE_CONFIG_DIR", "PI_CODING_AGENT_DIR"} {
		dir := filepath.Join(root, key)
		if err := os.MkdirAll(dir, 0700); err != nil {
			t.Fatal(err)
		}
		t.Setenv(key, dir)
	}
	_, source, _, _ := runtime.Caller(0)
	controller := filepath.Clean(filepath.Join(filepath.Dir(source), "../../../controller"))
	if _, err := os.Stat(filepath.Join(controller, "go.mod")); err != nil {
		t.Fatalf("locate Controller module for cluster integration: %v", err)
	}
	binary := filepath.Join(root, "controller.test")
	if runtime.GOOS == "windows" {
		binary += ".exe"
	}
	build := exec.Command("go", "test", "-c", "-o", binary, "./internal/integration/controllerpeer")
	build.Dir = controller
	if out, err := build.CombinedOutput(); err != nil {
		t.Fatalf("build Controller test peer: %v %s", err, out)
	}
	ready := filepath.Join(root, "ready.json")
	log, err := os.Create(filepath.Join(root, "peer.log"))
	if err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command(binary, "-test.run=^TestClusterControllerPeer$", "-test.timeout=180s")
	cmd.Env = append(os.Environ(), "AIB_CLUSTER_TEST_PEER="+ready)
	cmd.Stdout = log
	cmd.Stderr = log
	if err := cmd.Start(); err != nil {
		log.Close()
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() { done <- cmd.Wait() }()
	t.Cleanup(func() {
		defer log.Close()
		if err := os.WriteFile(ready+".stop", nil, 0600); err != nil {
			t.Error(err)
		}
		select {
		case err := <-done:
			if err != nil {
				raw, _ := os.ReadFile(log.Name())
				t.Errorf("Controller peer: %v\n%s", err, raw)
			}
		case <-time.After(20 * time.Second):
			_ = cmd.Process.Kill()
			<-done
			t.Error("Controller peer did not shut down cleanly")
		}
	})
	peer := &clusterPeer{t: t}
	deadline := time.Now().Add(20 * time.Second)
	for time.Now().Before(deadline) {
		raw, err := os.ReadFile(ready)
		if err == nil {
			var value map[string]string
			if json.Unmarshal(raw, &value) == nil {
				peer.url, peer.cookie, peer.csrf = value["url"], value["cookie"], value["csrf"]
				return peer
			}
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("Controller test peer did not start (isolated peer.log contains diagnostics)")
	return nil
}
func (p *clusterPeer) call(method, path string, body any) map[string]any {
	p.t.Helper()
	raw, _ := json.Marshal(body)
	req, err := http.NewRequest(method, p.url+path, bytes.NewReader(raw))
	if err != nil {
		p.t.Fatal(err)
	}
	req.Header.Set("Cookie", p.cookie)
	req.Header.Set("X-CSRF-Token", p.csrf)
	req.Header.Set("Origin", "http://localhost:5173")
	req.Header.Set("X-AIBuilder-Request", "1")
	req.Header.Set("Idempotency-Key", fmt.Sprintf("9c833989-b977-44fd-8861-%012x", p.seq.Add(1)))
	req.Header.Set("Content-Type", "application/json")
	if path == "/test/clock" {
		req.Header.Set("Authorization", "Bearer "+clusterPeerProof)
	}
	client := &http.Client{Timeout: 20 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		p.t.Fatal(err)
	}
	defer resp.Body.Close()
	var value map[string]any
	raw, err = io.ReadAll(resp.Body)
	if err != nil || json.Unmarshal(raw, &value) != nil || resp.StatusCode >= 300 {
		p.t.Fatalf("%s %s: HTTP %d %s", method, path, resp.StatusCode, raw)
	}
	return value
}
func (p *clusterPeer) profile(route, key string, body any) string {
	p.t.Helper()
	return p.call("POST", "/api/v1/"+route, body)[key].(map[string]any)["id"].(string)
}
func clusterWorkerClient(t *testing.T, p *clusterPeer, enrollment, name string) *Client {
	t.Helper()
	store, err := OpenStore(filepath.Join(t.TempDir(), "node-state.json"), p.url)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	client := NewClient(p.url, store)
	report := map[string]any{"name": name, "os": "linux", "arch": "amd64", "version": "fixture", "instanceId": name + "-instance", "capacity": 1, "roots": []string{"/workspace"}, "controllerUrl": p.url, "aibRuntime": true, "accountSync": true, "sessionConfig": true, "workspaceProbe": true, "workspaceRuntime": true, "workspaceExchange": true, "harnesses": []Harness{{ID: "codex", Name: "Codex", Protocol: "codex-app-server", Available: true, Capabilities: Capabilities{Prompt: true, Resume: true, Permissions: true, Inspect: true}}}}
	if err := client.Enroll(context.Background(), report, enrollment); err != nil {
		t.Fatal(err)
	}
	return client
}
func clusterWait(t *testing.T, description string, condition func() bool) {
	t.Helper()
	deadline := time.Now().Add(12 * time.Second)
	for time.Now().Before(deadline) {
		if condition() {
			return
		}
		time.Sleep(15 * time.Millisecond)
	}
	t.Fatal("timed out: " + description)
}
func clusterCommands(t *testing.T, c *Client, kind string) []Command {
	t.Helper()
	commands, err := c.Commands(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	out := []Command{}
	for _, cmd := range commands {
		if cmd.Type == kind {
			out = append(out, cmd)
		}
	}
	return out
}
func waitClusterCommands(t *testing.T, c *Client, kind string) []Command {
	t.Helper()
	var commands []Command
	clusterWait(t, "Node command "+kind, func() bool {
		commands = clusterCommands(t, c, kind)
		return len(commands) > 0
	})
	return commands
}

func clusterAck(t *testing.T, c *Client, cmd Command, body any) {
	t.Helper()
	id, token := c.store.Credentials()
	if err := c.request(context.Background(), "POST", "/machines/"+id+"/commands/"+cmd.ID+"/result", token, body, nil); err != nil {
		t.Fatal(err)
	}
}
func clusterEvent(t *testing.T, c *Client, session, kind string, data map[string]any) {
	t.Helper()
	id, token := c.store.Credentials()
	eventID := "event_" + randomID()
	if err := c.request(context.Background(), "POST", "/machines/"+id+"/sessions/"+session+"/events", token, map[string]any{"events": []Event{{EventID: eventID, Type: kind, Data: data}}}, nil); err != nil {
		t.Fatal(err)
	}
}
func clusterPush(t *testing.T, c *Client) string {
	t.Helper()
	var commands []Command
	clusterWait(t, "account synchronization before open", func() bool {
		if len(clusterCommands(t, c, "open")) != 0 {
			t.Fatal("open raced account push")
		}
		commands = clusterCommands(t, c, "account_sync")
		return len(commands) > 0
	})
	if len(commands) != 1 {
		t.Fatalf("expected one credential push, got %d", len(commands))
	}
	cmd := commands[0]
	payload, account, version, err := c.FetchAccountSyncPayload(context.Background(), cmd.ID)
	if err != nil {
		t.Fatal(err)
	}
	hash, err := payload.PayloadHash()
	if err != nil {
		t.Fatal(err)
	}
	state := &MachineAccountState{Vendor: "codex", Status: "authenticated", AuthKind: payload.AuthKind, StorageMode: "file", LocalPayloadHash: hash, QuotaStatus: "unavailable", Quotas: []NativeAccountQuota{}, Capabilities: AccountSyncCapabilities{Vendor: "codex", Strategy: "codex_auth_json_v1", CanInspect: true, CanPull: true, CanPush: true}, CheckedAt: time.Now().UTC().Format(time.RFC3339Nano)}
	clusterAck(t, c, cmd, map[string]any{"ok": true, "accountSyncResult": AccountSyncResult{Action: "push", Vendor: "codex", Supported: true, Applied: true, AccountID: account, AccountVersion: version, BackupID: "backup-fixture", State: state}})
	return account
}
func TestLogicalClusterRealRelayAutoscaleArchiveRecovery(t *testing.T) {
	for _, storage := range []string{"platform", "pvc"} {
		t.Run(storage, func(t *testing.T) { testClusterArchiveRecovery(t, storage) })
	}
}

func testClusterArchiveRecovery(t *testing.T, storage string) {
	pvc := storage == "pvc"
	p := startClusterPeer(t)
	api := newClusterKubeAPI()
	grant, _ := fakeKubeGrant(t, api.serve)
	credential := p.profile("credentials", "credential", map[string]any{"name": "Inline test kubeconfig", "type": "kubeconfig", "secret": grant.Credential.Secret})
	device := p.profile("device-resources", "device", map[string]any{"name": "HTTPS Kubernetes fixture", "type": "kubernetes", "endpoint": grant.Endpoint, "context": "fixture", "credentialId": credential})
	enrollment := p.call("POST", "/api/v1/enrollment-tokens", map[string]any{"name": "relay-executor"})["enrollmentToken"].(string)
	executor := clusterWorkerClient(t, p, enrollment, "relay-executor")
	machine, token := executor.store.Credentials()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	conn, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(p.url, "http")+"/api/v1/machines/"+machine+"/remote-relay", &websocket.DialOptions{HTTPHeader: http.Header{"Authorization": []string{"Bearer " + token}}})
	if err != nil {
		t.Fatal(err)
	}
	defer conn.CloseNow()
	relayDone := make(chan error, 1)
	go func() { relayDone <- serveRemoteRelay(ctx, conn, "relay-executor-instance") }()
	accounts := []string{}
	for i := 0; i < 2; i++ {
		accounts = append(accounts, p.profile("subscription-accounts", "account", map[string]any{"name": fmt.Sprintf("Account %d", i), "provider": "codex", "credentialInput": map[string]string{"apiKey": fmt.Sprintf("isolated-key-%d", i)}}))
	}
	pool := p.profile("account-pools", "accountPool", map[string]any{"name": "Elastic pool", "provider": "codex", "strategy": "priority", "accountIds": accounts})
	cluster := p.profile("machines/clusters", "machine", map[string]any{"name": "Elastic logical machine", "clusterConfig": map[string]any{"deviceResourceId": device, "workspaceStorage": storage, "controllerUrl": p.url, "minReplicas": 0, "maxReplicas": 2, "idleTtlSeconds": 60, "accountPoolIds": map[string]string{"codex": pool}}})
	clusterWait(t, "logical cluster online at zero Pods", func() bool {
		for _, raw := range p.call("GET", "/api/v1/machines", nil)["machines"].([]any) {
			m := raw.(map[string]any)
			if m["id"] == cluster {
				return m["online"] == true
			}
		}
		return false
	})
	api.mu.Lock()
	if api.created["Pod"] != 0 {
		t.Error("zero-replica cluster eagerly created a Pod")
	}
	api.mu.Unlock()
	// The form can inspect catalog and /workspace without creating a worker.
	inspect := p.call("POST", "/api/v1/machines/"+cluster+"/harnesses/codex/inspect", map[string]any{"kind": "catalog", "cwd": "/workspace"})
	if inspect["operation"] == nil {
		t.Fatal("synthetic catalog missing")
	}
	sessionCount := 2
	var project, workspace string
	workers := []*Client{}
	if pvc {
		// Only a workspace explicitly bound to the PVC may omit its files.
		sessionCount = 1
		project = p.call("POST", "/api/v1/projects", map[string]any{"name": "Shared files"})["id"].(string)
		workspace = p.profile("workspaces", "workspace", map[string]any{
			"name": "Shared volume", "kind": "main", "projectId": project, "machineId": cluster, "path": "/workspace",
		})
		p.call("POST", "/api/v1/machines/"+cluster+"/reconcile", map[string]any{})
		clusterWait(t, "PVC workspace preparation Pod", func() bool { return len(api.workers()) == 1 })
		secret := api.workers()[0]
		worker := clusterWorkerClient(t, p, string(secret.Data["AI_BUILDER_ENROLLMENT_TOKEN"]), secret.Name)
		workers = append(workers, worker)
		prepare := waitClusterCommands(t, worker, "workspace_prepare")[0]
		clusterAck(t, worker, prepare, map[string]any{"ok": true, "workspaceResult": map[string]any{
			"id": workspace, "kind": "main", "path": "/workspace", "repos": []any{},
		}})
	}
	sessions := make([]string, sessionCount)
	var wg sync.WaitGroup
	for i := range sessions {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			input := map[string]any{"machineId": cluster, "harnessId": "codex", "cwd": "/workspace", "title": fmt.Sprintf("Concurrent %d", i)}
			if pvc {
				input["projectId"], input["workspaceId"] = project, workspace
			}
			value := p.call("POST", "/api/v1/sessions", input)
			sessions[i] = value["id"].(string)
			p.call("POST", "/api/v1/sessions/"+sessions[i]+"/messages", map[string]any{"text": fmt.Sprintf("work item %d", i), "references": []map[string]string{{"kind": "file", "id": "notes.txt"}}})
		}(i)
	}
	wg.Wait()
	p.call("POST", "/api/v1/machines/"+cluster+"/reconcile", map[string]any{})
	clusterWait(t, "Pod/Secret creation through Node relay", func() bool {
		if len(api.workers()) == sessionCount {
			return true
		}
		for _, raw := range p.call("GET", "/api/v1/machines", nil)["machines"].([]any) {
			m := raw.(map[string]any)
			if m["id"] == cluster {
				status := m["clusterStatus"].(map[string]any)
				if e, _ := status["lastError"].(string); e != "" {
					select {
					case relayErr := <-relayDone:
						t.Fatalf("relay ended: %v; reconciliation: %s", relayErr, e)
					default:
					}
					if e != "K8s relay executor is offline." {
						t.Fatal("cluster reconciliation: " + e)
					}
				}
			}
		}
		return false
	})
	if !pvc {
		for _, secret := range api.workers() {
			workers = append(workers, clusterWorkerClient(t, p, string(secret.Data["AI_BUILDER_ENROLLMENT_TOKEN"]), secret.Name))
		}
	}
	leased := map[string]bool{}
	sessionClients := map[string]*Client{}
	archiveModes := map[string]string{}
	for _, worker := range workers {
		if len(clusterCommands(t, worker, "open")) != 0 {
			t.Fatal("open raced account push")
		}
		account := clusterPush(t, worker)
		if leased[account] {
			t.Fatal("concurrent workers leased the same account")
		}
		leased[account] = true
		opens := waitClusterCommands(t, worker, "open")
		if len(opens) != 1 || !boolValue(opens[0].Payload, "persistArchive") {
			t.Fatal("cluster open/archive contract")
		}
		open := opens[0]
		mode := stringValue(open.Payload, "archiveMode")
		if (mode == "native_only") != pvc || boolValue(open.Payload, "restoreArchive") {
			t.Fatalf("unexpected first open: storage=%s mode=%q restore=%t", storage, mode, boolValue(open.Payload, "restoreArchive"))
		}
		archiveModes[open.SessionID] = mode
		sessionClients[open.SessionID] = worker
		clusterAck(t, worker, open, map[string]any{"ok": true})
		clusterEvent(t, worker, open.SessionID, "native_session", map[string]any{"nativeSessionId": "native-" + open.SessionID})
		// Runtime reports effective session capabilities separately from the machine catalog.
		clusterEvent(t, worker, open.SessionID, "capabilities", map[string]any{"prompt": true, "resume": true, "permissions": true})
		messages := waitClusterCommands(t, worker, "message")
		if len(messages) != 1 || messages[0].Payload["fileReferences"] == nil {
			t.Fatal("queued first message/reference lost")
		}
		clusterEvent(t, worker, open.SessionID, "status", map[string]any{"status": "running"})
		clusterAck(t, worker, messages[0], map[string]any{"ok": true})
		clusterEvent(t, worker, open.SessionID, "status", map[string]any{"status": "idle"})
	}
	machines := p.call("GET", "/api/v1/machines", nil)["machines"].([]any)
	if len(machines) != 2 {
		t.Fatalf("internal workers leaked: top-level count %d", len(machines))
	}
	for _, raw := range machines {
		m := raw.(map[string]any)
		if m["id"] == cluster && len(m["clusterStatus"].(map[string]any)["workers"].([]any)) != sessionCount {
			t.Fatal("worker status absent")
		}
	}
	id := sessions[0]
	oldWorker := sessionClients[id]
	source := t.TempDir()
	const firstEdit = "uncommitted edit survives Pod replacement"
	if err := os.WriteFile(filepath.Join(source, "notes.txt"), []byte(firstEdit), 0600); err != nil {
		t.Fatal(err)
	}
	if pvc {
		// Larger than the workspace archive limit, without allocating a 75 MiB buffer.
		file, err := os.Create(filepath.Join(source, "dataset.bin"))
		if err != nil {
			t.Fatal(err)
		}
		err = file.Truncate(75 << 20)
		if closeErr := file.Close(); closeErr != nil {
			t.Fatal(closeErr)
		}
		if err != nil {
			t.Fatal(err)
		}
	}
	native := filepath.Join(os.Getenv("CODEX_HOME"), "sessions", "rollout-native-"+id+".jsonl")
	if err := os.MkdirAll(filepath.Dir(native), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(native, []byte("synthetic rollout"), 0600); err != nil {
		t.Fatal(err)
	}
	workerRuntime := &Runtime{ctx: ctx, client: oldWorker}
	if err := workerRuntime.persistSessionArchive(id, &ownedSession{
		persistArchive: true, archiveMode: archiveModes[id], cwd: source, archiveVendor: "codex", nativeSessionID: "native-" + id,
	}); err != nil {
		t.Fatal(err)
	}
	p.call("POST", "/test/clock", map[string]any{"seconds": 61})
	p.call("POST", "/api/v1/machines/"+cluster+"/reconcile", map[string]any{})
	for _, worker := range workers {
		commands := waitClusterCommands(t, worker, "reclaim")
		if len(commands) != 1 {
			t.Fatal("idle scale-down did not wait for reclaim")
		}
		clusterEvent(t, worker, commands[0].SessionID, "status", map[string]any{"status": "idle", "hibernated": true})
		clusterAck(t, worker, commands[0], map[string]any{"ok": true})
	}
	p.call("POST", "/api/v1/machines/"+cluster+"/reconcile", map[string]any{})
	clusterWait(t, "Pod/Secret deletion", func() bool { return len(api.workers()) == 0 })
	api.mu.Lock()
	if api.deleted["Pod"] != sessionCount || api.deleted["Secret"] != sessionCount {
		t.Errorf("cleanup: %v", api.deleted)
	}
	if pvc && (api.created["PersistentVolumeClaim"] != 1 || api.deleted["PersistentVolumeClaim"] != 0) {
		t.Errorf("PVC lifecycle: created=%d deleted=%d", api.created["PersistentVolumeClaim"], api.deleted["PersistentVolumeClaim"])
	}
	api.mu.Unlock()
	wantEdit := firstEdit
	if pvc {
		wantEdit = "new shared edit made while the session was asleep"
		if err := os.WriteFile(filepath.Join(source, "notes.txt"), []byte(wantEdit), 0600); err != nil {
			t.Fatal(err)
		}
	}
	p.call("POST", "/api/v1/sessions/"+id+"/messages", map[string]any{"text": "continue the same task"})
	clusterWait(t, "replacement Worker Pod", func() bool { return len(api.workers()) == 1 })
	secret := api.workers()[0]
	replacement := clusterWorkerClient(t, p, string(secret.Data["AI_BUILDER_ENROLLMENT_TOKEN"]), secret.Name)
	_ = clusterPush(t, replacement)
	opens := waitClusterCommands(t, replacement, "open")
	if len(opens) != 1 || !boolValue(opens[0].Payload, "restoreArchive") || !boolValue(opens[0].Payload, "persistArchive") {
		t.Fatal("replacement did not restore archived session")
	}
	fetched, err := replacement.sessionArchive(ctx, id, nil)
	if err != nil {
		t.Fatal(err)
	}
	mode := stringValue(opens[0].Payload, "archiveMode")
	if mode != archiveModes[id] || opens[0].SessionID != id {
		t.Fatalf("changed session or archive mode on replacement: mode=%q", mode)
	}
	dest := t.TempDir()
	if pvc {
		dest = source
		files, _, err := decodeSessionArchive(fetched)
		if err != nil {
			t.Fatal(err)
		}
		for name := range files {
			if name != "session/meta.json" && !strings.HasPrefix(name, "native/") {
				t.Fatalf("shared workspace entry in native archive: %q", name)
			}
		}
	}
	t.Setenv("CODEX_HOME", t.TempDir())
	resume := stringValue(opens[0].Payload, "resumeSessionId")
	if pvc && resume != "native-"+id {
		t.Fatalf("replacement lost the original PVC session's native ID: %q", resume)
	}
	restored, err := restoreSessionArchiveMode(ctx, fetched, dest, "codex", resume, mode)
	if err != nil {
		t.Fatal(err)
	}
	got, err := os.ReadFile(filepath.Join(dest, "notes.txt"))
	if err != nil || string(got) != wantEdit {
		t.Fatalf("workspace edit lost: %v, got %q", err, got)
	}
	if pvc {
		info, err := os.Stat(filepath.Join(dest, "dataset.bin"))
		if err != nil || info.Size() != 75<<20 {
			t.Fatalf("shared dataset changed during recovery: %v", err)
		}
	}
	history, err := os.ReadFile(filepath.Join(os.Getenv("CODEX_HOME"), "sessions", filepath.Base(native)))
	if err != nil || string(history) != "synthetic rollout" {
		t.Fatalf("native history not restored in replacement HOME: %v", err)
	}
	clusterAck(t, replacement, opens[0], map[string]any{"ok": true})
	// Exercise both paths: retain native identity on PVC, and simulate a new
	// native thread needing a portable context handoff on ephemeral storage.
	nativeID := "fresh-portable-fallback"
	if pvc {
		if restored != "native-"+id {
			t.Fatal("replacement did not resume original native history")
		}
		nativeID = restored
	}
	clusterEvent(t, replacement, id, "native_session", map[string]any{"nativeSessionId": nativeID})
	messages := waitClusterCommands(t, replacement, "message")
	if len(messages) != 1 || !strings.Contains(stringValue(messages[0].Payload, "text"), "continue the same task") {
		t.Fatal("replacement lost the queued continuation")
	}
	if !pvc && stringValue(messages[0].Payload, "text") == "continue the same task" {
		t.Fatal("cross-Pod context handoff missing")
	}
	session := p.call("GET", "/api/v1/sessions/"+id, nil)
	if session["machineId"] != cluster || session["platformArchived"] != true || session["nativeSessionId"] != nativeID {
		t.Fatal("public session identity/archive continuity")
	}
	cancel()
	conn.CloseNow()
	select {
	case <-relayDone:
	case <-time.After(3 * time.Second):
		t.Fatal("relay did not close")
	}
}
