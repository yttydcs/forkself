package control_test

import (
	"context"
	"fmt"
	"os"
	"strconv"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/yttydcs/forkself/controller/internal/contract"
	"github.com/yttydcs/forkself/controller/internal/control/fleet"
	"github.com/yttydcs/forkself/controller/internal/control/sessions"
	"github.com/yttydcs/forkself/controller/internal/kernel"
)

// Set AIB_TEST_INBOX_SCALE=10000 with an isolated AIB_TEST_POSTGRES_DSN and run
// go test -count=1 -v -run '^TestInboxScalePG$' ./internal/control.
// Keep a fixed 32-candidate sample for comparisons with earlier selectors.
// TestAppPostgresInboxPages separately exercises production dispatch pages.
func TestInboxScalePG(t *testing.T) {
	raw := os.Getenv("AIB_TEST_INBOX_SCALE")
	if raw == "" {
		t.Skip("set AIB_TEST_INBOX_SCALE to the largest queue size to exercise")
	}
	maxQueue, err := strconv.Atoi(raw)
	if err != nil || maxQueue < 10 || maxQueue > 100000 {
		t.Fatal("AIB_TEST_INBOX_SCALE must be between 10 and 100000")
	}
	for n := 10; ; n = min(n*10, maxQueue) {
		for _, test := range []struct {
			name         string
			cases, limit int
		}{
			{"shared", 1, 5},
			{"separate", n, 5},
			{"unlimited", 1, 0},
		} {
			t.Run(fmt.Sprintf("pending_%d/%s", n, test.name), func(t *testing.T) {
				measureInboxScale(t, n, test.cases, test.limit)
			})
		}
		if n == maxQueue {
			break
		}
	}
}

func inboxCohort(t *testing.T, n, cases, caseLimit int) *pgxpool.Pool {
	t.Helper()
	pool := fresh(t)
	exec(t, pool, kernel.CollaborationSchema)
	exec(t, pool, `
 INSERT INTO aib_cp_projects(id,owner_id,created_at,record) VALUES('p','u',now(),'{}');
 INSERT INTO aib_cp_project_members VALUES ('p','u','owner',now());`)
	exec(t, pool, `INSERT INTO aib_cp_machines(id,instance_id,token_hash,record)
 SELECT 'm'||i,'instance',encode(sha256(convert_to('fixture-m'||i,'UTF8')),'hex'),'{"machine":{"capacity":32}}' FROM generate_series(0,$1::int) i`, (n-1)/32)
	exec(t, pool, `INSERT INTO aib_cp_sessions(id,owner_id,project_id,machine_id,instance_id,harness_id,status,meta)
 SELECT 's'||i,'u','p','m'||((i-1)/32),'instance','fixture','idle','{}' FROM generate_series(1,$1::int) i`, n)
	exec(t, pool, `INSERT INTO aib_work_cases(id,project_id,title,objective,priority,max_sessions,status,created_by)
 SELECT 'c'||i,'p','case','check queue','P1',$2,'active','u' FROM generate_series(1,$1::int) i`, cases, caseLimit)
	exec(t, pool, `INSERT INTO aib_work_sessions(case_id,session_id)
 SELECT 'c'||(1+(i-1)%$2::int),'s'||i FROM generate_series(1,$1::int) i`, n, cases)
	seedInbox(t, pool, "envelope")
	exec(t, pool, `ANALYZE aib_cp_sessions; ANALYZE aib_work_cases; ANALYZE aib_work_sessions; ANALYZE aib_cp_session_inbox;`)
	return pool
}

func seedInbox(t *testing.T, pool *pgxpool.Pool, envelope string) {
	t.Helper()
	exec(t, pool, `INSERT INTO aib_cp_session_inbox(session_id,id,record)
 SELECT session_id,$1::text,jsonb_build_object('id',$1::text,'source','work_case','text','review',
 'kind','message','attributes',jsonb_build_object('workCaseId',case_id))
 FROM aib_work_sessions ORDER BY substring(session_id from 2)::int`, envelope)
}

func measureInboxScale(t *testing.T, n, cases, caseLimit int) {
	ctx, cancel := context.WithTimeout(t.Context(), 3*time.Minute)
	defer cancel()
	pool := inboxCohort(t, n, cases, caseLimit)
	repo := sessions.New(pool, nil)
	const batch = 32
	start := time.Now()
	from, through := fleet.OnlineWindow(start)
	ids, err := repo.ReadyInboxSessions(ctx, batch, from, through)
	must(t, err)
	selectTime := time.Since(start)
	if len(ids) != min(batch, n) {
		t.Fatalf("got %d initial candidates for %d sessions", len(ids), n)
	}
	for i, id := range ids {
		if id != "s"+strconv.Itoa(i+1) {
			t.Fatalf("incorrect FIFO candidate %d: %s", i+1, id)
		}
	}
	start = time.Now()
	for _, id := range ids {
		entries, err := repo.Inbox(ctx, id, sessions.InboxBatchLimit)
		must(t, err)
		if len(entries) != 1 {
			t.Fatalf("session %s has %d envelopes", id, len(entries))
		}
		_, err = repo.DeliverInbox(ctx, id, []string{entries[0].ID}, time.Now(), nil, nil)
		must(t, err)
	}
	deliverTime := time.Since(start)
	want := len(ids)
	if caseLimit > 0 {
		want = min(cases*caseLimit, want)
	}
	// Replay the same deliveries after commit, as after an interrupted response.
	for _, id := range ids {
		_, err = repo.DeliverInbox(ctx, id, []string{"envelope"}, time.Now(), nil, nil)
		must(t, err)
	}
	var commands, distinct int
	must(t, pool.QueryRow(ctx, "SELECT count(*),count(DISTINCT session_id) FROM aib_cp_commands WHERE kind='message'").Scan(&commands, &distinct))
	if commands != want || distinct != want {
		t.Fatalf("got %d commands across %d sessions, want %d", commands, distinct, want)
	}
	start = time.Now()
	t.Logf("queued=%d cases=%d limit=%d candidates=%d admitted=%d ready=%v deliver=%v", n, cases, caseLimit, len(ids), want, selectTime, deliverTime)
	from, through = fleet.OnlineWindow(start)
	next, err := repo.ReadyInboxSessions(ctx, batch, from, through)
	must(t, err)
	nextTime := time.Since(start)
	wantNext := min(batch, n-want)
	if cases == 1 && caseLimit > 0 {
		wantNext = 0
	}
	if len(next) != wantNext || len(next) > 0 && next[0] != "s"+strconv.Itoa(want+1) {
		t.Fatalf("wrong next batch: %v, want %d sessions after %d admissions", next, wantNext, want)
	}
	start = time.Now()
	stats, err := repo.CaseStats(ctx, "p")
	must(t, err)
	statsTime := time.Since(start)
	var queued, running int
	for _, s := range stats {
		queued += s.Queued
		running += s.Running
	}
	if len(stats) != cases || queued != n-want || running != want || cases == 1 && caseLimit > 0 && stats["c1"].QueueReason != "CASE_LIMIT" {
		t.Fatalf("wrong case totals: cases=%d running=%d queued=%d", len(stats), running, queued)
	}
	t.Logf("next_ready=%v stats=%v", nextTime, statsTime)
}

// Bypass the periodic picker to measure actual outstanding turns separately
// from polling latency. No turn may settle until all N slots have been acquired.
func TestInboxInFlightPG(t *testing.T) {
	raw := os.Getenv("AIB_TEST_INFLIGHT")
	if raw == "" {
		t.Skip("set AIB_TEST_INFLIGHT to a cohort size up to 100000")
	}
	n, err := strconv.Atoi(raw)
	if err != nil || n < 10 || n > 100000 || n%10 != 0 {
		t.Fatal("expected 10..100000 in multiples of ten")
	}
	rounds := 1
	if raw := os.Getenv("AIB_TEST_INFLIGHT_ROUNDS"); raw != "" {
		rounds, err = strconv.Atoi(raw)
		if err != nil || rounds < 1 || rounds > 1000000/n {
			t.Fatal("expected at least one round and at most 1000000 total turns")
		}
	}
	pool := inboxCohort(t, n, 1, 0)
	repo := sessions.New(pool, nil)
	for round := range rounds {
		envelope := "envelope"
		if round > 0 {
			envelope += strconv.Itoa(round)
			seedInbox(t, pool, envelope)
		}
		measureInFlight(t, pool, repo, n, envelope)
		if rounds > 1 {
			drainTestOutbox(t, pool, repo)
			if got := pgValue[int](t, pool, "SELECT count(*) FROM aib_cp_session_message_outbox"); got != 0 {
				t.Fatalf("undrained outbox after round %d: %d", round+1, got)
			}
			t.Logf("round=%d turns=%d connections=%d acquired=%d", round+1, n*(round+1), pool.Stat().TotalConns(), pool.Stat().AcquiredConns())
		}
	}
}

// Consume durable rows like an immediate subscriber between rounds. Preserve
// session and command history, without involving external notification routes.
func drainTestOutbox(t *testing.T, pool *pgxpool.Pool, repo *sessions.Repository) {
	t.Helper()
	ctx := t.Context()
	for {
		var count int
		must(t, pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
			var err error
			count, err = repo.ProjectMessageOutbox(ctx, tx, 128, func(sessions.MessageOutboxRow) error { return nil })
			return err
		}))
		if count < 128 {
			return
		}
	}
}

func measureInFlight(t *testing.T, pool *pgxpool.Pool, repo *sessions.Repository, n int, envelope string) {
	t.Helper()
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	run := func(stage string, f func(int, string) error) {
		t.Helper()
		var finished atomic.Int64
		started := time.Now()
		var group sync.WaitGroup
		var first error
		var once sync.Once
		for worker := range 4 {
			group.Go(func() {
				for i := worker; i < n && ctx.Err() == nil; i += 4 {
					if err := f(i, "s"+strconv.Itoa(i+1)); err != nil {
						once.Do(func() { first = fmt.Errorf("%s session %d: %w", stage, i+1, err); cancel() })
						return
					}
					if count := finished.Add(1); count%10000 == 0 {
						t.Logf("%s %d/%d elapsed=%s", stage, count, n, time.Since(started))
					}
				}
			})
		}
		group.Wait()
		must(t, first)
	}
	start := time.Now()
	run("admit", func(i int, id string) error {
		_, err := repo.DeliverInbox(ctx, id, []string{envelope}, time.Now(), nil, nil)
		return err
	})
	bound := time.Now()
	if got := pgValue[int](t, pool, "select count(*) from aib_cp_session_slots where work_case_id='c1'"); got != n {
		t.Fatalf("only %d/%d slots held", got, n)
	}
	rows, err := pool.Query(ctx, "select session_id,id from aib_cp_commands where kind='message' and result is null")
	must(t, err)
	defer rows.Close()
	ids := make(map[string]string, n)
	for rows.Next() {
		var id, cmd string
		must(t, rows.Scan(&id, &cmd))
		if ids[id] != "" {
			t.Fatal("duplicate command", id)
		}
		ids[id] = cmd
	}
	must(t, rows.Err())
	rows.Close()
	if len(ids) != n {
		t.Fatal("missing commands", len(ids))
	}
	t.Logf("inflight=%d admission=%v", n, bound.Sub(start))
	run("settle", func(i int, id string) error {
		m := "m" + strconv.Itoa(i/32)
		node := sessions.Node{Instance: sessions.Instance{MachineID: m, InstanceID: "instance"}, Token: "fixture-" + m}
		failed := i%10 == 0
		events := sessions.Ingest{Events: []contract.IncomingEvent{
			{EventID: "run_" + envelope + id, Type: "status", Data: map[string]any{"status": "running"}},
			{EventID: "end_" + envelope + id, Type: "status", Data: map[string]any{"status": "idle", "turnFailed": failed}},
		}}
		ack := sessions.ACK{CommandID: ids[id], CommandResult: sessions.CommandResult{OK: !failed}}
		if failed {
			ack.Error = "synthetic turn failure"
		}
		deliveries := 1
		if i%5 == 0 {
			deliveries++
		}
		for range deliveries {
			if _, err := repo.Append(ctx, node, id, events, time.Now()); err != nil {
				return err
			}
			if _, err := repo.Acknowledge(ctx, node, ack, noACK, time.Now()); err != nil {
				return err
			}
		}
		return nil
	})
	var pending, slots, failed, completed, distinct int
	must(t, pool.QueryRow(ctx, `select (select count(*) from aib_cp_session_inbox),(select count(*) from aib_cp_session_slots),
	 count(*) filter(where payload->>'kind'='session.failed'),
	 count(*) filter(where payload->>'kind'='session.turn.completed'),count(distinct session_id)
	 from aib_cp_session_message_outbox where payload->>'kind' in ('session.failed','session.turn.completed')`).Scan(&pending, &slots, &failed, &completed, &distinct))
	t.Logf("pending=%d slots=%d failed=%d completed=%d distinct=%d total=%v", pending, slots, failed, completed, distinct, time.Since(start))
	if pending != 0 || slots != 0 || failed != n/10 || completed != n-failed || distinct != n {
		t.Fatal("failed to settle each turn exactly once")
	}
}
