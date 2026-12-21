package sessions

import "testing"

func TestBatchInboxBudgetParityPG(t *testing.T) {
	ctx := t.Context()
	r := budgetFixture(t)
	exec := func(q string) {
		t.Helper()
		if _, err := r.pool.Exec(ctx, q); err != nil {
			t.Fatal(err)
		}
	}
	// The active session must exclude its own slot. Its idle peer has
	// the same last Case but does not own a slot. Include multiple sources.
	exec(`UPDATE aib_cp_sessions SET work_case_id='urgent',background_turn=true WHERE id IN ('b','c');
 UPDATE aib_cp_sessions SET status='running' WHERE id='b';
 INSERT INTO aib_cp_session_inbox(session_id,id,record) VALUES
 ('a','1','{"source":"work_case","attributes":{"workCaseId":"slow"}}'),
 ('b','1','{"source":"work_case","attributes":{"workCaseId":"urgent"}}'),
 ('c','1','{"source":"work_case","attributes":{"workCaseId":"urgent"}}'),
 ('c','2','{"source":"web","message":"hello"}'),
 ('c','3','{"source":"work_case","attributes":{"workCaseId":"missing"}}'),
 ('d','1','{"source":"timer"}')`)
	check := func() {
		t.Helper()
		var total, matched int
		err := r.pool.QueryRow(ctx, `SELECT count(*),count(*) FILTER (WHERE a.reason=b.reason)
   FROM aib_cp_inbox_schedule a FULL JOIN `+batchInboxSchedule+` b USING(session_id,id)`).Scan(&total, &matched)
		if err != nil || total != 6 || matched != total {
			t.Fatalf("batch and admission disagree: %d/%d, %v", matched, total, err)
		}
	}
	check()
	for _, budget := range []Budget{{MaxSessions: 1}, {MaxSessions: 2, ForegroundReserve: 1}, {MaxPerAccount: 1}, {}} {
		configureBudget(t, r, "p", budget)
		check()
	}
	configureBudget(t, r, "", Budget{MaxSessions: 1})
	check()
	configureBudget(t, r, "", Budget{})
	exec("UPDATE test_schedule SET status='paused' WHERE case_id='urgent'")
	check()
	exec("UPDATE test_schedule SET status='active',max_sessions=0")
	check()
	exec("UPDATE aib_cp_sessions SET status='idle' WHERE id='b';UPDATE test_schedule SET max_sessions=1")
	check()
}
