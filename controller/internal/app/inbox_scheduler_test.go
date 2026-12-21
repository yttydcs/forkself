package app

import (
	"context"
	"errors"
	"fmt"
	"os"
	"slices"
	"strconv"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/yttydcs/forkself/controller/internal/api/controlhttp"
	"github.com/yttydcs/forkself/controller/internal/capabilities/messaging"
	"github.com/yttydcs/forkself/controller/internal/contract"
	"github.com/yttydcs/forkself/controller/internal/control"
	"github.com/yttydcs/forkself/controller/internal/control/schema"
	"github.com/yttydcs/forkself/controller/internal/control/sessions"
	"github.com/yttydcs/forkself/controller/internal/testkit"
)

func TestInboxGatherDeadline(t *testing.T) {
	now := time.Now()
	first := sessions.InboxEntry{Source: "messaging", Kind: "message", CreatedAt: now}
	if !gatheringInbox(first, now) || gatheringInbox(first, now.Add(inboxGatherWindow)) {
		t.Fatal("the oldest notice must have a fixed gathering deadline")
	}
	soon := now.Add(time.Second)
	first.ExpiresAt = &soon
	if gatheringInbox(first, now) {
		t.Fatal("short-lived notice would expire in the gathering window")
	}
	first.ExpiresAt = nil
	first.Source = "web"
	if gatheringInbox(first, now) {
		t.Fatal("delayed user input")
	}
	r := control.NewRuntime()
	wake, cancel := r.Watch(control.WakeKey{Kind: "inbox"})
	defer cancel()
	r.Publish(contract.CommittedChanges{{Kind: "session_events", ID: "s"}})
	select {
	case <-wake:
		t.Fatal("streamed token woke the scheduler")
	default:
	}
	r.Publish(contract.CommittedChanges{{Kind: "session", ID: "s"}})
	select {
	case <-wake:
	default:
		t.Fatal("missed session change")
	}
}

func TestInboxConcurrentAdmission(t *testing.T) {
	batch := []sessions.InboxCandidate{
		{ID: "offline", Ordered: true, CaseID: "c", CaseFree: 1},
		{ID: "first", Ordered: true, CaseID: "c", CaseFree: 1},
		{ID: "later", Ordered: true, CaseID: "c", CaseFree: 1},
		{ID: "next", Ordered: true, CaseID: "other", CaseFree: 1},
	}
	for i := range 20 {
		batch = append(batch, sessions.InboxCandidate{ID: fmt.Sprintf("independent_%d", i)})
	}
	var mu sync.Mutex
	deferErr := errors.New("device offline")
	active, peak := 0, 0
	var ordered []string
	seen := make(map[string]bool)
	gate := make(chan struct{})
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	progress, err := dispatchCandidates(ctx, batch, func(id string) (bool, error) {
		mu.Lock()
		if seen[id] {
			t.Errorf("duplicate dispatch for %q", id)
		}
		seen[id] = true
		if id == "offline" || id == "first" || id == "later" || id == "next" {
			ordered = append(ordered, id)
		}
		active++
		if active > peak {
			peak = active
			if peak == inboxWorkers {
				close(gate)
			}
		}
		mu.Unlock()
		select {
		case <-gate:
		case <-ctx.Done():
			return false, ctx.Err()
		}
		mu.Lock()
		active--
		mu.Unlock()
		if id == "offline" {
			return false, deferErr
		}
		return true, nil
	})
	if !progress || !errors.Is(err, deferErr) || ctx.Err() != nil || peak != inboxWorkers || len(seen) != 23 || !slices.Equal(ordered, []string{"offline", "first", "next"}) {
		t.Fatalf("progress=%v err=%v peak=%d seen=%d ordered=%v", progress, err, peak, len(seen), ordered)
	}
	stopped, stop := context.WithCancel(t.Context())
	stop()
	progress, err = dispatchCandidates(stopped, batch, func(id string) (bool, error) { t.Errorf("started %s after shutdown", id); return true, nil })
	if progress || err != nil {
		t.Fatal(progress, err)
	}
}

func TestAppPostgresInboxPages(t *testing.T) {
	ctx := t.Context()
	pool, err := pgxpool.New(ctx, testkit.Postgres(t))
	require(t, err)
	defer pool.Close()
	require(t, schema.Migrate(ctx, pool))
	svc := control.New(pool, nil, nil, sessions.New(pool, nil), nil, nil, time.Now)
	defer svc.Stream.Close()
	a := App{state: pool, control: svc}
	h := &controlhttp.Handler{Control: svc, MessageSkillsLock: func() func() { return func() {} }}
	n := inboxPageSize + 3
	if raw := os.Getenv("AIB_TEST_DISPATCH_SESSIONS"); raw != "" {
		n, err = strconv.Atoi(raw)
		if err != nil || n < 10 || n > 100000 {
			t.Fatal("AIB_TEST_DISPATCH_SESSIONS must be between 10 and 100000")
		}
	}
	_, err = pool.Exec(ctx, `INSERT INTO aib_cp_machines(id,instance_id,token_hash,record,last_seen)
 SELECT 'm'||i,'i','token'||i,'{"machine":{"capacity":32}}',now() FROM generate_series(0,$1::int) i`, n/32)
	require(t, err)
	_, err = pool.Exec(ctx, `INSERT INTO aib_cp_sessions(id,owner_id,machine_id,instance_id,harness_id,status,meta)
 SELECT 's'||i,'u','m'||((i-1)/32),'i','test','idle','{}' FROM generate_series(1,$1::int) i`, n)
	require(t, err)
	now := time.Now().UTC()
	_, err = pool.Exec(ctx, `INSERT INTO aib_cp_session_inbox(session_id,id,record)
 SELECT id,'event',jsonb_build_object('id','event','kind','connector','source','test','text','notice','createdAt',$1::text)
 FROM aib_cp_sessions`, now.Format(time.RFC3339Nano))
	require(t, err)
	// A full page in the gather window must not cause an immediate busy loop.
	more, err := a.dispatchInboxPage(ctx, h, func() time.Time { return now })
	require(t, err)
	if more {
		t.Fatal("no progress should wait for a wake")
	}
	now = now.Add(inboxGatherWindow)
	start := time.Now()
	for left := n; left >= 0; left -= inboxPageSize {
		more, err = a.dispatchInboxPage(ctx, h, func() time.Time { return now })
		require(t, err)
		expected := left >= inboxPageSize
		if more != expected {
			t.Fatalf("continue=%v, want %v", more, expected)
		}
	}
	t.Logf("sessions=%d page=%d workers=%d dispatch=%v", n, inboxPageSize, inboxWorkers, time.Since(start))
	var total, distinct int
	require(t, pool.QueryRow(ctx, `SELECT count(*),count(distinct session_id) FROM aib_cp_commands WHERE kind='message'`).Scan(&total, &distinct))
	if total != n || distinct != n {
		t.Fatalf("got %d commands for %d sessions", total, distinct)
	}
}

func TestAppPostgresOutboxResignal(t *testing.T) {
	ctx := t.Context()
	pool, err := pgxpool.New(ctx, testkit.Postgres(t))
	require(t, err)
	defer pool.Close()
	require(t, schema.Migrate(ctx, pool))
	store, err := messaging.Open(pool, false, time.Now, messaging.Control{})
	require(t, err)
	defer store.Close()
	m := messagePorts{app: &App{data: pool, control: &control.Service{Sessions: sessions.New(pool, nil)}}, store: store}
	_, err = pool.Exec(ctx, `INSERT INTO aib_cp_session_message_outbox(session_id,row_key,project_id,owner_id,title,scope,resident_id,payload)
 SELECT 's'||i,'row'||i,'p','u','','project','','{"kind":"session.turn.completed"}' FROM generate_series(1,257) i`)
	require(t, err)
	for _, want := range []int{129, 1, 0} {
		store.OutboxDirty.Store(false)
		require(t, m.flushSessionOutbox(ctx))
		var pending int
		require(t, pool.QueryRow(ctx, "SELECT count(*) FROM aib_cp_session_message_outbox").Scan(&pending))
		if pending != want || store.OutboxDirty.Load() != (want > 0) {
			t.Fatalf("pending=%d signaled=%v want remaining=%d", pending, store.OutboxDirty.Load(), want)
		}
	}
}
