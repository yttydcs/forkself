package sessions

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/contract"
)

func TestWatchOutcomeBoundariesPG(t *testing.T) {
	ctx := t.Context()
	now := time.Now().UTC()
	r := budgetFixture(t)
	exec := func(query string, args ...any) {
		t.Helper()
		if _, err := r.pool.Exec(ctx, query, args...); err != nil {
			t.Fatal(err)
		}
	}
	register := func(watcher string) error {
		return pgx.BeginFunc(ctx, r.pool, func(tx pgx.Tx) error {
			return r.PutWatchTx(ctx, tx, "a", Watch{WatcherSessionID: watcher, CreatedAt: now})
		})
	}
	flush := func(fail error) error {
		return pgx.BeginFunc(ctx, r.pool, func(tx pgx.Tx) error {
			_, err := r.ProjectMessageOutbox(ctx, tx, 100, func(row MessageOutboxRow) error {
				if row.Watched {
					if _, err := r.NotifyWatchesTx(ctx, tx, row, now); err != nil {
						return err
					}
				}
				return fail
			})
			return err
		})
	}
	check := func(n int) []InboxEntry {
		t.Helper()
		entries, err := r.Inbox(ctx, "b", 10)
		if err != nil || len(entries) != n {
			t.Fatalf("got %v, want %d notifications: %v", entries, n, err)
		}
		return entries
	}
	exec(`UPDATE aib_cp_machines SET token_hash=$1 WHERE id='m'`, digest([]byte("node-token")))
	node := Node{Instance: Instance{MachineID: "m", InstanceID: "i"}, Token: "node-token"}
	send := func(id, status string) {
		t.Helper()
		_, err := r.Append(ctx, node, "a", Ingest{Events: []contract.IncomingEvent{
			{EventID: id, Type: "status", Data: map[string]any{"status": status}},
		}}, now)
		if err != nil {
			t.Fatal(err)
		}
	}

	// Old rows and earlier completions in the same pending outbox must not
	// generate a notification after upgrade or after a later explicit watch.
	exec(`INSERT INTO aib_cp_session_watches(session_id,watcher_session_id,record) VALUES ('a','b','{"watcherSessionId":"b"}')`)
	send("before", "running")
	send("old", "idle")
	if err := flush(nil); err != nil {
		t.Fatal(err)
	}
	check(0)
	send("again", "running")
	send("previous", "idle")
	send("current", "running")
	for _, unauthorized := range []string{"a", "c", "d"} {
		if err := register(unauthorized); err == nil {
			t.Fatalf("accepted invalid watcher %q", unauthorized)
		}
	}
	if err := register("b"); err != nil {
		t.Fatal(err)
	}
	if err := flush(nil); err != nil {
		t.Fatal(err)
	}
	check(0)
	exec(`UPDATE aib_cp_sessions SET meta='{"hibernated":true,"session":{"nativeSessionId":"thread","capabilities":{"resume":true}}}' WHERE id='b'`)
	send("lost", "interrupted")
	failure := errors.New("inject failure after enqueue")
	if err := flush(failure); !errors.Is(err, failure) {
		t.Fatalf("missing projected failure: %v", err)
	}
	check(0)
	if err := flush(nil); err != nil {
		t.Fatal(err)
	}
	if got := check(1)[0]; !got.Batchable() || !strings.Contains(got.Text, "interrupted") {
		t.Fatalf("unexpected notice: %+v", got)
	}
	watches, err := r.Watches(ctx, "a")
	if err != nil || len(watches) != 0 {
		t.Fatal("terminal watch was not consumed", err)
	}
	woke, changes, err := r.WakeHibernatedInbox(ctx, "b", func(context.Context, Session) (Instance, string, bool, bool, error) {
		return Instance{MachineID: "n", InstanceID: "i"}, "", false, true, nil
	}, now, nil)
	if err != nil || !woke || len(changes) == 0 {
		t.Fatalf("hibernated watcher was not woken: %v %v", woke, err)
	}
	var resumes int
	if err := r.pool.QueryRow(ctx, `SELECT count(*) FROM aib_cp_commands WHERE session_id='b' AND kind='open'
		AND record#>>'{command,payload,resumeSessionId}'='thread'`).Scan(&resumes); err != nil || resumes != 1 {
		t.Fatalf("got %d parent resume commands: %v", resumes, err)
	}
}
