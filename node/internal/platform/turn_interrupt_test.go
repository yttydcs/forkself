package platform

import (
	"context"
	"encoding/json"
	"errors"
	"path/filepath"
	"testing"
)

type endingHarness struct {
	Adapter
	result    chan error
	native    error
	interrupt error
}

func (h *endingHarness) StartPrompt(context.Context, string) (<-chan error, error) {
	return h.result, nil
}
func (h *endingHarness) Interrupt(context.Context) error {
	// A terminal frame can arrive before the reply to the interrupt RPC.
	h.result <- h.native
	return h.interrupt
}

func TestTurnHarnessExitBeforeCallback(t *testing.T) {
	s, err := OpenStore(filepath.Join(t.TempDir(), "state.json"), "https://controller.test")
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	if err := s.Enroll("machine", "fixture"); err != nil {
		t.Fatal(err)
	}
	h := &endingHarness{result: make(chan error, 1)}
	h.result <- configurationFailure(&harnessExitError{errors.New("pipe disconnected")}, NativeConfigResult{State: "unknown"})
	r := Runtime{ctx: t.Context(), store: s, fatal: make(chan error, 1), queues: make(map[string]chan Command), sessions: map[string]*ownedSession{
		"actor": {adapter: h, ctx: t.Context(), ready: true},
	}}
	if err := r.dispatch(Command{ID: "turn", MachineID: "machine", SessionID: "actor", Type: "message", Payload: map[string]any{"text": "test", "controllerMessage": true}}); err != nil {
		t.Fatal(err)
	}
	r.wg.Wait()
	var statuses []string
	for _, pending := range s.data.Outbox {
		var batch struct{ Events []Event }
		if err := json.Unmarshal(pending.Body, &batch); err != nil {
			t.Fatal(err)
		}
		for _, e := range batch.Events {
			if e.Type == "status" {
				statuses = append(statuses, stringValue(e.Data, "status")+":"+stringValue(e.Data, "reason"))
			}
		}
	}
	if len(statuses) != 2 || statuses[0] != "running:" || statuses[1] != "interrupted:harness_exited" || r.sessions["actor"] != nil {
		t.Fatalf("unexpected exit statuses=%v active=%v", statuses, r.sessions)
	}
}

func TestTurnInterruptAttribution(t *testing.T) {
	rejected := errors.New("interrupt rejected")
	for _, tc := range []struct {
		name              string
		native, interrupt error
		request           string
	}{
		{"completed first", nil, nil, ""},
		{"interrupted first", context.Canceled, nil, "stop"},
		{"unrelated stop", context.Canceled, rejected, ""},
		{"failed first", errors.New("failed"), nil, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s, err := OpenStore(filepath.Join(t.TempDir(), "state.json"), "https://controller.test")
			if err != nil {
				t.Fatal(err)
			}
			defer s.Close()
			if err := s.Enroll("machine", "fixture"); err != nil {
				t.Fatal(err)
			}
			h := &endingHarness{result: make(chan error), native: tc.native, interrupt: tc.interrupt}
			r := Runtime{ctx: t.Context(), store: s, fatal: make(chan error, 1), sessions: map[string]*ownedSession{
				"actor": {adapter: h, ctx: t.Context(), ready: true, caps: Capabilities{Interrupt: true}},
			}}
			future, err := r.beginPrompt(Command{ID: "turn", SessionID: "actor", Type: "message", Payload: map[string]any{"text": "test", "controllerMessage": true}})
			if err != nil {
				t.Fatal(err)
			}
			if err := r.execute(Command{ID: "stop", SessionID: "actor", Type: "interrupt"}); !errors.Is(err, tc.interrupt) {
				t.Fatalf("interrupt result=%v want %v", err, tc.interrupt)
			}
			if err := <-future; !errors.Is(err, tc.native) {
				t.Fatalf("turn result=%v want %v", err, tc.native)
			}
			var terminal struct{ Events []Event }
			if len(s.data.Outbox) != 2 {
				t.Fatal("expected one start and one terminal event", s.data.Outbox)
			}
			if err := json.Unmarshal(s.data.Outbox[1].Body, &terminal); err != nil || len(terminal.Events) != 1 {
				t.Fatal("missing terminal event", err)
			}
			d := terminal.Events[0].Data
			stopped := errors.Is(tc.native, context.Canceled)
			if d["status"] != "idle" || boolValue(d, "turnInterrupted") != stopped || boolValue(d, "turnFailed") != (tc.native != nil && !stopped) || stringValue(d, "interruptCommandId") != tc.request {
				t.Fatalf("misclassified terminal status: %v", d)
			}
		})
	}
}
