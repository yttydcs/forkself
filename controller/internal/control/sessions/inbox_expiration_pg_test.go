package sessions

import (
	"context"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
)

func TestExpiredInboxDoesNotWakePG(t *testing.T) {
	ctx := t.Context()
	r := budgetFixture(t)
	if _, err := r.pool.Exec(ctx, `UPDATE aib_cp_sessions SET meta='{"hibernated":true}' WHERE id='b'`); err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC().Truncate(time.Second)
	expiry := now.Add(time.Second)
	entry := InboxEntry{Kind: "connector", Source: "test", Text: "notice", ExpiresAt: &expiry}
	enqueue := func(wantChanges bool) {
		t.Helper()
		if err := pgx.BeginFunc(ctx, r.pool, func(tx pgx.Tx) error {
			_, changes, err := r.EnqueueInboxTx(ctx, tx, "b", "receipt", entry, now)
			if err == nil && (len(changes) > 0) != wantChanges {
				t.Error("unexpected changes on receipt replay")
			}
			return err
		}); err != nil {
			t.Fatal(err)
		}
	}
	enqueue(true)
	resolve := func(context.Context, Session) (Instance, string, bool, bool, error) {
		t.Error("expired event attempted to wake a device")
		return Instance{}, "", false, false, nil
	}
	handled, changes, err := r.WakeHibernatedInbox(ctx, "b", resolve, expiry, nil)
	if err != nil || !handled || len(changes) != 1 || changes[0].Kind != "session" || changes[0].ID != "b" {
		t.Fatalf("handled=%v changes=%v err=%v", handled, changes, err)
	}
	enqueue(false)
	items, err := r.Inbox(ctx, "b", InboxBatchLimit)
	if err != nil || len(items) != 0 {
		t.Fatal(items, err)
	}
	_, changes, err = r.WakeHibernatedInbox(ctx, "b", resolve, expiry, nil)
	if err != nil || len(changes) != 0 {
		t.Fatal("empty queue must not trigger a new dispatch cycle", changes, err)
	}
}

func TestExpiredInboxRefreshesIdleSessionPG(t *testing.T) {
	ctx := t.Context()
	r := budgetFixture(t)
	now := time.Now().UTC().Truncate(time.Microsecond)
	var e InboxEntry
	if err := pgx.BeginFunc(ctx, r.pool, func(tx pgx.Tx) error {
		var err error
		e, _, err = r.EnqueueInboxTx(ctx, tx, "b", "notice", InboxEntry{Kind: "connector", Text: "expired", ExpiresAt: &now}, now)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	changes, err := r.DeliverInbox(ctx, "b", []string{e.ID}, now, nil, nil)
	if err != nil || len(changes) != 1 || changes[0].Kind != "session" || changes[0].ID != "b" {
		t.Fatalf("expected only a queue refresh, got %v err=%v", changes, err)
	}
	var pending, commands int
	if err := r.pool.QueryRow(ctx, `SELECT (SELECT count(*) FROM aib_cp_session_inbox), (SELECT count(*) FROM aib_cp_commands)`).Scan(&pending, &commands); err != nil || pending != 0 || commands != 0 {
		t.Fatal(pending, commands, err)
	}
}
