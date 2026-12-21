package app

import (
	"context"
	"errors"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/control/fleet"
	"github.com/yttydcs/forkself/controller/internal/control/sessions"
	"github.com/yttydcs/forkself/controller/internal/pgutil"
)

func TestAccountFailureHoldsInboxUntilOwnerContinues(t *testing.T) {
	ctx := t.Context()
	a, owner, node, base, token, _, open := setupWorkProject(t)
	_, sender := open("Sender")
	id, secret := open("Collector")
	a.cancel()
	a.workers.Wait()
	route := "/api/v1/sessions/" + id
	send := func(text string) string {
		t.Helper()
		return owner.account(route+"/messages", text, 202)["commandId"].(string)
	}
	events := func(raw string) {
		t.Helper()
		node.request("POST", base+"/sessions/"+id+"/events", `{"events":[`+raw+`]}`, token, "", 200)
	}
	ack := func(commandID, raw string) {
		t.Helper()
		node.request("POST", base+"/commands/"+commandID+"/result", raw, token, "", 200)
	}
	current := func() sessions.Session {
		t.Helper()
		session, err := a.control.Sessions.Runtime(ctx, secret)
		require(t, err)
		return session
	}
	command := send(`{"text":"collect"}`)
	events(`{"eventId":"native","type":"native_session","data":{"nativeSessionId":"original"}},
	{"eventId":"start","type":"status","data":{"status":"running"}},
	{"eventId":"progress","type":"assistant_message","text":"research started"}`)
	ack(command, `{"ok":false,"error":"429","accountFailure":{"kind":"quota_exhausted","message":"Credits exhausted","turnHadProgress":true}}`)
	before := current()
	if before.Status != "running" || before.AccountFailureHold {
		t.Fatal("failed ACK must await the failover decision")
	}
	if repaired, err := a.repairHandledAccountFailure(ctx, command, time.Now()); err != nil || repaired {
		t.Fatal("repair consumed an undecided failure", err)
	}
	require(t, a.reconcileAccountFailures(ctx, Config{Now: time.Now}))
	held := current()
	if !held.AccountFailureHold || held.Status != "idle" || held.LastSeq != before.LastSeq+2 || held.LastResultSeq != held.LastSeq-1 ||
		held.NativeSessionID != "original" || !strings.Contains(held.Error, "配额") || held.ExecutionEpoch != before.ExecutionEpoch {
		t.Fatal("account failure did not preserve an idle, paused conversation", held.Status, held.Error)
	}
	if repaired, err := a.repairHandledAccountFailure(ctx, command, time.Now()); err != nil || repaired {
		t.Fatal("duplicate settlement", err)
	}
	var failed, completed int
	require(t, a.state.QueryRow(ctx, `SELECT count(*) FILTER (WHERE payload->>'kind'='session.failed'),
	count(*) FILTER (WHERE payload->>'kind'='session.turn.completed') FROM aib_cp_session_message_outbox WHERE session_id=$1`, id).Scan(&failed, &completed))
	if failed != 1 || completed != 0 {
		t.Fatalf("outbox failure/completion counts %d/%d", failed, completed)
	}
	_, result := node.request("POST", "/api/v1/runtime/sessions/"+id+"/send", `{"message":"new runtime work"}`, sender, "52fcc186-a168-40e2-8b08-000000006412", 202)
	runtimeID := result["envelopeId"].(string)
	require(t, pgutil.WithTransaction(ctx, a.state, func(ctx context.Context, tx pgx.Tx) error {
		_, _, err := a.control.Sessions.EnqueueInboxTx(ctx, tx, id, "timer-1", sessions.InboxEntry{Kind: "message", Source: "timer", Text: "scheduled"}, time.Now())
		return err
	}))
	from, through := fleet.OnlineWindow(time.Now())
	ids, err := a.control.Sessions.ReadyInboxSessions(ctx, 10, from, through)
	require(t, err)
	if slices.Contains(ids, id) {
		t.Fatal("paused session was scheduled")
	}
	changes, err := a.control.Sessions.DeliverInbox(ctx, id, []string{runtimeID}, time.Now(), nil, nil)
	require(t, err)
	if len(changes) != 0 || !current().AccountFailureHold {
		t.Fatal("runtime or timer resumed the session")
	}
	// Command-level admission must enforce the same hold even if an automatic
	// caller bypasses the inbox worker's advisory candidate read.
	_, _, err = a.control.Sessions.RequestMessage(ctx, held.OwnerID, id, sessions.PreparedMessage{
		Text: "automatic", Payload: map[string]any{"text": "automatic"},
	}, time.Now())
	if err == nil || !current().AccountFailureHold {
		t.Fatal("automatic message bypassed account hold")
	}
	queued := owner.account(route+"/messages", `{"text":"resume after refill"}`, 202)
	pending, err := a.control.Sessions.Inbox(ctx, id, 10)
	require(t, err)
	if len(pending) != 3 || pending[0].ID != queued["envelopeId"] || !pending[0].ResumeAfterAccountFailure || current().AccountFailureHold {
		t.Fatal("owner did not take priority")
	}
	_, err = a.control.Sessions.DeliverInbox(ctx, id, []string{pending[0].ID, pending[1].ID, pending[2].ID}, time.Now(),
		func(_ context.Context, _ sessions.Session, e sessions.InboxEntry, _ time.Time) (sessions.PreparedMessage, error) {
			return sessions.PreparedMessage{Text: e.Text, Payload: map[string]any{"text": e.Text}}, nil
		}, nil)
	require(t, err)
	resumed := waitNodeCommand(t, node, base, token, "message")
	if resumed["payload"].(map[string]any)["text"] != "resume after refill" || current().Status != "running" {
		t.Fatal("replayed or combined work instead of owner's turn")
	}
	if repaired, err := a.repairHandledAccountFailure(ctx, command, time.Now()); err != nil || repaired {
		t.Fatal("stale failure ended a later turn", err)
	}
}

func TestAccountFailureInterruptOrdering(t *testing.T) {
	a, owner, node, base, token, _, open := setupWorkProject(t)
	// Keep the real command and event endpoints, but control which
	// transaction wins the race with the failover worker.
	a.cancel()
	a.workers.Wait()
	for _, test := range []struct {
		name                       string
		ackFirst, queue, succeeded bool
		steer, newerTurn           bool
	}{
		{name: "interrupt rejected first", ackFirst: true, queue: true},
		{name: "reconcile first with inbox", queue: true},
		{name: "reconcile first without inbox"},
		{name: "second control still pending", steer: true},
		{name: "newer turn", newerTurn: true},
		{name: "successful interrupt", succeeded: true},
	} {
		t.Run(test.name, func(t *testing.T) {
			ctx := t.Context()
			id, secret := open(test.name)
			route := "/api/v1/sessions/" + id
			ack := func(commandID, raw string) {
				t.Helper()
				node.request("POST", base+"/commands/"+commandID+"/result", raw, token, "", 200)
			}
			defer func() {
				cmd := owner.account(route+"/close", `{}`, 202)["commandId"].(string)
				ack(cmd, `{"ok":true}`)
			}()
			reconcile := func() {
				t.Helper()
				require(t, a.reconcileAccountFailures(ctx, Config{Now: time.Now}))
			}
			command := owner.account(route+"/messages", `{"text":"collect"}`, 202)["commandId"].(string)
			node.request("POST", base+"/sessions/"+id+"/events", `{"events":[
				{"eventId":"native","type":"native_session","data":{"nativeSessionId":"original"}},
				{"eventId":"start","type":"status","data":{"status":"running"}},
				{"eventId":"progress","type":"assistant_message","text":"research started"}]}`, token, "", 200)
			var queued string
			if test.queue {
				queued = owner.account(route+"/messages", `{"text":"next","queueIfBusy":true}`, 202)["envelopeId"].(string)
			}
			ack(command, `{"ok":false,"error":"429","accountFailure":{"kind":"quota_exhausted","message":"Credits exhausted","turnHadProgress":true}}`)
			interrupt := owner.account(route+"/interrupt", `{}`, 202)["commandId"].(string)
			if !test.ackFirst {
				reconcile()
			}
			before, err := a.control.Sessions.Runtime(ctx, secret)
			require(t, err)
			if before.Status != "running" || before.AccountFailureHold {
				t.Fatal("settled before the interrupt result")
			}
			var steer sessions.Command
			if test.steer {
				_, steer, _, err = a.control.Sessions.RequestCommand(ctx, before.OwnerID, id, "steer", map[string]any{"text": "follow up"}, time.Now())
				require(t, err)
			}
			if test.newerTurn {
				node.request("POST", base+"/sessions/"+id+"/events", `{"events":[{"eventId":"done","type":"status","data":{"status":"idle"}}]}`, token, "", 200)
				owner.account(route+"/messages", `{"text":"next turn"}`, 202)
				before, err = a.control.Sessions.Runtime(ctx, secret)
				require(t, err)
			}
			result := `{"ok":false,"error":"Harness has no active turn to interrupt"}`
			if test.succeeded {
				result = `{"ok":true}`
			}
			ack(interrupt, result)
			ack(interrupt, result)
			if test.steer {
				pending, err := a.control.Sessions.Runtime(ctx, secret)
				require(t, err)
				if pending.Status != "running" || pending.AccountFailureHold {
					t.Fatal("settled with a steer still pending")
				}
				ack(steer.ID, `{"ok":false,"error":"No active turn"}`)
			}
			reconcile()
			reconcile()
			after, err := a.control.Sessions.Runtime(ctx, secret)
			require(t, err)
			if test.succeeded || test.newerTurn {
				if after.Status != "running" || after.AccountFailureHold || after.LastSeq != before.LastSeq {
					t.Fatal("account failure overwrote a successful interrupt or a newer turn")
				}
				return
			}
			if after.Status != "idle" || !after.AccountFailureHold || after.LastSeq != before.LastSeq+2 {
				t.Fatalf("status=%s held=%t events added=%d", after.Status, after.AccountFailureHold, after.LastSeq-before.LastSeq)
			}
			inbox, err := a.control.Sessions.Inbox(ctx, id, 10)
			require(t, err)
			if test.queue && (len(inbox) != 1 || inbox[0].ID != queued) || !test.queue && len(inbox) != 0 {
				t.Fatal("settlement changed pending input")
			}
			var slots, failures, completions, replays int
			require(t, a.state.QueryRow(ctx, `SELECT
				(SELECT count(*) FROM aib_cp_session_slots WHERE id=$1),
				count(*) FILTER (WHERE payload->>'kind'='session.failed'),
				count(*) FILTER (WHERE payload->>'kind'='session.turn.completed'),
				(SELECT count(*) FROM aib_cp_commands WHERE session_id=$1 AND kind='message' AND id<>$2)
				FROM aib_cp_session_message_outbox WHERE session_id=$1`, id, command).Scan(&slots, &failures, &completions, &replays))
			if slots != 0 || failures != 1 || completions != 0 || replays != 0 {
				t.Fatalf("slots=%d failures=%d completions=%d replays=%d", slots, failures, completions, replays)
			}
		})
	}
}

// Simulate the previous worker's handled=true receipt and a subsequent failed
// interrupt. Only the explicitly selected, still-current failure is repairable.
func TestAccountFailureRepairGuards(t *testing.T) {
	ctx := t.Context()
	a, owner, node, base, token, _, open := setupWorkProject(t)
	id, secret := open("Collector")
	a.cancel()
	a.workers.Wait()
	route := "/api/v1/sessions/" + id
	command := owner.account(route+"/messages", `{"text":"check"}`, 202)["commandId"].(string)
	node.request("POST", base+"/sessions/"+id+"/events", `{"events":[{"eventId":"start","type":"status","data":{"status":"running"}}]}`, token, "", 200)
	node.request("POST", base+"/commands/"+command+"/result", `{"ok":false,"error":"401","accountFailure":{"kind":"auth_required","message":"login required"}}`, token, "", 200)
	_, err := a.state.Exec(ctx, `UPDATE aib_cp_account_failures SET handled=true WHERE command_id=$1`, command)
	require(t, err)
	const interrupt = `INSERT INTO aib_cp_commands (id,machine_id,session_id,instance_id,kind,session_epoch,record,result,updated_at)
	SELECT 'failed_interrupt',machine_id,session_id,instance_id,'interrupt',session_epoch,'{}','{"ok":false}',now() FROM aib_cp_commands WHERE id=$1`
	_, err = a.state.Exec(ctx, interrupt, command)
	require(t, err)
	for name, sql := range map[string]string{
		"execution epoch":       `UPDATE aib_cp_sessions SET execution_epoch=execution_epoch+1 WHERE id=$1`,
		"instance":              `UPDATE aib_cp_sessions SET instance_id='replaced' WHERE id=$1`,
		"replaced machine":      `UPDATE aib_cp_machines SET instance_id='replaced' WHERE id=(SELECT machine_id FROM aib_cp_sessions WHERE id=$1)`,
		"successful interrupt":  `UPDATE aib_cp_commands SET result='{"ok":true}' WHERE session_id=$1 AND id='failed_interrupt'`,
		"waiting permission":    `UPDATE aib_cp_sessions SET status='waiting_permission' WHERE id=$1`,
		"unresolved permission": `INSERT INTO aib_cp_session_permissions VALUES($1,'pending','{}')`,
		"pending switch": `INSERT INTO aib_cp_session_account_switches(operation_id,session_id,machine_id,instance_id,execution_epoch,status,resume_payload,updated_at)
			SELECT 'switch',id,machine_id,instance_id,execution_epoch,'pending','{}',now() FROM aib_cp_sessions WHERE id=$1`,
		"newer turn": `UPDATE aib_cp_commands SET kind='message' WHERE session_id=$1 AND id='failed_interrupt'`,
		"closed":     `UPDATE aib_cp_sessions SET status='closed' WHERE id=$1`,
	} {
		t.Run(name, func(t *testing.T) {
			rollback := errors.New("rollback guard")
			err := pgutil.WithTransaction(ctx, a.state, func(ctx context.Context, tx pgx.Tx) error {
				if _, err := tx.Exec(ctx, sql, id); err != nil {
					return err
				}
				repaired, err := a.repairHandledAccountFailure(ctx, command, time.Now())
				if err != nil {
					return err
				}
				if repaired {
					return errors.New("stale repair changed the conversation")
				}
				return rollback
			})
			if !errors.Is(err, rollback) {
				t.Fatal(err)
			}
		})
	}
	repaired, err := a.repairHandledAccountFailure(ctx, command, time.Now())
	require(t, err)
	s, err := a.control.Sessions.Runtime(ctx, secret)
	require(t, err)
	if !repaired || s.Status != "idle" || !s.AccountFailureHold || !strings.Contains(s.Error, "认证") {
		t.Fatal("historical auth failure was not safely held")
	}
}
