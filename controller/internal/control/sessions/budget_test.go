package sessions

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
)

func budgetFixture(t *testing.T) *Repository {
	t.Helper()
	pool := casePool(t)
	_, err := pool.Exec(t.Context(), `
 INSERT INTO aib_cp_projects(id,owner_id,created_at,record) VALUES('p','u',now(),'{}');
 INSERT INTO aib_cp_project_members VALUES ('p','u','owner',now()),('p','v','editor',now());
 INSERT INTO aib_cp_machines(id,instance_id,token_hash,record,last_seen)
 SELECT m,'i',m,'{"machine":{"capacity":10}}',now() FROM unnest(ARRAY['m','n']) m;
 INSERT INTO aib_cp_sessions(id,owner_id,project_id,machine_id,instance_id,harness_id,status,meta)
 VALUES('a','u','p','m','i','codex','idle','{}'),('b','u','p','n','i','codex','idle','{}'),
 ('c','v','p','m','i','codex','idle','{}'),('d','u','','n','i','codex','idle','{}');
 INSERT INTO aib_cp_account_bindings(id,machine_id,harness_id,account_id,record)
 VALUES ('one','m','codex','shared','{}'),('two','n','codex','shared','{}');
 CREATE TABLE test_schedule(case_id text,project_id text,session_id text,priority text,max_sessions integer,status text);
 CREATE OR REPLACE VIEW aib_cp_work_schedule AS SELECT * FROM test_schedule;
 INSERT INTO test_schedule VALUES ('slow','p','a','P3',2,'active'),
 ('urgent','p','b','P0',1,'active'),('urgent','p','c','P0',1,'active');`)
	if err != nil {
		t.Fatal(err)
	}
	return New(pool, nil)
}

func configureBudget(t *testing.T, r *Repository, project string, b Budget) {
	t.Helper()
	ctx := t.Context()
	if err := pgx.BeginFunc(ctx, r.pool, func(tx pgx.Tx) error { return r.SetBudgetTx(ctx, tx, "u", project, b) }); err != nil {
		t.Fatal(err)
	}
}

func TestDefaultSessionBudgetsPG(t *testing.T) {
	ctx := t.Context()
	r := budgetFixture(t)
	checkState := func(user, project Limit) {
		t.Helper()
		state, err := r.Budget(ctx, "u", "p")
		if err != nil || state.User != user || state.Project != project {
			t.Fatalf("got %+v, want user %+v and project %+v: %v", state, user, project, err)
		}
	}
	checkState(Limit{}, Limit{})
	_, err := r.pool.Exec(ctx, `INSERT INTO aib_cp_sessions(id,owner_id,project_id,machine_id,instance_id,harness_id,status,meta)
 SELECT 'more'||i,'u','p','m','i','codex','running','{}' FROM generate_series(1,30) i`)
	if err != nil {
		t.Fatal(err)
	}
	send := func(id string) error {
		_, _, err := r.RequestMessage(ctx, "u", id, PreparedMessage{Text: "run", Payload: map[string]any{"text": "run"}}, time.Now())
		return err
	}
	if err = send("a"); err != nil {
		t.Fatalf("unconfigured scopes blocked a new turn: %v", err)
	}
	checkState(Limit{Running: 31}, Limit{Running: 31})
	limited := Budget{MaxSessions: 31}
	configureBudget(t, r, "p", limited)
	if err = send("b"); !budgetBlocked(err) {
		t.Fatalf("explicit project cap ignored: %v", err)
	}
	configureBudget(t, r, "p", Budget{})
	configureBudget(t, r, "", limited)
	if err = send("b"); !budgetBlocked(err) {
		t.Fatalf("explicit personal cap ignored: %v", err)
	}
	checkState(Limit{Budget: limited, Configured: true, Running: 31}, Limit{Configured: true, Running: 31})
	configureBudget(t, r, "", Budget{})
	if err = send("b"); err != nil {
		t.Fatalf("explicit zero blocked a new turn: %v", err)
	}
	checkState(Limit{Configured: true, Running: 32}, Limit{Configured: true, Running: 32})
	configureBudget(t, r, "", Budget{MaxSessions: 1, MaxPerAccount: 1})
	if err := pgx.BeginFunc(ctx, r.pool, func(tx pgx.Tx) error {
		if err := r.ResetBudgetTx(ctx, tx, "u", ""); err != nil {
			return err
		}
		return r.ResetBudgetTx(ctx, tx, "u", "p")
	}); err != nil {
		t.Fatal(err)
	}
	checkState(Limit{Running: 32}, Limit{Running: 32})
	if err = send("d"); err != nil {
		t.Fatalf("reset left a personal or account cap: %v", err)
	}
}

func TestConcurrentAdmissionPG(t *testing.T) {
	ctx := t.Context()
	for _, tc := range []struct {
		name, project, second string
		b                     Budget
	}{
		{"same user across projects", "", "d", Budget{MaxSessions: 1}},
		{"shared project across users", "p", "c", Budget{MaxSessions: 1}},
		{"same account across machines", "p", "b", Budget{MaxPerAccount: 1}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			r := budgetFixture(t)
			configureBudget(t, r, tc.project, tc.b)
			errors := make(chan error, 2)
			for _, id := range []string{"a", tc.second} {
				go func() {
					owner := "u"
					if id == "c" {
						owner = "v"
					}
					_, _, err := r.RequestMessage(ctx, owner, id, PreparedMessage{Text: "run", Payload: map[string]any{"text": "run"}}, time.Now())
					errors <- err
				}()
			}
			first, second := <-errors, <-errors
			if !(first == nil && budgetBlocked(second) || second == nil && budgetBlocked(first)) {
				t.Fatalf("concurrent results: %v, %v", first, second)
			}
			var n int
			if err := r.pool.QueryRow(ctx, "SELECT count(*) FROM aib_cp_commands").Scan(&n); err != nil || n != 1 {
				t.Fatal(n, err)
			}
		})
	}
}

func TestInboxBudgetPG(t *testing.T) {
	ctx := t.Context()
	r := budgetFixture(t)
	configureBudget(t, r, "p", Budget{MaxSessions: 2, ForegroundReserve: 1})
	enqueue := func(id, work string) string {
		t.Helper()
		var e InboxEntry
		err := pgx.BeginFunc(ctx, r.pool, func(tx pgx.Tx) error {
			attrs, err := json.Marshal(map[string]string{"workCaseId": work})
			if err != nil {
				return err
			}
			e, _, err = r.EnqueueInboxTx(ctx, tx, id, id+work, InboxEntry{Source: "work_case", Text: "review", Attributes: attrs}, time.Now())
			return err
		})
		if err != nil {
			t.Fatal(err)
		}
		return e.ID
	}
	deliver := func(id, envelope string) {
		t.Helper()
		if _, err := r.DeliverInbox(ctx, id, []string{envelope}, time.Now(), nil, nil); err != nil {
			t.Fatal(err)
		}
	}
	ready := func(want ...string) {
		t.Helper()
		now := time.Now()
		ids, err := r.ReadyInboxSessions(ctx, 10, now.Add(-time.Minute), now.Add(time.Minute))
		if err != nil || !slices.Equal(ids, want) {
			t.Fatalf("ready %v, want %v: %v", ids, want, err)
		}
	}
	low, high := enqueue("a", "slow"), enqueue("b", "urgent")
	enqueue("c", "urgent")
	ready("b", "c", "a")
	if _, err := r.pool.Exec(ctx, `UPDATE aib_cp_session_inbox SET queued_at=now()-interval '16 minutes' WHERE session_id='a'`); err != nil {
		t.Fatal(err)
	}
	ready("a", "b", "c")
	if _, err := r.pool.Exec(ctx, `UPDATE aib_cp_session_inbox SET queued_at=now() WHERE session_id='a'`); err != nil {
		t.Fatal(err)
	}
	deliver("b", high)
	ready()
	deliver("a", low)
	stats, err := r.CaseStats(ctx, "p")
	if err != nil || stats["urgent"] != (CaseUsage{1, 1, "CASE_LIMIT"}) || stats["slow"] != (CaseUsage{0, 1, "FOREGROUND_RESERVED"}) {
		t.Fatal(stats, err)
	}
	// A new foreground turn can still use the reserved slot.
	if _, _, err := r.RequestMessage(ctx, "u", "a", PreparedMessage{Text: "now", Payload: map[string]any{"text": "now"}}, time.Now()); err != nil {
		t.Fatal(err)
	}
	configureBudget(t, r, "p", Budget{MaxSessions: 1})
	b, err := r.Budget(ctx, "u", "p")
	if err != nil || b.Project.Running != 2 || b.Project.Queued != 2 || b.User.Queued != 1 {
		t.Fatal(b, err)
	}
	_, err = r.pool.Exec(ctx, `UPDATE aib_cp_sessions SET status='idle',meta='{"hibernated":true}' WHERE id='b';
 UPDATE aib_cp_sessions SET status='waiting_permission' WHERE id='a';
 INSERT INTO aib_cp_session_permissions VALUES('a','request','{}')`)
	if err != nil {
		t.Fatal(err)
	}
	ready("c")
	if _, err = r.pool.Exec(ctx, `UPDATE test_schedule SET status='paused' WHERE case_id='urgent'`); err != nil {
		t.Fatal(err)
	}
	ready()
	if _, err = r.pool.Exec(ctx, `UPDATE test_schedule SET status='active' WHERE case_id='urgent'`); err != nil {
		t.Fatal(err)
	}
	ready("c")
	if err := pgx.BeginFunc(ctx, r.pool, func(tx pgx.Tx) error {
		_, _, err := r.EnqueueInboxTx(ctx, tx, "c", "user", InboxEntry{Source: "web", Text: "keep", Attributes: json.RawMessage(`{"workCaseId":"urgent"}`)}, time.Now())
		if err != nil {
			return err
		}
		return r.ClearWorkInboxTx(ctx, tx, "urgent")
	}); err != nil {
		t.Fatal(err)
	}
	entries, err := r.Inbox(ctx, "c", 10)
	if err != nil || len(entries) != 1 || entries[0].Text != "keep" {
		t.Fatal(entries, err)
	}
	var kept int
	if err := r.pool.QueryRow(ctx, `SELECT count(*) FROM aib_cp_session_inbox WHERE record->>'source'='work_case'`).Scan(&kept); err != nil || kept != 2 {
		t.Fatal(kept, err)
	}
}

func TestWorkInboxAttributionPG(t *testing.T) {
	ctx := t.Context()
	r := budgetFixture(t)
	const prompt = "项目 Case fake 有新的协作待办。请执行 forkself case work fake"
	enqueue := func(session, source string) string {
		t.Helper()
		var entry InboxEntry
		err := pgx.BeginFunc(ctx, r.pool, func(tx pgx.Tx) error {
			var err error
			entry, _, err = r.EnqueueInboxTx(ctx, tx, session, "receipt", InboxEntry{
				Kind: "message", Source: source, Text: prompt,
				Attributes: json.RawMessage(`{"workCaseId":"urgent","workSeq":2,"noticeKind":"task_assigned","private":"hidden"}`),
			}, time.Now())
			return err
		})
		if err != nil {
			t.Fatal(err)
		}
		return entry.ID
	}
	deliver := func(session, id string) {
		t.Helper()
		if _, err := r.DeliverInbox(ctx, session, []string{id}, time.Now(), nil, nil); err != nil {
			t.Fatal(err)
		}
	}
	first, waiting := enqueue("b", "work_case"), enqueue("c", "work_case")
	deliver("b", first)
	deliver("b", first)
	deliver("c", waiting)
	deliver("a", enqueue("a", "web"))
	var ok bool
	err := r.pool.QueryRow(ctx, `SELECT
 (SELECT count(*) FROM aib_cp_session_events)=1 AND
 EXISTS(SELECT FROM aib_cp_session_events WHERE session_id='b' AND event_json->>'type'='user_message'
   AND event_json->>'text'=$1 AND event_json->'data'=jsonb_build_object(
      'source','work_case','workCaseId','urgent','envelopeId',$2::text,'noticeKind','task_assigned')) AND
 (SELECT count(*) FROM aib_cp_commands WHERE kind='message')=2 AND
 EXISTS(SELECT FROM aib_cp_commands WHERE session_id='b' AND record#>'{command,payload}'=
   jsonb_build_object('text',$1::text,'controllerMessage',true)) AND
 EXISTS(SELECT FROM aib_cp_commands WHERE session_id='a' AND record#>'{command,payload}'=
   jsonb_build_object('text',$1::text)) AND
 EXISTS(SELECT FROM aib_cp_session_inbox WHERE id=$3 AND command_id IS NULL)`, prompt, first, waiting).Scan(&ok)
	if err != nil || !ok {
		t.Fatalf("wrong Case attribution, duplicated message or premature delivery: %v", err)
	}
}

func TestBudgetOpenRollbackPG(t *testing.T) {
	ctx := t.Context()
	r := budgetFixture(t)
	configureBudget(t, r, "", Budget{MaxSessions: 1})
	if _, err := r.pool.Exec(ctx, "UPDATE aib_cp_sessions SET status='running' WHERE id='a'"); err != nil {
		t.Fatal(err)
	}
	err := pgx.BeginFunc(ctx, r.pool, func(tx pgx.Tx) error {
		_, _, err := r.StartTx(ctx, tx, Start{ID: "new", MachineID: "n", OwnerID: "u", Target: Instance{"n", "i"}, HarnessID: "codex", OpenPayload: map[string]any{}}, time.Now())
		return err
	})
	if !budgetBlocked(err) {
		t.Fatal(err)
	}
	var exists bool
	if err := r.pool.QueryRow(ctx, "SELECT EXISTS(SELECT FROM aib_cp_sessions WHERE id='new')").Scan(&exists); err != nil || exists {
		t.Fatal(exists, err)
	}
}

func TestDelegatedAdmissionPG(t *testing.T) {
	for _, action := range []string{"resume", "cancel"} {
		t.Run(action, func(t *testing.T) {
			ctx := t.Context()
			r := budgetFixture(t)
			configureBudget(t, r, "p", Budget{MaxSessions: 1})
			if _, err := r.pool.Exec(ctx, "UPDATE aib_cp_sessions SET status='running',work_case_id='urgent',background_turn=true WHERE id='b'"); err != nil {
				t.Fatal(err)
			}
			open := func(tx pgx.Tx) error {
				child, _, err := r.StartTx(ctx, tx, Start{ID: "child", ParentSessionID: "b", MachineID: "m", OwnerID: "u", ProjectID: "p", Target: Instance{"m", "i"}, HarnessID: "codex", OpenPayload: map[string]any{}}, time.Now())
				if err != nil {
					return err
				}
				if child.ActiveWorkCaseID != "urgent" || !child.Hibernated {
					t.Errorf("expected queued delegated Case: %v", child)
				}
				if _, err := tx.Exec(ctx, `INSERT INTO test_schedule VALUES('urgent','p','child','P0',1,'active')`); err != nil {
					return err
				}
				_, _, err = r.EnqueueInboxTx(ctx, tx, "child", "receipt", InboxEntry{Source: "work_case", Text: "review", Attributes: json.RawMessage(`{"workCaseId":"urgent"}`)}, time.Now())
				return err
			}
			if err := pgx.BeginFunc(ctx, r.pool, open); err != nil {
				t.Fatal(err)
			}
			stats, err := r.CaseStats(ctx, "p")
			if err != nil || stats["urgent"] != (CaseUsage{1, 1, "CASE_LIMIT"}) {
				t.Fatal(stats, err)
			}
			var n int
			if err := r.pool.QueryRow(ctx, `SELECT count(*) FROM aib_cp_commands`).Scan(&n); err != nil || n != 0 {
				t.Fatal(n, err)
			}
			if action == "cancel" {
				if err := pgx.BeginFunc(ctx, r.pool, func(tx pgx.Tx) error { return r.ClearWorkInboxTx(ctx, tx, "urgent") }); err != nil {
					t.Fatal(err)
				}
				var status string
				if err := r.pool.QueryRow(ctx, `SELECT status FROM aib_cp_sessions WHERE id='child'`).Scan(&status); err != nil || status != "closed" {
					t.Fatal(status, err)
				}
				return
			}
			if _, err := r.pool.Exec(ctx, "UPDATE aib_cp_sessions SET status='idle' WHERE id='b'"); err != nil {
				t.Fatal(err)
			}
			now := time.Now()
			ids, err := r.ReadyInboxSessions(ctx, 10, now.Add(-time.Minute), now.Add(time.Minute))
			if err != nil || !slices.Equal(ids, []string{"child"}) {
				t.Fatal(ids, err)
			}
			resolve := func(context.Context, Session) (Instance, string, bool, bool, error) {
				return Instance{"m", "i"}, "", false, true, nil
			}
			denied := errors.New("access revoked")
			if _, _, err := r.WakeHibernatedInbox(ctx, "child", resolve, time.Now(), func(context.Context, pgx.Tx, Start) error { return denied }); !errors.Is(err, denied) {
				t.Fatal(err)
			}
			allow := func(context.Context, pgx.Tx, Start) error { return nil }
			for range 2 {
				if _, _, err := r.WakeHibernatedInbox(ctx, "child", resolve, time.Now(), allow); err != nil {
					t.Fatal(err)
				}
			}
			if err := r.pool.QueryRow(ctx, `SELECT count(*) FROM aib_cp_commands WHERE kind='open' AND session_id='child'`).Scan(&n); err != nil || n != 1 {
				t.Fatal(n, err)
			}
		})
	}
}

func TestResumesCurrentTurn(t *testing.T) {
	for _, tc := range []struct {
		cmd    Command
		status string
		want   bool
	}{
		{Command{Type: "permission", continuation: true}, "waiting_permission", true},
		{Command{Type: "permission_reply", continuation: true}, "running", true},
		{Command{continuation: true}, "waiting_permission", true}, // Device approval.
		{Command{Type: "open", continuation: true}, "opening", false},
		{Command{Type: "message", envelope: "pending"}, "idle", false},
		{Command{Type: "open", delegatedBy: "parent"}, "opening", false},
		{Command{Type: "message"}, "running", false},
	} {
		if got := tc.cmd.resumesCurrentTurn(tc.status); got != tc.want {
			t.Errorf("%+v in %s: got %t, want %t", tc.cmd, tc.status, got, tc.want)
		}
	}
}

func TestWorkPermissionBudgetPG(t *testing.T) {
	ctx := t.Context()
	r := budgetFixture(t)
	exec := func(sql string) {
		t.Helper()
		if _, err := r.pool.Exec(ctx, sql); err != nil {
			t.Fatal(err)
		}
	}
	exec(`UPDATE aib_cp_sessions SET status='running',background_turn=true WHERE id='a';
 UPDATE aib_cp_sessions SET status='waiting_permission',work_case_id='urgent',background_turn=true,
 meta='{"session":{"capabilities":{"permissions":true}}}' WHERE id='b';
 INSERT INTO aib_cp_session_permissions VALUES('b','request','{"options":[{"id":"deny","kind":"reject_once"}]}');
 INSERT INTO aib_cp_session_inbox(session_id,id,record) VALUES
 ('c','pending','{"source":"work_case","attributes":{"workCaseId":"urgent"}}');
 UPDATE test_schedule SET status='paused' WHERE case_id='urgent'`)
	deny := func() error {
		_, _, err := r.Permission(ctx, "u", "b", "request", "deny", false, time.Now())
		return err
	}
	blocked := func(reason string) {
		t.Helper()
		if err := deny(); !budgetBlocked(err) || !strings.Contains(err.Error(), reason) {
			t.Fatalf("expected %s, got %v", reason, err)
		}
	}
	blocked("CASE_PAUSED")
	exec(`UPDATE test_schedule SET status='canceled' WHERE case_id='urgent'`)
	blocked("CASE_INACTIVE")
	exec(`UPDATE test_schedule SET status='succeeded' WHERE case_id='urgent';
 DELETE FROM test_schedule WHERE session_id='b'`)
	blocked("CASE_INACTIVE")
	exec(`INSERT INTO test_schedule VALUES('urgent','p','b','P0',1,'succeeded')`)
	configureBudget(t, r, "", Budget{MaxSessions: 1})
	blocked("USER_LIMIT")
	configureBudget(t, r, "", Budget{})
	configureBudget(t, r, "p", Budget{MaxSessions: 1})
	blocked("PROJECT_LIMIT")
	configureBudget(t, r, "p", Budget{MaxPerAccount: 1})
	blocked("ACCOUNT_LIMIT")
	configureBudget(t, r, "p", Budget{MaxSessions: 2, ForegroundReserve: 1})
	blocked("FOREGROUND_RESERVED")
	configureBudget(t, r, "p", Budget{})
	if err := deny(); err != nil {
		t.Fatal(err)
	}
	var ok bool
	err := r.pool.QueryRow(ctx, `SELECT
 EXISTS(SELECT FROM aib_cp_session_slots WHERE id='b' AND work_case_id='' AND background_turn)
 AND NOT EXISTS(SELECT FROM aib_cp_session_permissions WHERE session_id='b')
 AND (SELECT count(*) FROM aib_cp_commands WHERE kind='permission' AND session_id='b')=1
 AND EXISTS(SELECT FROM aib_cp_inbox_schedule WHERE id='pending' AND reason='CASE_INACTIVE')`).Scan(&ok)
	if err != nil || !ok {
		t.Fatalf("incorrect permission continuation or stale Case delivery: %v", err)
	}
}

func TestAttachCreatorTurnPG(t *testing.T) {
	ctx := t.Context()
	r := budgetFixture(t)
	configureBudget(t, r, "p", Budget{MaxSessions: 2, ForegroundReserve: 1})
	if _, err := r.pool.Exec(ctx, `UPDATE aib_cp_sessions SET status='running' WHERE id='b'`); err != nil {
		t.Fatal(err)
	}
	if err := pgx.BeginFunc(ctx, r.pool, func(tx pgx.Tx) error {
		if err := r.AttachWorkTurnTx(ctx, tx, "b", "urgent"); err != nil {
			return err
		}
		if err := r.AttachWorkTurnTx(ctx, tx, "b", "nested"); err != nil {
			return err
		}
		return r.AttachWorkTurnTx(ctx, tx, "a", "slow")
	}); err != nil {
		t.Fatal(err)
	}
	stats, err := r.CaseStats(ctx, "p")
	if err != nil || stats["urgent"].Running != 1 || len(stats) != 1 {
		t.Fatal(stats, err)
	}
	var reason, other string
	if err := r.pool.QueryRow(ctx, `SELECT aib_cp_budget_reason('c','urgent',true),aib_cp_budget_reason('a','slow',true)`).Scan(&reason, &other); err != nil || reason != "CASE_LIMIT" || other != "" {
		t.Fatal(reason, other, err)
	}
	// The same running turn can start another Case without a permission break.
	if _, err := r.pool.Exec(ctx, `UPDATE test_schedule SET status='succeeded' WHERE case_id='urgent';
 INSERT INTO test_schedule VALUES('next','p','b','P0',1,'active')`); err != nil {
		t.Fatal(err)
	}
	if err := pgx.BeginFunc(ctx, r.pool, func(tx pgx.Tx) error { return r.AttachWorkTurnTx(ctx, tx, "b", "next") }); err != nil {
		t.Fatal(err)
	}
	stats, err = r.CaseStats(ctx, "p")
	if err != nil || stats["next"].Running != 1 || len(stats) != 1 {
		t.Fatal(stats, err)
	}
}

func TestPruneWorkInboxPG(t *testing.T) {
	ctx := t.Context()
	r := budgetFixture(t)
	_, err := r.pool.Exec(ctx, `
 CREATE OR REPLACE VIEW aib_cp_obsolete_work AS SELECT 'urgent'::text case_id,7::bigint seq,'b'::text session_id;
 INSERT INTO aib_cp_session_inbox(session_id,id,command_id,record) VALUES
 ('b','obsolete',NULL,'{"source":"work_case","attributes":{"workCaseId":"urgent","workSeq":7}}'),
 ('b','bound','cmd','{"source":"work_case","attributes":{"workCaseId":"urgent","workSeq":7}}'),
 ('b','delegate',NULL,'{"source":"work_case","attributes":{"workCaseId":"urgent"}}'),
 ('b','next',NULL,'{"source":"work_case","attributes":{"workCaseId":"urgent","workSeq":8}}'),
 ('b','same_seq',NULL,'{"source":"work_case","attributes":{"workCaseId":"slow","workSeq":7}}'),
 ('c','other_reviewer',NULL,'{"source":"work_case","attributes":{"workCaseId":"urgent","workSeq":7}}'),
 ('b','user',NULL,'{"source":"web","attributes":{"workCaseId":"urgent","workSeq":7}}')`)
	if err != nil {
		t.Fatal(err)
	}
	if err := pgx.BeginFunc(ctx, r.pool, func(tx pgx.Tx) error { return r.PruneWorkInboxTx(ctx, tx, "urgent") }); err != nil {
		t.Fatal(err)
	}
	var remaining []string
	if err := r.pool.QueryRow(ctx, `SELECT array_agg(id ORDER BY ord) FROM aib_cp_session_inbox`).Scan(&remaining); err != nil || !slices.Equal(remaining, []string{"bound", "delegate", "next", "same_seq", "other_reviewer", "user"}) {
		t.Fatal(remaining, err)
	}
}

func TestUnlimitedCaseBudgetPG(t *testing.T) {
	ctx := t.Context()
	r := budgetFixture(t)
	if _, err := r.pool.Exec(ctx, `UPDATE test_schedule SET max_sessions=0 WHERE case_id='urgent';
 INSERT INTO test_schedule VALUES('urgent','p','a','P0',0,'active');
 UPDATE aib_cp_sessions SET status='running' WHERE id='b'`); err != nil {
		t.Fatal(err)
	}
	if err := pgx.BeginFunc(ctx, r.pool, func(tx pgx.Tx) error { return r.AttachWorkTurnTx(ctx, tx, "b", "urgent") }); err != nil {
		t.Fatal(err)
	}
	reason := func(id, want string) {
		t.Helper()
		var got string
		if err := r.pool.QueryRow(ctx, `SELECT aib_cp_budget_reason($1,'urgent',true)`, id).Scan(&got); err != nil || got != want {
			t.Fatalf("session %s: got %q, want %q: %v", id, got, want, err)
		}
	}
	reason("a", "")
	reason("d", "CASE_INACTIVE")
	configureBudget(t, r, "p", Budget{MaxSessions: 1})
	reason("c", "PROJECT_LIMIT")
	configureBudget(t, r, "p", Budget{})
	configureBudget(t, r, "", Budget{MaxSessions: 1})
	reason("a", "USER_LIMIT")
	configureBudget(t, r, "", Budget{MaxPerAccount: 1})
	reason("a", "ACCOUNT_LIMIT")
	configureBudget(t, r, "", Budget{})
	reason("a", "")
	if _, err := r.pool.Exec(ctx, `UPDATE test_schedule SET status='paused' WHERE case_id='urgent'`); err != nil {
		t.Fatal(err)
	}
	reason("c", "CASE_PAUSED")
}
