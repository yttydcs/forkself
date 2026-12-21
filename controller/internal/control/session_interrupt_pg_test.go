package control_test

import (
	"testing"

	"github.com/yttydcs/forkself/controller/internal/contract"
	"github.com/yttydcs/forkself/controller/internal/control/sessions"
)

func TestSessionsPGInterruptRace(t *testing.T) {
	ctx := t.Context()
	pool := fresh(t)
	r := sessionsFor(t, pool)
	n := sessionNode(enroll(t, fleetFor(t, pool), "owner", "worker", fleetReport("instance")))
	id := startSession(t, pool, r, n, "worker", "owner", "").ID
	emit := func(key, status string, stop ...string) {
		t.Helper()
		data := map[string]any{"status": status}
		if len(stop) != 0 {
			data["turnInterrupted"], data["turnCommandId"], data["interruptCommandId"] = true, stop[0], stop[1]
		}
		for range 2 {
			_, err := r.Append(ctx, n, id, sessions.Ingest{Events: []contract.IncomingEvent{
				{EventID: key, Type: "status", Data: data},
			}}, now)
			must(t, err)
		}
	}
	start := func(text string) string {
		t.Helper()
		_, cmd, _, err := r.RequestCommand(ctx, "owner", id, "message", map[string]any{"text": text}, now)
		must(t, err)
		emit("start_"+text, "running")
		return cmd.ID
	}
	ack := func(command string, ok bool) {
		t.Helper()
		_, err := r.Acknowledge(ctx, n, sessions.ACK{CommandID: command, CommandResult: sessions.CommandResult{OK: ok}}, noACK, now)
		must(t, err)
	}
	check := func(want string) {
		t.Helper()
		v, err := r.View(ctx, verifyAs("owner"), id, now)
		must(t, err)
		_, turn, err := r.LatestReferenceTurn(ctx, v)
		must(t, err)
		if turn.Status != want {
			t.Fatalf("last turn status=%q want %q", turn.Status, want)
		}
	}
	emit("opened", "idle")
	first := start("first")
	late, _, err := r.RequestInterrupt(ctx, "owner", id, "", now)
	must(t, err)
	ack(late.ID, true)
	emit("completed", "idle")
	ack(first, true)
	emit("too_late", "idle", first, late.ID)
	check("completed")
	second := start("second")
	emit("stale", "idle", first, late.ID)
	check("running")
	// A prior user request cannot own an unrelated native interruption.
	emit("abort", "idle", second, late.ID)
	ack(second, false)
	check("interrupted")
	third := start("third")
	stop, _, err := r.RequestInterrupt(ctx, "owner", id, "", now)
	must(t, err)
	ack(third, false)
	emit("cancel", "idle", third, stop.ID)
	ack(stop.ID, true)
	check("canceled")
	fourth := start("fourth")
	for _, invalid := range []map[string]any{
		{"status": "idle", "actor": "user"},
		{"status": "idle", "turnOutcome": "canceled"},
		{"status": "idle", "turnInterrupted": true, "turnCommandId": fourth, "turnFailed": true},
		{"status": "idle", "turnInterrupted": true, "turnCommandId": fourth, "interruptCommandId": 42},
	} {
		if _, err := r.Append(ctx, n, id, sessions.Ingest{Events: []contract.IncomingEvent{
			{EventID: "spoof", Type: "status", Data: invalid},
		}}, now); err == nil {
			t.Fatalf("accepted invalid status: %v", invalid)
		}
	}
	_, err = r.Append(ctx, n, id, sessions.Ingest{Events: []contract.IncomingEvent{
		{EventID: "failed", Type: "status", Data: map[string]any{"status": "idle", "turnFailed": true}},
	}}, now)
	must(t, err)
	check("error")
	ack(fourth, false)
	start("fifth")
	emit("offline", "interrupted")
	check("interrupted")
	for kind, want := range map[string]int{
		"session.turn.completed":   1,
		"session.turn.canceled":    1,
		"session.turn.interrupted": 2,
		"session.failed":           1,
	} {
		got := pgValue[int](t, pool, "SELECT count(*) FROM aib_cp_session_message_outbox WHERE session_id=$1 AND payload->>'kind'=$2", id, kind)
		if got != want {
			t.Fatalf("%s got %d want %d", kind, got, want)
		}
	}
}

func TestSessionsPGInterruptRecovery(t *testing.T) {
	ctx := t.Context()
	pool := fresh(t)
	r := sessionsFor(t, pool)
	n := sessionNode(enroll(t, fleetFor(t, pool), "owner", "worker", fleetReport("instance")))
	for _, name := range []string{"recover_first", "receipt_first", "already_running", "idle_reclaim"} {
		t.Run(name, func(t *testing.T) {
			id := startSession(t, pool, r, n, name, "owner", "").ID
			emit := func(key string, data map[string]any) {
				t.Helper()
				_, err := r.Append(ctx, n, id, sessions.Ingest{Events: []contract.IncomingEvent{
					{EventID: key, Type: "status", Data: data},
				}}, now)
				must(t, err)
			}
			emit("open", map[string]any{"status": "idle"})
			want := 1
			if name == "idle_reclaim" {
				emit("sleep", map[string]any{"status": "idle", "hibernated": true})
				want = 0
			} else {
				_, cmd, _, err := r.RequestCommand(ctx, "owner", id, "message", map[string]any{"text": "test"}, now)
				must(t, err)
				if name == "already_running" {
					emit("run", map[string]any{"status": "running"})
				}
				ack := func() {
					t.Helper()
					_, err := r.Acknowledge(ctx, n, sessions.ACK{CommandID: cmd.ID, CommandResult: sessions.CommandResult{
						Error: "Node restarted during command; outcome is unknown. Native history may be resumed in a new session when supported.",
					}}, noACK, now)
					must(t, err)
				}
				if name == "receipt_first" {
					ack()
				}
				emit("offline", map[string]any{"status": "interrupted", "reason": "node_restarted"})
				if name != "receipt_first" {
					ack()
				}
				emit("duplicate", map[string]any{"status": "interrupted", "reason": "node_restarted"})
			}
			var interrupted, others, slots int
			must(t, pool.QueryRow(ctx, `SELECT
				count(*) FILTER (WHERE payload->>'kind'='session.turn.interrupted' AND payload#>>'{details,actor}'='system' AND payload#>>'{details,reason}'='node_restarted'),
				count(*) FILTER (WHERE payload->>'kind' IN ('session.turn.completed','session.failed','session.turn.canceled')),
				(SELECT count(*) FROM aib_cp_session_slots WHERE id=$1)
				FROM aib_cp_session_message_outbox WHERE session_id=$1`, id).Scan(&interrupted, &others, &slots))
			if interrupted != want || others != 0 || slots != 0 {
				t.Fatalf("interrupted=%d others=%d slots=%d, want %d interruptions only", interrupted, others, slots, want)
			}
		})
	}
}
