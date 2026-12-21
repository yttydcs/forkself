package control_test

import (
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/contract"
	"github.com/yttydcs/forkself/controller/internal/control/sessions"
)

func TestSessionsPGTurnOutcome(t *testing.T) {
	pool := fresh(t)
	r := sessionsFor(t, pool)
	fl := fleetFor(t, pool)
	for _, tc := range []struct {
		name                      string
		started, delayed, success bool
		interrupt                 bool
	}{
		{name: "rejected_before_start"},
		{name: "rejected_after_prepare_idle", delayed: true},
		{name: "rejected_before_interrupt_ack", interrupt: true},
		{name: "failed_after_start", started: true},
		{name: "success_after_delayed_open_idle", delayed: true, started: true, success: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx := t.Context()
			n := sessionNode(enroll(t, fl, "owner", tc.name, fleetReport(tc.name)))
			id := startSession(t, pool, r, n, tc.name, "owner", "").ID
			emit := func(key, status string, failed bool) {
				t.Helper()
				data := map[string]any{"status": status}
				if failed {
					data["turnFailed"] = true
				}
				ev := sessions.Ingest{Events: []contract.IncomingEvent{{EventID: key, Type: "status", Data: data}}}
				for range 2 {
					_, err := r.Append(ctx, n, id, ev, now)
					must(t, err)
				}
			}
			enqueue := func(key string) sessions.InboxEntry {
				t.Helper()
				var entry sessions.InboxEntry
				must(t, pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
					var err error
					entry, _, err = r.EnqueueInboxTx(ctx, tx, id, key, sessions.InboxEntry{Kind: "message", Source: "web", Text: key}, now)
					return err
				}))
				return entry
			}
			notices := func(kind string) int {
				t.Helper()
				return pgValue[int](t, pool, "SELECT count(*) FROM aib_cp_session_message_outbox WHERE session_id=$1 AND payload->>'kind'=$2", id, kind)
			}
			emit("open", "idle", false)
			first := enqueue("first")
			_, err := r.DeliverInbox(ctx, id, []string{first.ID}, now, nil, nil)
			must(t, err)
			next := enqueue("next")
			cmds, err := r.Pending(ctx, n, 10, now)
			must(t, err)
			if len(cmds) != 1 || cmds[0].Type != "message" {
				t.Fatalf("pending %#v", cmds)
			}
			if tc.delayed {
				emit("delayed", "idle", false)
				if notices("session.turn.completed")+notices("session.failed") != 0 {
					t.Error("ignored idle announced an outcome before the turn started")
				}
			}
			if tc.started {
				emit("start", "running", false)
				emit("stop", "idle", !tc.success)
			}
			var control sessions.Command
			if tc.interrupt {
				_, control, _, err = r.RequestCommand(ctx, "owner", id, "interrupt", nil, now)
				must(t, err)
			}
			ack := sessions.ACK{CommandID: cmds[0].ID, CommandResult: sessions.CommandResult{OK: tc.success}}
			if !tc.success {
				ack.Error = "prompt rejected"
			}
			for attempt := range 2 {
				result, err := r.Acknowledge(ctx, n, ack, noACK, now)
				must(t, err)
				if result.Replayed != (attempt == 1) {
					t.Fatal("wrong replay status")
				}
			}
			if tc.interrupt {
				if notices("session.failed") != 0 {
					t.Fatal("settled while control pending")
				}
				_, err = r.Acknowledge(ctx, n, sessions.ACK{CommandID: control.ID, CommandResult: sessions.CommandResult{Error: "no active turn"}}, noACK, now)
				must(t, err)
			}
			view, err := r.View(ctx, verifyAs("owner"), id, now)
			must(t, err)
			slots := pgValue[int](t, pool, "SELECT count(*) FROM aib_cp_session_slots WHERE id=$1", id)
			if view.Status != "idle" || slots != 0 {
				t.Errorf("settled status=%s slots=%d", view.Status, slots)
			}
			completed, failed := notices("session.turn.completed"), notices("session.failed")
			if completed+failed != 1 || (completed == 1) != tc.success {
				t.Errorf("completed=%d failed=%d", completed, failed)
			}
			inbox, err := r.Inbox(ctx, id, 10)
			must(t, err)
			if len(inbox) != 1 || inbox[0].ID != next.ID {
				t.Fatal("queued follow-up lost or failed input replayed")
			}
			_, err = r.DeliverInbox(ctx, id, []string{next.ID}, now, nil, nil)
			must(t, err)
			cmds, err = r.Pending(ctx, n, 10, now)
			must(t, err)
			if len(cmds) != 1 || cmds[0].Payload["text"] != "next" {
				t.Errorf("follow-up not dispatched once: %#v", cmds)
			}
		})
	}
}

func TestSessionsPGTurnLateRejection(t *testing.T) {
	pool := fresh(t)
	r := sessionsFor(t, pool)
	n := sessionNode(enroll(t, fleetFor(t, pool), "owner", "node", fleetReport("instance")))
	for _, order := range []string{"old_first", "new_first"} {
		t.Run(order, func(t *testing.T) {
			ctx := t.Context()
			id := startSession(t, pool, r, n, order, "owner", "").ID
			statusEvent := func(key, state string) {
				t.Helper()
				_, err := r.Append(ctx, n, id, sessions.Ingest{Events: []contract.IncomingEvent{
					{EventID: key, Type: "status", Data: map[string]any{"status": state, "turnFailed": key == "failed"}},
				}}, now)
				must(t, err)
			}
			send := func(text string) sessions.Command {
				t.Helper()
				_, cmd, _, err := r.RequestCommand(ctx, "owner", id, "message", map[string]any{"text": text}, now)
				must(t, err)
				return cmd
			}
			reject := func(cmd sessions.Command, want string) {
				t.Helper()
				result, err := r.Acknowledge(ctx, n, sessions.ACK{CommandID: cmd.ID, CommandResult: sessions.CommandResult{Error: "rejected"}}, noACK, now)
				must(t, err)
				if result.Session.Status != want {
					t.Errorf("after %s rejection: got %s want %s", cmd.Payload["text"], result.Session.Status, want)
				}
			}
			statusEvent("open", "idle")
			old := send("old")
			statusEvent("start", "running")
			statusEvent("failed", "idle")
			newer := send("new")
			if order == "old_first" {
				reject(old, "running")
				reject(newer, "idle")
			} else {
				reject(newer, "idle")
				reject(old, "idle")
			}
			if pgValue[int](t, pool, "SELECT count(*) FROM aib_cp_session_message_outbox WHERE session_id=$1 AND payload->>'kind'='session.failed'", id) != 2 {
				t.Fatal("expected exactly one failure per rejected message")
			}
		})
	}
}

func TestSessionsPGTurnSuppressedByAccountSwitch(t *testing.T) {
	ctx := t.Context()
	pool := fresh(t)
	r := sessionsFor(t, pool)
	n := sessionNode(enroll(t, fleetFor(t, pool), "owner", "node", fleetReport("instance")))
	id := startSession(t, pool, r, n, "switching", "owner", "").ID
	exec(t, pool, `INSERT INTO aib_cp_session_account_switches(operation_id,session_id,machine_id,instance_id,execution_epoch,status,resume_payload,updated_at)
        SELECT 'switch',id,machine_id,instance_id,execution_epoch,'pending','{}',now() FROM aib_cp_sessions WHERE id=$1`, id)
	_, err := r.Append(ctx, n, id, sessions.Ingest{Events: []contract.IncomingEvent{
		{EventID: "started", Type: "status", Data: map[string]any{"status": "running"}},
		{EventID: "stopping", Type: "status", Data: map[string]any{"status": "idle"}},
		{EventID: "stopped", Type: "status", Data: map[string]any{"status": "error"}},
	}}, now)
	must(t, err)
	view, err := r.View(ctx, verifyAs("owner"), id, now)
	must(t, err)
	count := pgValue[int](t, pool, "SELECT count(*) FROM aib_cp_session_message_outbox WHERE session_id=$1", id)
	if view.Status != "running" || count != 0 {
		t.Fatalf("pending switch status=%s notices=%d", view.Status, count)
	}
}
