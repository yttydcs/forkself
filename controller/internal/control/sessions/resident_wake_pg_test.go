package sessions

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/contract"
)

const loadDeadline = "ACP session/load failed (startup=8481ms, initialize=246ms, load=21272ms, updates=0, permissions=0): context deadline exceeded"

func TestResidentWakeDeadline(t *testing.T) {
	if !nativeLoadTimeout.MatchString(loadDeadline) {
		t.Fatal("load deadline should qualify")
	}
	for _, text := range []string{"context deadline exceeded", "tool: " + loadDeadline, strings.Replace(loadDeadline, "permissions=0", "permissions=1", 1), strings.Replace(loadDeadline, "session/load", "session/new", 1), loadDeadline + " (authentication)"} {
		if nativeLoadTimeout.MatchString(text) {
			t.Fatal("unexpected retry:", text)
		}
	}
}

func TestResidentWakePG(t *testing.T) {
	for _, tc := range []string{"retry", "exhaust", "close", "interrupt", "paused", "superseded", "authorization", "account", "late-stop", "initial-stop", "removed", "fresh-owner"} {
		t.Run(tc, func(t *testing.T) {
			ctx, now := t.Context(), time.Now().UTC()
			r := budgetFixture(t)
			node := Node{Instance: Instance{MachineID: "n", InstanceID: "i"}, Token: "test-token"}
			exec := func(q string, args ...any) {
				t.Helper()
				if _, err := r.pool.Exec(ctx, q, args...); err != nil {
					t.Fatal(err)
				}
			}
			exec("UPDATE aib_cp_machines SET token_hash=$1 WHERE id='n'", digest([]byte(node.Token)))
			exec(`INSERT INTO aib_cp_resident_agents(id,owner_id,machine_id,epoch,active_session_id,record)
   VALUES('agt_ops','u','n',1,'d','{"scope":"personal","enabled":true}');
   UPDATE aib_cp_sessions SET resident_id='agt_ops',resident_epoch=1,harness_id='antigravity',
   meta='{"hibernated":true,"session":{"nativeSessionId":"thread","capabilities":{"resume":true,"prompt":true}}}' WHERE id='d'`)
			state := func() Session {
				t.Helper()
				s, err := readSession(ctx, r.pool, "d", false)
				if err != nil {
					t.Fatal(err)
				}
				return s
			}
			enqueue := func(id string) string {
				t.Helper()
				var e InboxEntry
				if err := pgx.BeginFunc(ctx, r.pool, func(tx pgx.Tx) error {
					var er error
					e, _, er = r.EnqueueInboxTx(ctx, tx, "d", id, InboxEntry{Kind: "message", Text: "alert", Source: "messaging", SenderUserID: "u"}, now)
					return er
				}); err != nil {
					t.Fatal(err)
				}
				return e.ID
			}
			var denied, late bool
			wake := func(want bool) string {
				t.Helper()
				_, _, err := r.WakeHibernatedInbox(ctx, "d", func(context.Context, Session) (Instance, string, bool, bool, error) {
					if late {
						if _, _, _, e := r.RequestCommand(ctx, "u", "d", "close", nil, now); e != nil {
							t.Fatal(e)
						}
					}
					return node.Instance, "", false, true, nil
				}, now, func(context.Context, pgx.Tx, Start) error {
					if denied {
						return contract.NewProblem(403, "ROOT_DENIED", "revoked")
					}
					return nil
				})
				if err != nil {
					t.Fatal(err)
				}
				var cmd string
				if err = r.pool.QueryRow(ctx, `SELECT coalesce(max(id),'') FROM aib_cp_commands WHERE session_id='d' AND kind='open' AND NOT retired AND result IS NULL AND record#>>'{command,payload,resumeSessionId}'='thread'`).Scan(&cmd); err != nil {
					t.Fatal(err)
				}
				if (cmd != "") != want {
					t.Fatalf("expected open=%t, status=%s, wake=%+v", want, state().Status, state().residentWake)
				}
				return cmd
			}
			ack := func(cmd string, ok bool) {
				t.Helper()
				a := ACK{CommandID: cmd, CommandResult: CommandResult{OK: ok}}
				if !ok {
					a.Error = loadDeadline
				}
				for _, replay := range []bool{false, true} {
					v, err := r.Acknowledge(ctx, node, a, func(context.Context, pgx.Tx, Command, *Session, ACK) (contract.CommittedChanges, error) {
						return nil, nil
					}, now)
					if err != nil || v.Replayed != replay {
						t.Fatal("ack", err, replay)
					}
				}
			}
			if tc == "fresh-owner" {
				exec(`UPDATE aib_cp_sessions SET meta=meta||'{"workIntent":"stop"}' WHERE id='d'`)
				if err := pgx.BeginFunc(ctx, r.pool, func(tx pgx.Tx) error {
					_, _, err := r.EnqueueInboxTx(ctx, tx, "d", "web_request", InboxEntry{Kind: "message", Source: "web", SenderUserID: "u", Text: "new", Message: []byte(`{"text":"new"}`)}, now)
					return err
				}); err != nil {
					t.Fatal(err)
				}
				ack(wake(true), true)
				return
			}
			head := enqueue("receipt")
			if tc == "initial-stop" {
				late = true
				wake(false)
				return
			}
			cmd := wake(true)
			if tc == "removed" {
				exec(`DELETE FROM aib_cp_session_inbox WHERE session_id='d'; UPDATE aib_cp_sessions SET runtime_token_hash='test' WHERE id='d'`)
				ack(cmd, false)
				var cleared bool
				if err := r.pool.QueryRow(ctx, "SELECT runtime_token_hash IS NULL FROM aib_cp_sessions WHERE id='d'").Scan(&cleared); err != nil || !cleared || state().residentWake != nil {
					t.Fatal("undeliverable wake retained credentials or retries", err)
				}
				wake(false)
				return
			}
			if tc == "account" {
				exec(`UPDATE aib_cp_sessions SET meta=jsonb_set(meta,'{session,accountFailureHold}','true') WHERE id='d'`)
				ack(cmd, false)
				if s := state(); s.Status != "error" || s.residentWake != nil {
					t.Fatal("account hold bypassed")
				}
				return
			}
			ack(cmd, false)
			r = New(r.pool, nil)
			if s := state(); s.Status != "idle" || !s.Hibernated || s.residentWake == nil || s.residentWake.Failures != 1 || s.residentWake.RetryAt == nil || !s.residentWake.RetryAt.Equal(now.Add(15*time.Second)) {
				t.Fatalf("not deferred: %s %+v", s.Status, s.residentWake)
			}
			if ids, err := r.ReadyInboxSessions(ctx, 1, now.Add(-time.Minute), now.Add(time.Minute)); err != nil || len(ids) != 0 {
				t.Fatal("backoff not filtered", ids, err)
			}
			now = now.Add(14 * time.Second)
			wake(false)
			now = now.Add(time.Second)
			switch tc {
			case "retry":
				cmd = wake(true)
				// A real Node can announce idle before the receipt.
				_, err := r.Append(ctx, node, "d", Ingest{Events: []contract.IncomingEvent{{EventID: "idle", Type: "status", Data: map[string]any{"status": "idle"}}}}, now)
				if err != nil {
					t.Fatal(err)
				}
				ack(cmd, true)
				if s := state(); s.residentWake != nil || s.Status != "idle" || s.Hibernated {
					t.Fatal("retry not cleared")
				}
				for range 2 {
					if _, err = r.DeliverInbox(ctx, "d", []string{head}, now, nil, nil); err != nil {
						t.Fatal(err)
					}
				}
				var count int
				if err = r.pool.QueryRow(ctx, "SELECT count(*) FROM aib_cp_commands WHERE session_id='d' AND kind='message'").Scan(&count); err != nil || count != 1 {
					t.Fatal("message count", count, err)
				}
			case "exhaust":
				enqueue("second")
				ack(wake(true), false)
				now = now.Add(59 * time.Second)
				wake(false)
				now = now.Add(time.Second)
				ack(wake(true), false)
				now = now.Add(time.Hour)
				if enqueue("receipt") != head {
					t.Fatal("receipt changed")
				}
				wake(false)
				var n int
				if err := r.pool.QueryRow(ctx, `SELECT count(*) FROM aib_cp_session_message_outbox WHERE session_id='d' AND payload->>'kind'='session.failed' AND payload#>>'{fault,category}'=$1`, ResidentWakeTimeout).Scan(&n); err != nil || n != 1 {
					t.Fatal("failure escalation", n, err)
				}
				enqueue("fresh")
				if es, err := r.Inbox(ctx, "d", 10); err != nil || len(es) != 3 {
					t.Fatal("pending messages", len(es), err)
				}
				ack(wake(true), true)
			case "close", "interrupt":
				if _, _, _, err := r.RequestCommand(ctx, "u", "d", tc, nil, now); err != nil {
					t.Fatal(err)
				}
				wake(false)
				if !terminal(state().Status) {
					t.Fatal("stop not respected")
				}
			case "paused":
				exec(`UPDATE aib_cp_resident_agents SET record=record||'{"enabled":false}'::jsonb`)
				wake(false)
			case "superseded":
				exec("UPDATE aib_cp_resident_agents SET epoch=2")
				wake(false)
			case "late-stop":
				late = true
				wake(false)
			case "authorization":
				denied = true
				wake(false)
				if !terminal(state().Status) {
					t.Fatal("denied retry still armed")
				}
			}
		})
	}
}
