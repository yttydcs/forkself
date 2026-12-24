package sessions

import (
	"slices"
	"testing"
	"time"

	"github.com/yttydcs/forkself/controller/internal/contract"
)

func TestTurnErrorLifecyclePG(t *testing.T) {
	ctx := t.Context()
	now := time.Now().UTC()
	r := budgetFixture(t)
	node := Node{Instance: Instance{MachineID: "m", InstanceID: "i"}, Token: "node-token"}
	if _, err := r.pool.Exec(ctx, `UPDATE aib_cp_machines SET token_hash=$1 WHERE id='m'`, digest([]byte(node.Token))); err != nil {
		t.Fatal(err)
	}
	send := func(events ...contract.IncomingEvent) AppendResult {
		t.Helper()
		out, err := r.Append(ctx, node, "a", Ingest{Events: events}, now)
		if err != nil {
			t.Fatal(err)
		}
		return out
	}
	check := func(status, message string) {
		t.Helper()
		s, err := readSession(ctx, r.pool, "a", false)
		if err != nil || s.Status != status || s.Error != message {
			t.Fatalf("got status %q, error %q, want %q, %q: %v", s.Status, s.Error, status, message, err)
		}
	}
	running := func(id string) contract.IncomingEvent {
		return contract.IncomingEvent{EventID: id, Type: "status", Data: map[string]any{"status": "running"}}
	}
	send(running("first"),
		contract.IncomingEvent{EventID: "raw", Type: "error", Text: "timeout"},
		contract.IncomingEvent{EventID: "failed", Type: "status", Data: map[string]any{"status": "idle", "turnFailed": true}},
		contract.IncomingEvent{EventID: "summary", Type: "error", Text: "Codex: timeout"})
	check("idle", "Codex: timeout")

	_, _, err := r.RequestMessage(ctx, "u", "a", PreparedMessage{Text: "retry", Payload: map[string]any{"text": "retry"}}, now)
	if err != nil {
		t.Fatal(err)
	}
	check("running", "Codex: timeout")
	out := send(running("second"))
	check("running", "")
	if !slices.ContainsFunc(out.Changes, func(c contract.Change) bool { return c.Kind == "session" && c.ID == "a" }) {
		t.Fatal("clearing the error did not notify session observers")
	}
	var count int
	if err := r.pool.QueryRow(ctx, `SELECT count(*) FROM aib_cp_session_events WHERE session_id='a'
		AND (event_id, event_json->>'text') IN (('raw','timeout'),('summary','Codex: timeout'))`).Scan(&count); err != nil || count != 2 {
		t.Fatalf("expected both historical errors, got %d: %v", count, err)
	}

	send(contract.IncomingEvent{EventID: "current", Type: "error", Text: "current failure"})
	send(contract.IncomingEvent{EventID: "steer", Type: "user_message", Text: "more", Data: map[string]any{"steered": true}}, running("repeated"))
	check("running", "current failure")
}

func TestLateRunningKeepsStartupFailure(t *testing.T) {
	s := Session{Status: "error", Details: Details{Error: "failed to start"}}
	event := contract.IncomingEvent{Type: "status", Data: map[string]any{"status": "running"}}
	changed, err := applyEvent(t.Context(), nil, &s, event, time.Now())
	if err != nil || changed || s.Status != "error" || s.Error != "failed to start" {
		t.Fatalf("late event changed startup failure: status %q, error %q, changed %t: %v", s.Status, s.Error, changed, err)
	}
}
