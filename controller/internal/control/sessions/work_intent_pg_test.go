package sessions

import (
	"context"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/contract"
)

func TestPendingRecoveryPG(t *testing.T) {
	ctx, now := t.Context(), time.Now().UTC()
	r := New(casePool(t), nil)
	old := Instance{MachineID: "machine", InstanceID: "old"}
	current := Instance{MachineID: "machine", InstanceID: "new"}
	if _, err := r.pool.Exec(ctx, `INSERT INTO aib_cp_machines(id,instance_id,record,last_seen)
        VALUES ('machine','new','{"machine":{"capacity":10}}',now());
        INSERT INTO aib_cp_sessions(id,owner_id,machine_id,instance_id,harness_id,status,meta)
        SELECT id,'owner','machine','old','codex','running',
         '{"workIntent":"continue","session":{"nativeSessionId":"thread","capabilities":{"resume":true,"prompt":true}}}'::jsonb
          || jsonb_build_object('turnStarted',id<>'unconfirmed')
        FROM unnest(ARRAY['remove','cancel','denied','unconfirmed','opening','revoked']) id;
        UPDATE aib_cp_sessions SET project_id='departed' WHERE id='revoked'`); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if _, err := r.RetireInstance(ctx, old, now); err != nil {
			t.Fatal(err)
		}
	}
	wake := func(id string) {
		t.Helper()
		_, _, err := r.WakeHibernatedInbox(ctx, id, func(context.Context, Session) (Instance, string, bool, bool, error) {
			return current, "", false, true, nil
		}, now, func(_ context.Context, _ pgx.Tx, in Start) error {
			if id == "opening" {
				return nil
			}
			if id != "denied" {
				t.Fatalf("unexpected workspace authorization for %s", id)
			}
			return contract.NewProblem(403, "ROOT_DENIED", "Access revoked.")
		})
		if err != nil {
			t.Fatal(err)
		}
	}
	for _, id := range []string{"remove", "cancel", "denied", "revoked", "unconfirmed", "opening"} {
		status := "interrupted"
		if id != "unconfirmed" {
			posts, err := r.Inbox(ctx, id, 2)
			if err != nil || len(posts) != 1 || posts[0].Kind != recoveryKind || posts[0].Batchable() {
				t.Fatalf("%s recovery notice: %v %+v", id, err, posts)
			}
			switch id {
			case "remove":
				status = "idle"
				if err := r.RemoveInbox(ctx, "stranger", id, posts[0].ID, now); err == nil {
					t.Fatal("another user removed a recovery")
				}
				if err := r.RemoveInbox(ctx, "owner", id, posts[0].ID, now); err != nil {
					t.Fatal(err)
				}
			case "cancel", "opening":
				status = "idle"
				if id == "opening" {
					wake(id)
					status = "opening"
				}
				cmd, changes, err := r.RequestInterrupt(ctx, "owner", id, "", now)
				if err != nil || cmd.ID != "" || len(changes) == 0 {
					t.Fatalf("cancel %s %v %+v", id, err, cmd)
				}
			}
		}
		wake(id)
		pending, err := r.HasInbox(ctx, id)
		if err != nil || pending {
			t.Fatalf("still pending %s: %v", id, err)
		}
		s, err := readSession(ctx, r.pool, id, false)
		if err != nil || s.recoveryAttempt || s.Status != status || s.WorkIntent != intentStop {
			t.Fatalf("%s status=%s intent=%s armed=%t err=%v", id, s.Status, s.WorkIntent, s.recoveryAttempt, err)
		}
	}
	var opens int
	if err := r.pool.QueryRow(ctx, `SELECT count(*) FROM aib_cp_commands WHERE kind='open'`).Scan(&opens); err != nil || opens != 1 {
		t.Fatalf("opens=%d %v", opens, err)
	}
}

func TestPausedCaseRecoveryPG(t *testing.T) {
	r := budgetFixture(t)
	ctx, now := t.Context(), time.Now()
	_, err := r.pool.Exec(ctx, `
      UPDATE aib_cp_machines SET instance_id='new' WHERE id='m';
      UPDATE test_schedule SET status='paused' WHERE case_id='slow';
      UPDATE aib_cp_sessions SET status='running',work_case_id='slow',meta=
      '{"workIntent":"continue","turnStarted":true,"session":{"nativeSessionId":"thread","capabilities":{"resume":true,"prompt":true}}}' WHERE id='a';
      INSERT INTO aib_cp_session_inbox(session_id,id,record) VALUES('a','user','{"id":"user","source":"web","kind":"message","message":{"text":"follow up"}}')`)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = r.RetireInstance(ctx, Instance{MachineID: "m", InstanceID: "i"}, now); err != nil {
		t.Fatal(err)
	}
	ready := func(expected int) {
		t.Helper()
		items, err := r.ReadyInboxSessions(ctx, 10, now.Add(-time.Minute), now.Add(time.Minute))
		if err != nil || len(items) != expected {
			t.Fatalf("ready=%v want count %d, err=%v", items, expected, err)
		}
	}
	ready(0)
	entries, err := r.Inbox(ctx, "a", 2)
	if err != nil || len(entries) != 2 || entries[0].Kind != recoveryKind || entries[1].ID != "user" {
		t.Fatalf("recovery lost priority: %v %+v", err, entries)
	}
	if _, err = r.pool.Exec(ctx, `UPDATE test_schedule SET status='active' WHERE case_id='slow'`); err != nil {
		t.Fatal(err)
	}
	ready(1)
	if err := pgx.BeginFunc(ctx, r.pool, func(tx pgx.Tx) error { return r.ClearWorkInboxTx(ctx, tx, "slow") }); err != nil {
		t.Fatal(err)
	}
	s, err := readSession(ctx, r.pool, "a", false)
	if err != nil || s.recoveryAttempt || !s.Hibernated || s.WorkIntent != intentStop {
		t.Fatalf("case cancellation did not disarm the wake: %v %+v", err, s)
	}
	ready(1)
	entries, err = r.Inbox(ctx, "a", 2)
	if err != nil || len(entries) != 1 || entries[0].ID != "user" {
		t.Fatalf("lost user message: %v %+v", err, entries)
	}
}

func TestPendingUpdateBehindFullPagePG(t *testing.T) {
	ctx, now := t.Context(), time.Now()
	r := budgetFixture(t)
	node := Node{Instance: Instance{MachineID: "m", InstanceID: "i"}, Token: "token"}
	if _, err := r.pool.Exec(ctx, `UPDATE aib_cp_machines SET token_hash=$1 WHERE id='m'`, digest([]byte(node.Token))); err != nil {
		t.Fatal(err)
	}
	_, err := r.pool.Exec(ctx, `
       INSERT INTO aib_cp_sessions(id,owner_id,machine_id,instance_id,harness_id,status,meta)
        SELECT 'run-'||n,'u','m','i','codex','running','{"turnStarted":true}' FROM generate_series(1,256) n;
       INSERT INTO aib_cp_commands(id,machine_id,session_id,instance_id,kind,session_epoch,record,updated_at)
        SELECT 'prompt-'||n,'m','run-'||n,'i','message',1,'{"command":{"type":"message"}}',now() FROM generate_series(1,256) n;
       INSERT INTO aib_cp_commands(id,machine_id,session_id,instance_id,kind,session_epoch,record,updated_at)
        VALUES ('update','m','','i','self_update',0,'{"command":{"id":"update","type":"self_update"}}',now())`)
	if err != nil {
		t.Fatal(err)
	}
	pending, err := r.Pending(ctx, node, 256, now)
	if err != nil || len(pending) != 256 || pending[0].ID != "update" {
		t.Fatalf("update blocked behind unacknowledged work: commands=%d error=%v", len(pending), err)
	}
}
