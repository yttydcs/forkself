package platform

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// A submission barrier keeps every turn in flight until the entire cohort
// has started. A session can only consume its own command and its own reply.
type barrierHarness struct {
	Adapter
	id      string
	started chan<- struct{}
	result  chan error
	calls   atomic.Int32
}

func (h *barrierHarness) StartPrompt(_ context.Context, text string) (<-chan error, error) {
	if h.calls.Add(1) != 1 || text != h.id {
		return nil, errors.New("duplicate or foreign input")
	}
	h.started <- struct{}{}
	return h.result, nil
}
func (h *barrierHarness) Interrupt(context.Context) error {
	h.result <- context.Canceled
	return nil
}
func (h *barrierHarness) Close() error { return nil }

func TestHarnessFaultBarrier(t *testing.T) {
	runHarnessBarrier(t, 10, true)
}

// Opt in to larger cohorts. The sharded in-memory variant runs the same
// dispatch, session workers, result classification, outbox and replay checks.
// It excludes disk, external processes, Controller and database throughput.
func TestHarnessConcurrency(t *testing.T) {
	raw := os.Getenv("FORKSELF_TEST_TURNS")
	if raw == "" {
		t.Skip("set FORKSELF_TEST_TURNS to 10, 100, 1000, 10000 or 100000")
	}
	n, err := strconv.Atoi(raw)
	if err != nil || (n != 10 && n != 100 && n != 1000 && n != 10000 && n != 100000) {
		t.Fatal("unsupported test size")
	}
	mode := os.Getenv("FORKSELF_TEST_SNAPSHOTS")
	if mode != "" && mode != "memory" && mode != "disk" {
		t.Fatal("FORKSELF_TEST_SNAPSHOTS must be memory or disk")
	}
	disk := mode == "disk"
	if disk && n > 100 {
		t.Fatal("disk fixture is limited to 100 turns")
	}
	runHarnessBarrier(t, n, disk)
}

func runHarnessBarrier(t *testing.T, n int, disk bool) {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), 2*time.Minute)
	defer cancel()
	const width = 100
	started := make(chan struct{}, n)
	dir := t.TempDir()
	nodes := make([]*Runtime, (n+width-1)/width)
	for i := range nodes {
		path := filepath.Join(dir, fmt.Sprintf("node-%d.json", i))
		var s *Store
		if disk {
			var err error
			s, err = OpenStore(path, "https://controller.test")
			if err != nil {
				t.Fatal(err)
			}
			defer s.Close()
		} else {
			s = &Store{
				path:          path,
				writeSnapshot: func(string, diskState) error { return nil },
				data:          diskState{Commands: map[string]CommandRecord{}, ActiveSessions: map[string]bool{}},
			}
		}
		if err := s.Enroll(fmt.Sprintf("machine-%d", i), "fixture"); err != nil {
			t.Fatal(err)
		}
		nodes[i] = &Runtime{
			ctx: ctx, cfg: Config{Capacity: width}, store: s, fatal: make(chan error, 1),
			queues: map[string]chan Command{}, sessions: map[string]*ownedSession{},
		}
	}
	harnesses := make([]*barrierHarness, n)
	commands := make([]Command, n)
	for i := range n {
		r := nodes[i/width]
		id := "session-" + strconv.Itoa(i)
		h := &barrierHarness{id: id, started: started, result: make(chan error, 1)}
		harnesses[i] = h
		r.sessions[id] = &ownedSession{adapter: h, ctx: ctx, ready: true, caps: Capabilities{Interrupt: true}}
		if err := r.store.SetActive(id, true); err != nil {
			t.Fatal(err)
		}
		commands[i] = Command{ID: "message-" + id, SessionID: id, MachineID: r.store.data.MachineID, Type: "message", Payload: map[string]any{"text": id, "controllerMessage": true}}
	}
	var peak runtime.MemStats
	runtime.GC()
	start := time.Now()
	defer func() {
		// Do not leak stalled prompts if an assertion fails midway.
		for _, h := range harnesses {
			select {
			case h.result <- context.Canceled:
			default:
			}
		}
	}()
	for i, c := range commands {
		r := nodes[i/width]
		if err := r.dispatch(c); err != nil {
			t.Fatal(err)
		}
		if i%10 == 0 {
			if err := r.dispatch(c); err != nil {
				t.Fatal(err)
			}
			c.Payload = map[string]any{"text": "conflicting input"}
			if err := r.dispatch(c); err == nil {
				t.Fatal("accepted a changed command with a duplicate ID")
			}
		}
	}
	for i := range n {
		select {
		case <-started:
		case <-ctx.Done():
			t.Fatalf("only %d/%d submissions reached the barrier", i, n)
		}
	}
	atBarrier := time.Now()
	runtime.ReadMemStats(&peak)
	for _, r := range nodes {
		r.mu.Lock()
		for id, s := range r.sessions {
			if !s.busy {
				r.mu.Unlock()
				t.Fatalf("%s did not overlap", id)
			}
		}
		r.mu.Unlock()
	}
	// Keep one in ten hung while all of its neighbors finish. A quota
	// error after progress must not be replayed as a fresh request.
	for i := n - 1; i >= 0; i-- {
		h := harnesses[i]
		r := nodes[i/width]
		switch i % 10 {
		case 1:
			h.result <- errors.New("synthetic harness failure")
		case 2, 3:
			if i%10 == 3 {
				if err := r.emit(h.id, "assistant_delta", h.id, nil); err != nil {
					t.Fatal(err)
				}
			}
			h.result <- errors.New("HTTP 429 synthetic quota exceeded")
		case 4:
			h.result <- errors.New("HTTP 401 unauthorized")
		case 5:
			continue
		default:
			if err := r.emit(h.id, "assistant_message", h.id, nil); err != nil {
				t.Fatal(err)
			}
			h.result <- nil
		}
	}
	for j, r := range nodes {
		for {
			complete := 0
			r.store.mu.Lock()
			for _, c := range r.store.data.Commands {
				if c.Complete {
					complete++
				}
			}
			r.store.mu.Unlock()
			want := len(r.sessions) * 9 / 10
			if complete == want {
				break
			}
			select {
			case err := <-r.fatal:
				t.Fatal(err)
			case <-ctx.Done():
				t.Fatalf("node %d stalled at %d/%d", j, complete, want)
			case <-time.After(time.Millisecond):
			}
		}
	}
	healthyDone := time.Now()
	for i := 5; i < n; i += 10 {
		c := commands[i]
		if err := nodes[i/width].dispatch(Command{ID: "stop-" + c.SessionID, SessionID: c.SessionID, MachineID: c.MachineID, Type: "interrupt"}); err != nil {
			t.Fatal(err)
		}
	}
	done := make(chan struct{})
	go func() {
		for _, r := range nodes {
			r.wg.Wait()
		}
		close(done)
	}()
	select {
	case <-done:
	case <-ctx.Done():
		t.Fatal("stalled after interrupts")
	}
	end := time.Now()
	for i, c := range commands {
		r := nodes[i/width]
		if err := r.dispatch(c); err != nil {
			t.Fatal(err)
		}
	}
	for j, r := range nodes {
		select {
		case err := <-r.fatal:
			t.Fatal(err)
		default:
		}
		if len(r.queues) != 0 || len(r.sessionPending) != 0 {
			t.Fatal("worker leak")
		}
		verifyHarnessOutbox(t, r, j*width, commands, harnesses)
	}
	t.Logf("turns=%d nodes=%d disk=%t barrier=%s neighbors=%s interrupt=%s total=%s heap_at_barrier_MiB=%.1f stack_at_barrier_MiB=%.1f", n, len(nodes), disk, atBarrier.Sub(start), healthyDone.Sub(atBarrier), end.Sub(healthyDone), end.Sub(start), float64(peak.HeapAlloc)/(1<<20), float64(peak.StackInuse)/(1<<20))
}

func verifyHarnessOutbox(t *testing.T, r *Runtime, offset int, commands []Command, harnesses []*barrierHarness) {
	t.Helper()
	results := map[string]int{}
	statuses := map[string][]string{}
	replies := map[string]int{}
	for _, o := range r.store.data.Outbox {
		parts := strings.Split(o.Path, "/")
		if len(parts) != 6 || parts[2] != r.store.data.MachineID {
			t.Fatal(o.Path)
		}
		id := parts[4]
		if parts[3] == "commands" {
			results[id]++
			continue
		}
		var body struct{ Events []Event }
		if err := json.Unmarshal(o.Body, &body); err != nil {
			t.Fatal(err)
		}
		for _, e := range body.Events {
			switch e.Type {
			case "assistant_message", "assistant_delta":
				if e.Text != id {
					t.Fatal("foreign output", id, e.Text)
				}
				replies[id]++
			case "status":
				v := stringValue(e.Data, "status")
				if boolValue(e.Data, "turnFailed") {
					v += "-failed"
				}
				if boolValue(e.Data, "turnInterrupted") {
					v += "-interrupted"
					if e.Data["interruptCommandId"] != "stop-"+id || e.Data["turnCommandId"] != "message-"+id {
						t.Fatal("wrong interrupt correlation", id, e.Data)
					}
				}
				statuses[id] = append(statuses[id], v)
			}
		}
	}
	for i := offset; i < offset+len(r.sessions); i++ {
		c := commands[i]
		id := c.SessionID
		rec := r.store.data.Commands[c.ID]
		if harnesses[i].calls.Load() != 1 || results[c.ID] != 1 || !rec.Complete || r.sessions[id].busy {
			t.Fatal("lost, repeated or stuck turn", id)
		}
		fail := i % 10
		success := fail == 0 || fail >= 6
		if success != boolValue(rec.Result, "ok") {
			t.Fatal("wrong outcome", id, rec.Result)
		}
		expected := "running,idle"
		switch fail {
		case 1:
			expected = "running,idle-failed"
		case 2, 3, 4:
			expected = "running"
			f, ok := rec.Result["accountFailure"].(*AccountFailureInfo)
			if !ok || f.TurnHadProgress != (fail == 3) || (fail == 4) != (f.Kind == "auth_required") {
				t.Fatal(id, rec.Result)
			}
		case 5:
			expected = "running,idle-interrupted"
			if results["stop-"+id] != 1 || !boolValue(r.store.data.Commands["stop-"+id].Result, "ok") {
				t.Fatal("interrupt failed", id)
			}
		}
		if got := strings.Join(statuses[id], ","); got != expected {
			t.Fatalf("%s status=%q want %q", id, got, expected)
		}
		if (success || fail == 3) != (replies[id] == 1) || replies[id] > 1 {
			t.Fatal("unexpected reply count", id, replies[id])
		}
	}
}
