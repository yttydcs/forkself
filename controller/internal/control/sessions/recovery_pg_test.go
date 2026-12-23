package sessions

import (
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/contract"
)

func TestRestartReportsPG(t *testing.T) {
	ctx := t.Context()
	now := time.Now().UTC()
	r := New(casePool(t), nil)
	node := Node{Instance: Instance{MachineID: "machine", InstanceID: "old"}, Token: "token"}
	if _, err := r.pool.Exec(ctx, `INSERT INTO aib_cp_machines(id,instance_id,token_hash,record,last_seen)
		VALUES('machine','old',$1,'{"machine":{"capacity":10}}',now())`, digest([]byte(node.Token))); err != nil {
		t.Fatal(err)
	}
	if _, err := r.pool.Exec(ctx, `INSERT INTO aib_cp_sessions(id,owner_id,machine_id,instance_id,harness_id,status,meta)
		SELECT id,'owner','machine','old','codex',CASE WHEN id='busy' THEN 'running' ELSE 'idle' END,
		'{"session":{"nativeSessionId":"thread","capabilities":{"resume":true}}}'::jsonb
		FROM unnest(ARRAY['legacy','restart','crash','busy']) id`); err != nil {
		t.Fatal(err)
	}
	report := func(key string) contract.IncomingEvent {
		return contract.IncomingEvent{EventID: key, Type: "status", Data: map[string]any{"status": "interrupted"}}
	}
	appendEvent := func(id string, e contract.IncomingEvent) AppendResult {
		t.Helper()
		result, err := r.Append(ctx, node, id, Ingest{Events: []contract.IncomingEvent{e}}, now)
		if err != nil {
			t.Fatal(err)
		}
		return result
	}
	check := func(id, status string, asleep bool, seq int64) Session {
		t.Helper()
		s, err := readSession(ctx, r.pool, id, false)
		if err != nil || s.Status != status || s.Hibernated != asleep || s.LastSeq != seq {
			t.Fatalf("%s status=%q hibernated=%v seq=%d, err=%v", id, s.Status, s.Hibernated, s.LastSeq, err)
		}
		return s
	}
	rotate := func(next string) {
		t.Helper()
		if _, err := r.pool.Exec(ctx, `UPDATE aib_cp_machines SET instance_id=$1 WHERE id='machine'`, next); err != nil {
			t.Fatal(err)
		}
		if _, err := r.RetireInstance(ctx, node.Instance, now); err != nil {
			t.Fatal(err)
		}
		node.InstanceID = next
	}

	// Startup can flush either Node version's outbox before its first heartbeat.
	legacy := report("legacy_event")
	restart := report("restart_event")
	restart.Data["reason"] = "node_restarted"
	for id, e := range map[string]contract.IncomingEvent{"legacy": legacy, "restart": restart} {
		for range 2 {
			if result := appendEvent(id, e); result.LastSeq != 0 || len(result.Changes) != 0 {
				t.Fatalf("%s restart changed idle session: %+v", id, result)
			}
		}
		check(id, "idle", false, 0)
		e.Text = "different payload"
		if _, err := r.Append(ctx, node, id, Ingest{Events: []contract.IncomingEvent{e}}, now); err == nil {
			t.Fatal("accepted a conflicting restart receipt")
		}
	}
	crash := report("legacy_crash")
	crash.CreatedAt = now.Format(time.RFC3339Nano)
	appendEvent("crash", crash)
	check("crash", "interrupted", false, 1)
	appendEvent("busy", legacy)
	check("busy", "interrupted", false, 1)
	old := node
	rotate("current")
	s := check("legacy", "idle", true, 0)
	check("restart", "idle", true, 0)
	if _, err := r.Append(ctx, old, s.ID, Ingest{Events: []contract.IncomingEvent{legacy}}, now); err == nil {
		t.Fatal("retired Node was allowed to replay events")
	}

	// A delayed first report may also reach the Controller after a user resumes.
	if err := pgx.BeginFunc(ctx, r.pool, func(tx pgx.Tx) error {
		_, _, err := r.ResumeTx(ctx, tx, Resume{SessionID: s.ID, OwnerID: s.OwnerID, ExpectedEpoch: s.ExecutionEpoch, Target: node.Instance}, now)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	appendEvent(s.ID, restart)
	check(s.ID, "opening", false, 0)
	appendEvent(s.ID, contract.IncomingEvent{EventID: "running", Type: "status", Data: map[string]any{"status": "running"}})
	appendEvent(s.ID, report("delayed"))
	check(s.ID, "running", false, 1)
	var notifications int
	if err := r.pool.QueryRow(ctx, `SELECT count(*) FROM aib_cp_session_message_outbox WHERE session_id IN ('legacy','restart')`).Scan(&notifications); err != nil || notifications != 0 {
		t.Fatal("spurious idle restart notification", notifications, err)
	}
	// A subsequent real restart still interrupts the active turn exactly once.
	rotate("next")
	check(s.ID, "interrupted", false, 2)
	if err := r.pool.QueryRow(ctx, `SELECT count(*) FROM aib_cp_session_message_outbox
		WHERE session_id=$1 AND payload->>'kind'='session.turn.interrupted'`, s.ID).Scan(&notifications); err != nil || notifications != 1 {
		t.Fatal("missing or duplicate turn interruption", notifications, err)
	}
}
