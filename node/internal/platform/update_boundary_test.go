package platform

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

func TestUpdateOptInRemainsIdleSafe(t *testing.T) {
	for _, tc := range []struct {
		name                    string
		idle, force, resume, ok bool
	}{
		{"legacy idle", true, false, false, true},
		{"legacy unguarded", false, false, false, true},
		{"explicit force", true, true, false, true},
		{"recoverable", true, false, true, true},
		{"unsafe missing guard", false, false, true, false},
		{"unsafe force", true, true, true, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			c := Command{ID: "update", Type: "self_update", ResumeAfterUpdate: tc.resume, Payload: map[string]any{
				"version": "dev-2", "os": runtime.GOOS, "arch": runtime.GOARCH, "sha256": strings.Repeat("1", 64), "size": float64(1), "requireIdle": tc.idle, "force": tc.force,
			}}
			raw, err := json.Marshal(c)
			if err != nil {
				t.Fatal(err)
			}
			var cmd Command
			if err := json.Unmarshal(raw, &cmd); err != nil {
				t.Fatal(err)
			}
			update, err := parseUpdateCommand(cmd)
			if (err == nil) != tc.ok {
				t.Fatalf("unexpected parse result: %v", err)
			}
			if tc.ok && (update.resumeAfterUpdate != tc.resume || update.guardIdle != (tc.idle && !tc.force)) {
				t.Fatalf("guard changed: %+v", update)
			}
			if tc.ok && tc.resume {
				old, err := parseSelfUpdate(cmd.Payload)
				if err != nil || !old.guardIdle {
					t.Fatal("legacy parser must still enforce idle", err)
				}
			}
		})
	}
}

type updateTestHarness struct {
	reclaimAdapter
	waiting bool
}

func (a *updateTestHarness) HasPendingPermissions() bool { return a.waiting }

func (a *updateTestHarness) StartPrompt(ctx context.Context, _ string) (<-chan error, error) {
	done := make(chan error, 1)
	go func() { <-ctx.Done(); done <- ctx.Err() }()
	return done, nil
}

func TestUpdateRecoveryBoundaries(t *testing.T) {
	for _, tc := range []struct {
		name   string
		change func(*Runtime, *ownedSession)
	}{
		{"script", func(r *Runtime, _ *ownedSession) { r.scriptRuns = map[string]context.CancelFunc{"script": func() {}} }},
		{"opening", func(_ *Runtime, s *ownedSession) { s.ready = false }},
		{"cannot resume", func(_ *Runtime, s *ownedSession) { s.caps.Resume = false }},
		{"cannot prompt", func(_ *Runtime, s *ownedSession) { s.caps.Prompt = false }},
		{"missing native ID", func(_ *Runtime, s *ownedSession) { s.nativeSessionID = "" }},
		{"case lease", func(_ *Runtime, s *ownedSession) { s.execution.CaseID = "case" }},
		{"approval", func(_ *Runtime, s *ownedSession) { s.adapter = &updateTestHarness{waiting: true} }},
		{"interrupting", func(_ *Runtime, s *ownedSession) { s.interrupt = &turnInterrupt{} }},
		{"not accepted", func(_ *Runtime, s *ownedSession) { s.busy = true }},
		{"unsettled", func(r *Runtime, _ *ownedSession) { r.store.data.Commands["unclaimed"] = CommandRecord{} }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			r := &Runtime{store: &Store{data: diskState{Commands: map[string]CommandRecord{}}}}
			s := &ownedSession{ready: true, caps: Capabilities{Prompt: true, Resume: true}, nativeSessionID: "native"}
			r.sessions = map[string]*ownedSession{"s": s}
			tc.change(r, s)
			if err := r.beginNodeSwitch(selfUpdatePayload{guardIdle: true, resumeAfterUpdate: true}); err == nil || !strings.Contains(err.Error(), "busy") || r.updating {
				t.Fatalf("switch should be refused: %v", err)
			}
		})
	}
}

func TestRecoverableUpdatePreservesOutstandingTurn(t *testing.T) {
	binary := testNodeUpdateBinary(t)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if req.Method == http.MethodGet {
			_, _ = w.Write(binary)
			return
		}
		fmt.Fprint(w, `{"ok":true}`)
	}))
	defer srv.Close()
	r, c := reclaimRuntime(t, 1)
	r.client = NewClient(srv.URL, r.store)
	ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
	defer cancel()
	r.ctx = ctx
	s := addReclaimSession(t, r, c.SessionID, time.Now())
	adapter := &updateTestHarness{}
	s.adapter = adapter
	s.caps.Prompt = true
	cmd := Command{ID: "active", MachineID: "machine-test", SessionID: c.SessionID, Type: "message", Payload: map[string]any{"text": "hold"}}
	if err := r.dispatch(cmd); err != nil {
		t.Fatal(err)
	}
	for {
		r.mu.Lock()
		ready := s.turnStartCommandID == cmd.ID && len(r.sessionPending) == 0
		r.mu.Unlock()
		if ready {
			break
		}
		if !wait(ctx, 5*time.Millisecond) {
			t.Fatal("prompt never reached fake Harness")
		}
	}
	if err := r.beginNodeSwitch(selfUpdatePayload{guardIdle: true}); err == nil {
		t.Fatal("legacy busy update admitted")
	}
	update := Command{ID: "switch", Type: "self_update", MachineID: "machine-test", ResumeAfterUpdate: true,
		Payload: map[string]any{"version": "dev-2", "os": runtime.GOOS, "arch": runtime.GOARCH,
			"sha256": fmt.Sprintf("%x", sha256.Sum256(binary)), "size": float64(len(binary)), "requireIdle": true, "force": false}}
	if fresh, err := r.beginCommand(update, strings.Repeat("a", 64)); err != nil || !fresh {
		t.Fatal("update not registered", err)
	}
	parsed, err := parseUpdateCommand(update)
	if err != nil {
		t.Fatal(err)
	}
	exe := filepath.Join(t.TempDir(), "node.exe")
	if err := os.WriteFile(exe, []byte("old"), 0700); err != nil {
		t.Fatal(err)
	}
	if err := r.installNodeUpdate(ctx, exe, parsed); err != nil {
		t.Fatal(err)
	}
	for _, kind := range []string{"open", "message"} {
		late := Command{ID: kind, MachineID: "machine-test", SessionID: c.SessionID, Type: kind}
		if err := r.dispatch(late); err != nil {
			t.Fatal(err)
		}
		r.store.mu.Lock()
		_, registered := r.store.data.Commands[late.ID]
		r.store.mu.Unlock()
		if registered {
			t.Fatal("late command was claimed", kind)
		}
	}
	r.stopForUpdate = cancel
	receiptDone := make(chan struct{})
	go func() {
		defer close(receiptDone)
		r.completeSelfUpdate(update, parsed.version, nil)
	}()
	for !r.store.hasPendingDelivery("/machines/machine-test/commands/switch/result") {
		if !wait(ctx, 5*time.Millisecond) {
			t.Fatal("missing restart receipt")
		}
	}
	for {
		sent, err := r.client.FlushOne(ctx)
		if err != nil {
			t.Fatal(err)
		}
		if !sent {
			break
		}
	}
	<-receiptDone
	if ctx.Err() != context.Canceled {
		t.Fatal("acknowledged update did not stop the runtime")
	}
	// Deliberately let the prompt observe cancellation before shutdown closes
	// the adapter. No command receipt or idle event may race ahead of restart.
	r.wg.Wait()
	r.shutdown()
	if adapter.closes != 1 || r.store.data.Commands[cmd.ID].Complete {
		t.Fatal("update must close the child while leaving its unsettled turn for ordered restart reporting")
	}
	path := r.store.path
	if err := r.store.Close(); err != nil {
		t.Fatal(err)
	}
	reloaded, err := OpenStore(path, "https://controller.test")
	if err != nil {
		t.Fatal(err)
	}
	defer reloaded.Close()
	interrupted := false
	for _, item := range reloaded.data.Outbox {
		if strings.Contains(string(item.Body), "node_restarted") {
			interrupted = true
		}
		if strings.HasSuffix(item.Path, "/commands/active/result") && !interrupted {
			t.Fatal("unknown outcome delivered before restart status")
		}
		if strings.Contains(string(item.Body), `"status":"idle"`) {
			t.Fatal("interrupted turn incorrectly became idle")
		}
	}
	record := reloaded.data.Commands[cmd.ID]
	if !interrupted || !record.Complete || boolValue(record.Result, "ok") {
		t.Fatal("missing interrupted turn recovery")
	}
}

func TestUpdateAcceptsWorkDuringDownloadAndReopensAfterInstallFailure(t *testing.T) {
	binary := testNodeUpdateBinary(t)
	update := selfUpdatePayload{version: "dev-2", platform: runtime.GOOS + "/" + runtime.GOARCH, size: int64(len(binary)), checksum: fmt.Sprintf("%x", sha256.Sum256(binary)), guardIdle: true, resumeAfterUpdate: true}
	r, c := reclaimRuntime(t, 1)
	exe := filepath.Join(t.TempDir(), "candidate.exe")
	if err := os.WriteFile(exe, []byte("old"), 0700); err != nil {
		t.Fatal(err)
	}
	// An existing unconfirmed installation cannot be overwritten.
	if err := os.WriteFile(exe+".update.pending", []byte("held"), 0600); err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		if ok, err := r.beginCommand(Command{ID: "during"}, strings.Repeat("a", 64)); err != nil || !ok {
			t.Error("download stopped admission", err)
		}
		if err := r.store.Complete(Command{ID: "during", MachineID: "machine-test"}, map[string]any{"ok": true}); err != nil {
			t.Error(err)
		}
		_, _ = w.Write(binary)
	}))
	defer srv.Close()
	r.client = NewClient(srv.URL, r.store)
	if err := r.installNodeUpdate(t.Context(), exe, update); err == nil || !strings.Contains(err.Error(), "pending Node update marker") {
		t.Fatalf("expected marker conflict, got %v", err)
	}
	b, err := os.ReadFile(exe)
	if err != nil || string(b) != "old" || r.updating {
		t.Fatalf("old Node lost after failed switch: %v", err)
	}
	c.ID = "after"
	if ok, err := r.beginCommand(c, strings.Repeat("b", 64)); err != nil || !ok {
		t.Fatal("not accepting commands after failed update", err)
	}
}
