package platform

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestStartupDrainsPreviousInstanceBeforeServing(t *testing.T) {
	for _, previous := range []string{"old-instance", ""} {
		t.Run("previous="+previous, func(t *testing.T) {
			r, _ := reclaimRuntime(t, 1)
			if previous != "" {
				if err := r.store.confirmInstance(previous); err != nil {
					t.Fatal(err)
				}
			}
			finished := Command{ID: "finished", MachineID: "machine-test", SessionID: "completed", Type: "message"}
			active := Command{ID: "active", MachineID: "machine-test", SessionID: "interrupted", Type: "message"}
			for _, cmd := range []Command{finished, active} {
				if fresh, err := r.store.Begin(cmd, strings.Repeat("a", 64)); !fresh || err != nil {
					t.Fatal("register command", err)
				}
			}
			if err := r.emit(finished.SessionID, "permission_request", "", map[string]any{"requestId": "previous", "options": []any{"approve", "deny"}}); err != nil {
				t.Fatal(err)
			}
			if err := r.emit(finished.SessionID, "status", "", map[string]any{"status": "idle"}); err != nil {
				t.Fatal(err)
			}
			if err := r.store.Complete(finished, map[string]any{"ok": true}); err != nil {
				t.Fatal(err)
			}
			if err := r.store.SetActive(active.SessionID, true); err != nil {
				t.Fatal(err)
			}
			if err := r.store.Close(); err != nil {
				t.Fatal(err)
			}
			store, err := OpenStore(r.store.path, r.cfg.ControllerURL)
			if err != nil {
				t.Fatal(err)
			}
			r.store = store
			r.cfg.HeartbeatIntervalMS = 40
			r.cfg.PollIntervalMS = 10
			ctx, cancel := context.WithTimeout(t.Context(), 8*time.Second)
			defer cancel()
			want := []struct {
				suffix, contains, instance string
				status                     int
			}{
				{"/completed/events", `"status":"idle"`, previous, 503},
				{"/completed/events", `"status":"idle"`, previous, 200},
				{"/finished/result", `"ok":true`, previous, 200},
				{"/interrupted/events", "node_restarted", previous, 200},
				{"/active/result", "outcome is unknown", previous, 200},
				{"/heartbeat", r.instance, "", 503},
				{"/heartbeat", r.instance, "", 200},
				{"/commands", "", r.instance, 200},
			}
			var mu sync.Mutex
			index := 0
			firstBody := ""
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
				mu.Lock()
				defer mu.Unlock()
				ready := index >= len(want)-1
				if ready && strings.HasSuffix(req.URL.Path, "/heartbeat") {
					fmt.Fprint(w, `{"ok":true}`)
					return
				}
				if strings.HasSuffix(req.URL.Path, "-relay") {
					if !ready {
						t.Error("relay started before first successful heartbeat")
					}
					w.WriteHeader(404)
					return
				}
				if index >= len(want) {
					t.Error("unexpected request", req.URL.Path)
					cancel()
					return
				}
				next := want[index]
				body, err := io.ReadAll(req.Body)
				if err != nil || !strings.HasSuffix(req.URL.Path, next.suffix) || !strings.Contains(string(body), next.contains) || req.Header.Get("X-AIBuilder-Node-Instance") != next.instance || req.Header.Get("Authorization") != "Bearer test-token" {
					t.Errorf("request %d, expected %+v, got %s instance %q body %s, read error %v", index, next, req.URL.Path, req.Header.Get("X-AIBuilder-Node-Instance"), body, err)
					cancel()
					return
				}
				if index == 0 {
					firstBody = string(body)
					if pos := strings.Index(firstBody, "permission_request"); pos < 0 || pos > strings.Index(firstBody, next.contains) {
						t.Error("permission request did not precede the final idle")
					}
				} else if index == 1 && string(body) != firstBody {
					t.Error("retry changed event identities")
				}
				index++
				w.WriteHeader(next.status)
				if next.suffix == "/commands" {
					fmt.Fprint(w, `{"commands":[]}`)
					cancel()
					return
				}
				fmt.Fprint(w, `{"ok":true}`)
			}))
			defer server.Close()
			r.client = NewClient(server.URL, r.store)
			r.cfg.ControllerURL = server.URL
			if err := r.Run(ctx); err != nil {
				t.Fatal(err)
			}
			mu.Lock()
			defer mu.Unlock()
			if index != len(want) || r.store.confirmedInstance() != r.instance || len(r.store.data.Outbox) != 0 {
				t.Fatalf("received %d/%d, instance %q, outbox %d", index, len(want), r.store.confirmedInstance(), len(r.store.data.Outbox))
			}
		})
	}
}

func TestStartupDrainDoesNotLoseUnacknowledgedData(t *testing.T) {
	for _, status := range []int{409, 503} {
		t.Run(http.StatusText(status), func(t *testing.T) {
			r, cmd := reclaimRuntime(t, 1)
			if err := r.store.confirmInstance("old-instance"); err != nil {
				t.Fatal(err)
			}
			if err := r.emit(cmd.SessionID, "status", "", map[string]any{"status": "idle"}); err != nil {
				t.Fatal(err)
			}
			ctx, cancel := context.WithTimeout(t.Context(), 4*time.Second)
			defer cancel()
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
				if !strings.HasSuffix(req.URL.Path, "/events") {
					t.Error("outbox bypassed", req.URL.Path)
				}
				w.WriteHeader(status)
				if status == 503 {
					cancel()
				}
			}))
			defer server.Close()
			r.client = NewClient(server.URL, r.store)
			r.cfg.ControllerURL = server.URL
			err := r.Run(ctx)
			if status == 409 && !permanentControllerError(err) || status == 503 && (err != nil || !errors.Is(ctx.Err(), context.Canceled)) {
				t.Fatal("unexpected shutdown", err, ctx.Err())
			}
			if _, ok := r.store.First(); !ok || r.store.confirmedInstance() != "old-instance" {
				t.Fatal("lost pending event or changed instance")
			}
		})
	}
}

type synchronousPromptAdapter struct {
	reclaimAdapter
	start func() error
}

func (a *synchronousPromptAdapter) StartInput(context.Context, PromptInput) (<-chan error, error) {
	if err := a.start(); err != nil {
		return nil, err
	}
	done := make(chan error)
	close(done)
	return done, nil
}

func TestRunningRequiresPromptAcceptance(t *testing.T) {
	for _, rejected := range []bool{false, true} {
		t.Run(fmt.Sprintf("rejected=%t", rejected), func(t *testing.T) {
			r, cmd := reclaimRuntime(t, 1)
			s := addReclaimSession(t, r, cmd.SessionID, time.Now())
			cmd.Type, cmd.ID, cmd.MachineID, cmd.Payload = "message", "prompt", "machine-test", map[string]any{"text": "test"}
			s.adapter = &synchronousPromptAdapter{start: func() error {
				if len(sessionStatusEvents(t, r, cmd.SessionID)) != 0 {
					t.Error("running emitted before prompt accepted")
				}
				if rejected {
					return errors.New("prompt rejected by fake Harness")
				}
				return nil
			}}
			if err := r.dispatch(cmd); err != nil {
				t.Fatal(err)
			}
			r.wg.Wait()
			events := sessionStatusEvents(t, r, cmd.SessionID)
			if boolValue(r.store.data.Commands[cmd.ID].Result, "ok") == rejected {
				t.Fatal("unexpected command result", r.store.data.Commands[cmd.ID].Result)
			}
			if rejected {
				if len(events) != 1 || events[0].Data["status"] != "idle" || events[0].Data["turnFailed"] != true {
					t.Fatal("rejected prompt was announced as accepted", events)
				}
			} else if len(events) != 2 || events[0].Data["status"] != "running" || events[1].Data["status"] != "idle" {
				t.Fatal("missing accepted prompt lifecycle", events)
			}
		})
	}
}
