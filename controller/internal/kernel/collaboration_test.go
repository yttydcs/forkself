package kernel

import (
	"context"
	"slices"
	"sync"
	"testing"

	"github.com/jackc/pgx/v5"
)

type workAccessFixture struct{}

func (workAccessFixture) AuthorizeWorkTx(_ context.Context, _ pgx.Tx, a Actor, p string, write bool) (bool, error) {
	if p != "p" || write && a.UserID == "reader" {
		return false, forbidden()
	}
	return a.UserID == "admin", nil
}

func (workAccessFixture) CheckWorkWorkspaceTx(_ context.Context, _ pgx.Tx, _ Actor, _, _ string) error {
	return forbidden()
}

func (workAccessFixture) WorkResidentSessionTx(_ context.Context, _ pgx.Tx, _ Actor, _, _ string) (string, error) {
	return "", forbidden()
}

func (workAccessFixture) CheckWorkSessionTx(_ context.Context, _ pgx.Tx, _ Actor, _, id string) error {
	if id == "foreign" {
		return forbidden()
	}
	return nil
}

func workActor(id string) Actor { return Actor{UserID: "u", Runtime: id != "", SessionID: id} }

func TestCollaborationValidation(t *testing.T) {
	for _, pair := range []struct {
		p   string
		max int
	}{{"P4", 1}, {"P0", -1}, {"P1", 129}, {"", 3}} {
		if workLimits(pair.p, pair.max) == nil {
			t.Fatal(pair)
		}
	}
	for _, p := range []string{"P0", "P1", "P2", "P3"} {
		check(t, workLimits(p, 0))
		check(t, workLimits(p, 128))
	}
	var in WorkCreate
	check(t, Decode([]byte(`{"title":"test","objective":"test","maxSessions":0}`), &in))
	if in.MaxSessions == nil || *in.MaxSessions != 0 {
		t.Fatal("zero should not apply a default")
	}
	for _, in := range []WorkTaskCreate{
		{Title: " ", AssigneeSessionID: "s"},
		{Title: "test", AssigneeSessionID: "s", Reviewers: []WorkReviewer{{"check", "s"}}},
		{Title: "test", Reviewers: []WorkReviewer{{"check", "s"}, {"check", "other"}}},
	} {
		if _, e := taskParticipants(in); e == nil {
			t.Fatal(in)
		}
	}
}

type workFixture struct {
	Collaboration
	db  *Store
	ctx context.Context
	id  string
}
type workCall func(pgx.Tx) (BoardDetail, error)

func (f *workFixture) run(call workCall) (BoardDetail, error) {
	var d BoardDetail
	e := pgx.BeginFunc(f.ctx, f.db.Pool, func(tx pgx.Tx) error {
		var e error
		d, e = call(tx)
		return e
	})
	return d, e
}

func (f *workFixture) ok(t *testing.T, call workCall) BoardDetail {
	t.Helper()
	d, e := f.run(call)
	check(t, e)
	return d
}

func (f *workFixture) reject(t *testing.T, want string, call workCall) {
	t.Helper()
	_, e := f.run(call)
	if code(e) != want {
		t.Fatalf("wanted %s, got %v", want, e)
	}
}

func newWorkFixture(t *testing.T) *workFixture {
	t.Helper()
	f := &workFixture{Collaboration: Collaboration{Access: workAccessFixture{}}, db: pgStore(t), ctx: t.Context()}
	d := f.ok(t, func(tx pgx.Tx) (BoardDetail, error) {
		if e := MigrateTx(f.ctx, tx); e != nil {
			return BoardDetail{}, e
		}
		return f.CreateTx(f.ctx, tx, workActor("s1"), WorkCreate{Title: "case", Objective: "ship", ProjectID: "p"})
	})
	f.id = d.Case.ID
	if d.Case.CreatorID != "u" || d.Case.Status != "active" || d.Case.Priority != "P2" || d.Case.MaxSessions != 5 || d.Case.OwnerSessionID != "s1" || d.Case.Version != 1 {
		t.Fatal(d)
	}
	return f
}

func (f *workFixture) get(t *testing.T) BoardDetail {
	return f.ok(t, func(tx pgx.Tx) (BoardDetail, error) { return f.DetailTx(f.ctx, tx, workActor(""), f.id) })
}

func (f *workFixture) create(in WorkTaskCreate) workCall {
	return func(tx pgx.Tx) (BoardDetail, error) { return f.TaskTx(f.ctx, tx, workActor("s1"), f.id, in) }
}

func (f *workFixture) manage(session, action, target string, v int64) workCall {
	return func(tx pgx.Tx) (BoardDetail, error) {
		return f.ManageTx(f.ctx, tx, workActor(session), f.id, WorkManage{Action: action, SessionID: target, ExpectedVersion: v})
	}
}

func (f *workFixture) taskManage(session, action, target string, task BoardTask) workCall {
	return func(tx pgx.Tx) (BoardDetail, error) {
		return f.ManageTaskTx(f.ctx, tx, workActor(session), f.id, task.ID, WorkTaskManage{Action: action, SessionID: target, ExpectedVersion: task.Version})
	}
}

func (f *workFixture) submit(t BoardTask, ref string, fixes ...string) workCall {
	return func(tx pgx.Tx) (BoardDetail, error) {
		return f.SubmitTx(f.ctx, tx, workActor(t.AssigneeSessionID), f.id, t.ID, WorkSubmit{ExpectedVersion: t.Version, ArtifactRef: ref, Summary: "submitted", Resolves: fixes})
	}
}

func (f *workFixture) decide(r BoardReview, findings ...WorkFinding) workCall {
	decision := "approve"
	if len(findings) > 0 {
		decision = "changes_requested"
	}
	return func(tx pgx.Tx) (BoardDetail, error) {
		return f.DecideTx(f.ctx, tx, workActor(r.AssignedSessionID), f.id, r.ID, WorkDecide{SubmissionID: r.SubmissionID, AssignmentRev: r.AssignmentRev, Decision: decision, Summary: "checked", Findings: findings})
	}
}

func (f *workFixture) race(a, b workCall) [2]error {
	var errs [2]error
	var wg sync.WaitGroup
	for i, c := range []workCall{a, b} {
		wg.Go(func() { _, errs[i] = f.run(c) })
	}
	wg.Wait()
	return errs
}

func (f *workFixture) notices(t *testing.T, kind string, n int) {
	t.Helper()
	var count int
	check(t, f.db.Pool.QueryRow(f.ctx, `select count(*) from aib_work_notices where case_id=$1 and kind=$2 and status='pending'`, f.id, kind).Scan(&count))
	if count != n {
		t.Fatalf("%s pending %d want %d", kind, count, n)
	}
}

func latestReview(t *testing.T, d BoardDetail, key string) BoardReview {
	t.Helper()
	for _, r := range d.Reviews {
		if r.SubmissionID == d.Tasks[0].CurrentSubmissionID && r.Key == key {
			return r
		}
	}
	t.Fatal("missing review", key)
	return BoardReview{}
}

func TestCollaborationFourSessions(t *testing.T) {
	f := newWorkFixture(t)
	d := f.ok(t, f.create(WorkTaskCreate{Title: "build", AssigneeSessionID: "s2", Reviewers: []WorkReviewer{{"code", "s3"}, {"test", "s4"}}}))
	f.notices(t, "task_assigned", 1)
	first := f.submit(d.Tasks[0], "A")
	d = f.ok(t, first)
	f.reject(t, "STATE_CONFLICT", first)
	f.notices(t, "review_requested", 2)
	codeA, testA := latestReview(t, d, "code"), latestReview(t, d, "test")
	for _, e := range f.race(f.decide(codeA, WorkFinding{Title: "race", Acceptance: "parallel writes"}), f.decide(testA, WorkFinding{Title: "empty list"})) {
		check(t, e)
	}
	d = f.get(t)
	if len(d.Tasks) != 3 || d.Tasks[0].State != "changes_requested" {
		t.Fatal(d.Tasks)
	}
	codeFix, testFix := d.Tasks[1].ID, d.Tasks[2].ID
	if d.Tasks[1].OriginReviewID == testA.ID {
		testFix, codeFix = codeFix, testFix
	}
	f.reject(t, "INVALID_ARGUMENT", f.submit(d.Tasks[0], "B", codeFix, codeFix))
	d = f.ok(t, f.submit(d.Tasks[0], "B", codeFix, testFix))
	f.notices(t, "review_requested", 2)
	f.reject(t, "STATE_CONFLICT", f.decide(testA))
	codeB, testB := latestReview(t, d, "code"), latestReview(t, d, "test")
	if codeB.AssignedSessionID != "s3" || testB.AssignedSessionID != "s4" {
		t.Fatal(d.Reviews)
	}
	f.reject(t, "INVALID_ARGUMENT", f.decide(testB, WorkFinding{TaskID: codeFix, Title: "wrong key"}))
	f.ok(t, f.decide(codeB))
	d = f.ok(t, f.decide(testB, WorkFinding{TaskID: testFix, Title: "still broken"}))
	if len(d.Tasks) != 3 || d.Case.DoneCount != 1 || d.Tasks[0].State != "changes_requested" {
		t.Fatal(d)
	}
	d = f.ok(t, f.submit(d.Tasks[0], "C", testFix))
	for _, e := range f.race(f.decide(latestReview(t, d, "code")), f.decide(latestReview(t, d, "test"))) {
		check(t, e)
	}
	d = f.get(t)
	if d.Case.DoneCount != 3 || len(d.Submissions) != 3 || len(d.Reviews) != 6 {
		t.Fatal(d)
	}
	f.notices(t, "task_completed", 1)
	d = f.ok(t, f.manage("s1", "finalize", "", d.Case.Version))
	if d.Case.Status != "succeeded" {
		t.Fatal(d.Case)
	}
}

func TestCollaborationClaimsAndDependencies(t *testing.T) {
	f := newWorkFixture(t)
	f.reject(t, "FORBIDDEN", f.create(WorkTaskCreate{Title: "test", AssigneeSessionID: "foreign"}))
	d := f.ok(t, f.manage("s2", "join", "", 1))
	d = f.ok(t, f.create(WorkTaskCreate{Title: "prepare"}))
	first := d.Tasks[0]
	d = f.ok(t, f.create(WorkTaskCreate{Title: "finish", DependsOn: []string{first.ID}}))
	f.reject(t, "STATE_CONFLICT", f.taskManage("s1", "claim", "", d.Tasks[1]))
	f.reject(t, "STATE_CONFLICT", f.taskManage("s1", "cancel", "", first))
	errs := f.race(f.taskManage("s1", "claim", "", first), f.taskManage("s2", "claim", "", first))
	if errs[0] == nil && code(errs[1]) != "STATE_CONFLICT" || errs[1] == nil && code(errs[0]) != "STATE_CONFLICT" || errs[0] != nil && errs[1] != nil {
		t.Fatal(errs)
	}
	d = f.get(t)
	winner := d.Tasks[0]
	target := "s1"
	if winner.AssigneeSessionID == target {
		target = "s2"
	}
	d = f.ok(t, f.taskManage("s1", "assign", target, winner))
	f.reject(t, "FORBIDDEN", f.submit(winner, "late"))
	d = f.ok(t, f.manage("s1", "pause", "", d.Case.Version))
	f.reject(t, "STATE_CONFLICT", f.submit(d.Tasks[0], "paused"))
	d = f.ok(t, f.manage("s1", "resume", "", d.Case.Version))
	d = f.ok(t, f.submit(d.Tasks[0], "valid"))
	f.notices(t, "dependencies_ready", 1)
	d = f.ok(t, f.taskManage("s1", "claim", "", d.Tasks[1]))
	d = f.ok(t, f.manage("s1", "cancel", "", d.Case.Version))
	f.reject(t, "STATE_CONFLICT", f.submit(d.Tasks[1], "late"))
	if d.Tasks[1].State != "canceled" || d.Tasks[0].State != "done" {
		t.Fatal(d.Tasks)
	}
}

func TestCollaborationDelegate(t *testing.T) {
	f := newWorkFixture(t)
	join := func(project, parent, child string) error {
		return pgx.BeginFunc(f.ctx, f.db.Pool, func(tx pgx.Tx) error { return f.JoinDelegateTx(f.ctx, tx, project, "u", f.id, parent, child) })
	}
	for _, args := range [][3]string{{"other", "s1", "child"}, {"p", "stranger", "child"}, {"p", "s1", "foreign"}} {
		if e := join(args[0], args[1], args[2]); code(e) != "FORBIDDEN" {
			t.Fatal(args, e)
		}
	}
	check(t, join("p", "s1", "child"))
	check(t, join("p", "s1", "child"))
	d := f.get(t)
	if len(d.Sessions) != 2 || d.Case.Version != 2 || d.Case.OwnerSessionID != "s1" {
		t.Fatal(d)
	}
	f.reject(t, "FORBIDDEN", f.manage("child", "pause", "", 2))
	f.ok(t, f.manage("s1", "pause", "", 2))
	if code(join("p", "s1", "blocked")) != "STATE_CONFLICT" {
		t.Fatal("joined a paused case")
	}
}

func TestCollaborationReviewTakeover(t *testing.T) {
	f := newWorkFixture(t)
	d := f.ok(t, f.create(WorkTaskCreate{Title: "test", AssigneeSessionID: "s2", Reviewers: []WorkReviewer{{"check", "s3"}, {"test", "s3"}}}))
	d = f.ok(t, f.submit(d.Tasks[0], "A"))
	f.notices(t, "review_requested", 1)
	before := latestReview(t, d, "check")
	reassign := func(id string) workCall {
		return func(tx pgx.Tx) (BoardDetail, error) {
			return f.ReassignTx(f.ctx, tx, workActor("s1"), f.id, before.ID, WorkReassign{SessionID: id, Reason: "offline", AssignmentRev: 1})
		}
	}
	f.reject(t, "INVALID_ARGUMENT", reassign("s2"))
	d = f.ok(t, reassign("s4"))
	f.reject(t, "STATE_CONFLICT", f.decide(before))
	f.notices(t, "review_requested", 2)
	s4 := latestReview(t, d, "check")
	if s4.AssignmentRev != 2 || s4.AssignedSessionID != "s4" || s4.OriginalSessionID != "s3" {
		t.Fatal(s4)
	}
	d = f.ok(t, f.decide(s4, WorkFinding{Title: "needs change"}))
	pending := latestReview(t, d, "test")
	d = f.ok(t, f.submit(d.Tasks[0], "B"))
	f.reject(t, "STATE_CONFLICT", f.decide(pending))
	s4 = latestReview(t, d, "check")
	if s4.AssignedSessionID != "s4" || s4.OriginalSessionID != "s3" {
		t.Fatal(s4)
	}
	f.ok(t, f.decide(s4))
	d = f.ok(t, f.decide(latestReview(t, d, "test")))
	if d.Tasks[0].State != "changes_requested" || d.Case.DoneCount != 0 {
		t.Fatal("unresolved repair passed")
	}
}

func TestCollaborationTransferRepairs(t *testing.T) {
	f := newWorkFixture(t)
	d := f.ok(t, f.create(WorkTaskCreate{Title: "test", AssigneeSessionID: "s2", Reviewers: []WorkReviewer{{"check", "s3"}}}))
	d = f.ok(t, f.submit(d.Tasks[0], "A"))
	d = f.ok(t, f.decide(latestReview(t, d, "check"), WorkFinding{Title: "first"}, WorkFinding{Title: "second"}))
	d = f.ok(t, f.taskManage("s1", "assign", "helper", d.Tasks[2]))
	old := d.Tasks[1]
	d = f.ok(t, f.taskManage("s1", "assign", "new", d.Tasks[0]))
	if d.Tasks[1].AssigneeSessionID != "new" || d.Tasks[2].AssigneeSessionID != "helper" {
		t.Fatal(d.Tasks)
	}
	f.reject(t, "FORBIDDEN", f.submit(old, "late"))
	f.reject(t, "STATE_CONFLICT", f.submit(d.Tasks[0], "B", old.ID, d.Tasks[2].ID))
	d = f.ok(t, f.submit(d.Tasks[2], "helper-fix"))
	f.notices(t, "repair_submitted", 1)
	d = f.ok(t, f.submit(d.Tasks[0], "B", old.ID, d.Tasks[2].ID))
	f.notices(t, "repair_submitted", 0)
	d = f.ok(t, f.decide(latestReview(t, d, "check")))
	if d.Case.DoneCount != 3 {
		t.Fatal(d)
	}
}

func TestCollaborationOpenBoard(t *testing.T) {
	f := newWorkFixture(t)
	f.ok(t, f.create(WorkTaskCreate{Title: "build", AssigneeSessionID: "s3", Reviewers: []WorkReviewer{{"code", "s2"}}}))
	_, err := f.db.Pool.Exec(f.ctx, `UPDATE aib_work_sessions SET joined_at=CASE WHEN session_id='s1' THEN now()
 ELSE now()-interval '1 minute' END WHERE case_id=$1`, f.id)
	check(t, err)
	maxSessions := 4
	d := f.ok(t, func(tx pgx.Tx) (BoardDetail, error) {
		return f.CreateTx(f.ctx, tx, workActor(""), WorkCreate{ProjectID: "p", Title: "pool", Objective: "work", Priority: "P0", MaxSessions: &maxSessions, ParentCaseID: f.id})
	})
	if d.Case.Status != "open" || d.Case.OwnerSessionID != "" || d.Case.ParentCaseID != f.id {
		t.Fatal(d)
	}
	if d.Case.SessionIDs == nil || len(d.Case.SessionIDs) != 0 {
		t.Fatalf("unassigned Case should return an empty sessionIds array: %#v", d.Case.SessionIDs)
	}
	f.id = d.Case.ID
	d = f.ok(t, f.manage("s1", "join", "", 1))
	if d.Case.Status != "active" || d.Case.OwnerSessionID != "s1" {
		t.Fatal(d)
	}
	f.reject(t, "STATE_CONFLICT", f.manage("s1", "pause", "", 1))
	f.reject(t, "FORBIDDEN", func(tx pgx.Tx) (BoardDetail, error) {
		return f.ManageTx(f.ctx, tx, Actor{UserID: "reader"}, f.id, WorkManage{Action: "pause", ExpectedVersion: 2})
	})
	check(t, pgx.BeginFunc(f.ctx, f.db.Pool, func(tx pgx.Tx) error {
		cases, e := f.BoardTx(f.ctx, tx, Actor{UserID: "reader"}, "p")
		if e != nil {
			return e
		}
		if len(cases) != 2 || cases[0].CreatorID != "u" || cases[0].ID != f.id || cases[0].MaxSessions != 4 || cases[0].Priority != "P0" {
			t.Fatalf("bad board %+v", cases)
		}
		if !slices.Equal(cases[0].SessionIDs, []string{"s1"}) || !slices.Equal(cases[1].SessionIDs, []string{"s2", "s3", "s1"}) {
			t.Errorf("unexpected participants by Case: %+v", cases)
		}
		return nil
	}))
}
func TestCollaborationCanceledParentCannotFinalize(t *testing.T) {
	f := newWorkFixture(t)
	d := f.ok(t, f.create(WorkTaskCreate{Title: "parent", AssigneeSessionID: "dev", Reviewers: []WorkReviewer{{"code", "review"}, {"test", "test"}}}))
	d = f.ok(t, f.submit(d.Tasks[0], "A"))
	d = f.ok(t, f.decide(latestReview(t, d, "code"), WorkFinding{Title: "fix"}))
	d = f.ok(t, f.submit(d.Tasks[0], "B", d.Tasks[1].ID))
	d = f.ok(t, f.decide(latestReview(t, d, "code")))
	d = f.ok(t, f.taskManage("s1", "cancel", "", d.Tasks[0]))
	if d.Case.DoneCount != 1 || d.Tasks[0].State != "canceled" {
		t.Fatal(d.Tasks)
	}
	f.reject(t, "STATE_CONFLICT", f.manage("s1", "finalize", "", d.Case.Version))
	f.notices(t, "review_requested", 0)
}

func TestCollaborationSupersedesSentNotices(t *testing.T) {
	f := newWorkFixture(t)
	sent := func(kind string) int64 {
		t.Helper()
		var seq int64
		check(t, f.db.Pool.QueryRow(f.ctx, `UPDATE aib_work_notices SET status='sent' WHERE case_id=$1 AND kind=$2 AND status='pending' RETURNING seq`, f.id, kind).Scan(&seq))
		return seq
	}
	verify := func(seq int64, want string) {
		t.Helper()
		var status string
		check(t, f.db.Pool.QueryRow(f.ctx, `SELECT status FROM aib_work_notices WHERE case_id=$1 AND seq=$2`, f.id, seq).Scan(&status))
		if status != want {
			t.Fatalf("notice %d: got %q, want %q", seq, status, want)
		}
	}
	d := f.ok(t, f.create(WorkTaskCreate{Title: "build", AssigneeSessionID: "s2", Reviewers: []WorkReviewer{{"code", "s3"}, {"test", "s3"}}}))
	assigned := sent("task_assigned")
	d = f.ok(t, f.submit(d.Tasks[0], "A"))
	verify(assigned, "superseded")
	first := sent("review_requested")
	review := latestReview(t, d, "code")
	d = f.ok(t, func(tx pgx.Tx) (BoardDetail, error) {
		return f.ReassignTx(f.ctx, tx, workActor("s1"), f.id, review.ID, WorkReassign{SessionID: "s4", Reason: "offline", AssignmentRev: 1})
	})
	// Another independent review remains assigned to the original recipient.
	verify(first, "sent")
	second := sent("review_requested")
	d = f.ok(t, f.decide(latestReview(t, d, "test")))
	verify(first, "superseded")
	verify(second, "sent")
	f.ok(t, f.submit(d.Tasks[0], "B"))
	verify(second, "superseded")
}
