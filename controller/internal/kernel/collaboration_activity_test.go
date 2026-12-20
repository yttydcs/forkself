package kernel

import (
	"encoding/json"
	"slices"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"
)

func TestCollaborationBoardActivity(t *testing.T) {
	f := newWorkFixture(t)
	getWeb := func(tx pgx.Tx) (BoardDetail, error) {
		return f.DetailTx(f.ctx, tx, Actor{UserID: "reader", Via: "web"}, f.id)
	}
	d := f.ok(t, f.create(WorkTaskCreate{Title: "Build", AssigneeSessionID: "author", Reviewers: []WorkReviewer{{"code", "reviewer"}, {"test", "tester"}}}))
	if !d.Tasks[0].CreatedAt.IsZero() {
		t.Fatal("a full write expanded the web timeline")
	}
	d = f.ok(t, getWeb)
	if d.Tasks[0].CreatedAt.IsZero() || !d.Tasks[0].UpdatedAt.IsZero() {
		t.Fatal("new task has an incorrect timestamp", d.Tasks[0])
	}
	d = f.ok(t, f.submit(d.Tasks[0], "secret-artifact"))
	d = f.ok(t, f.decide(latestReview(t, d, "code"), WorkFinding{Title: "Fix", Acceptance: "secret-instructions"}))
	fix := d.Tasks[1].ID
	d = f.ok(t, f.submit(d.Tasks[0], "B", fix))
	d = f.ok(t, f.decide(latestReview(t, d, "code"), WorkFinding{Title: "Fix again", TaskID: fix}))
	d = f.ok(t, f.submit(d.Tasks[0], "C", fix))
	d = f.ok(t, f.decide(latestReview(t, d, "code")))
	if d.Case.FixedCount != 1 || d.Case.MainDoneCount != 0 || d.Case.MainTaskCount != 1 {
		t.Fatal("repair counted towards delivery", d.Case)
	}
	d = f.ok(t, f.decide(latestReview(t, d, "test")))
	d = f.ok(t, f.create(WorkTaskCreate{Title: "Skip"}))
	d = f.ok(t, f.taskManage("s1", "cancel", "", d.Tasks[2]))
	d = f.ok(t, f.create(WorkTaskCreate{Title: "Direct", AssigneeSessionID: "author"}))
	d = f.ok(t, f.submit(d.Tasks[3], "D"))
	d = f.ok(t, f.manage("s1", "finalize", "", d.Case.Version))
	if !d.Tasks[0].UpdatedAt.IsZero() || !d.Submissions[0].CreatedAt.IsZero() || !latestReview(t, d, "test").UpdatedAt.IsZero() {
		t.Fatal("a full mutation returned web-only timestamps")
	}
	for _, actor := range []Actor{workActor("s1"), {UserID: "reader", Via: "token"}} {
		raw := f.ok(t, func(tx pgx.Tx) (BoardDetail, error) { return f.DetailTx(f.ctx, tx, actor, f.id) })
		if !raw.Tasks[0].CreatedAt.IsZero() || !raw.Submissions[0].CreatedAt.IsZero() {
			t.Fatal("a non-web caller expanded the timeline")
		}
	}
	d = f.ok(t, getWeb)
	if d.Tasks[0].UpdatedAt.IsZero() || !d.Tasks[0].UpdatedAt.Equal(latestReview(t, d, "test").UpdatedAt) ||
		d.Tasks[1].UpdatedAt.IsZero() || !d.Tasks[1].UpdatedAt.Equal(latestReview(t, d, "code").UpdatedAt) ||
		d.Tasks[2].UpdatedAt.IsZero() || d.Submissions[3].CreatedAt.IsZero() || !d.Tasks[3].UpdatedAt.Equal(d.Submissions[3].CreatedAt) {
		t.Fatal("task times should match each individual transition", d)
	}
	check(t, pgx.BeginFunc(f.ctx, f.db.Pool, func(tx pgx.Tx) error {
		user := Actor{UserID: "reader", Via: "web"}
		cases, recent, err := f.ProjectBoardTx(f.ctx, tx, user, "p")
		check(t, err)
		page, _, err := f.BoardPageTx(f.ctx, tx, user, "p", "", "", "", 5)
		check(t, err)
		for _, c := range []BoardCase{cases[0], page[0], d.Case} {
			if c.TaskCount != 4 || c.DoneCount != 3 || c.MainTaskCount != 2 || c.MainDoneCount != 2 || c.FixedCount != 1 {
				t.Fatal("wrong totals", c)
			}
		}
		ids, kinds := map[string]bool{}, map[string]int{}
		for i, event := range recent {
			if event.ID == "" || ids[event.ID] || event.CaseID != f.id || event.At.IsZero() || i > 0 && recent[i-1].At.Before(event.At) {
				t.Fatal("incorrect activity identity or order", recent)
			}
			if event.Kind == "task.fixed" && (event.TaskID != fix || event.SessionID != "reviewer") {
				t.Fatal("wrong repair actor", event)
			}
			if event.Kind == "task.accepted" && (event.TaskID != d.Tasks[0].ID || event.SessionID != "tester") {
				t.Fatal("final acceptance should name the deciding reviewer", event)
			}
			if event.Kind == "task.completed" && (event.TaskID != d.Tasks[3].ID || event.SessionID != "author") {
				t.Fatal("unreviewed completion should name the submitting author", event)
			}
			ids[event.ID] = true
			kinds[event.Kind]++
		}
		if recent[0].Kind != "case.finalize" || kinds["case.created"] != 1 || kinds["task.completed"] != 1 || kinds["task.accepted"] != 1 ||
			kinds["task.submitted"] != 3 || kinds["task.fixed"] != 1 || kinds["review.changes_requested"] != 2 {
			t.Fatal("a rejected fix, partial approval or submission was counted incorrectly", recent)
		}
		data, err := json.Marshal(recent)
		check(t, err)
		if strings.Contains(string(data), "secret-") {
			t.Fatal("event payload leaked")
		}
		return nil
	}))
}

func TestCollaborationActivityScopeAndLimit(t *testing.T) {
	f := newWorkFixture(t)
	d := f.get(t)
	for i := range 22 {
		d = f.ok(t, f.manage("s1", []string{"pause", "resume"}[i%2], "", d.Case.Version))
	}
	check(t, pgx.BeginFunc(f.ctx, f.db.Pool, func(tx pgx.Tx) error {
		_, err := tx.Exec(f.ctx, `insert into aib_work_cases(id,project_id,title,objective,priority,max_sessions,status,created_by)
 values('outside','foreign','Outside','Other','P2',1,'open','u');
 insert into aib_work_events(case_id,seq,actor_user_id,actor_session_id,kind,subject_id,payload)
 values('outside',1,'u','','case.created','outside','{}')`)
		check(t, err)
		user := Actor{UserID: "reader", Via: "web"}
		_, recent, err := f.ProjectBoardTx(f.ctx, tx, user, "p")
		check(t, err)
		_, again, err := f.ProjectBoardTx(f.ctx, tx, user, "p")
		check(t, err)
		if len(recent) != 20 || !slices.Equal(recent, again) || recent[0].Kind != "case.resume" ||
			slices.ContainsFunc(recent, func(a BoardActivity) bool { return a.CaseID != f.id }) {
			t.Fatal("unexpected preview", recent)
		}
		for _, actor := range []Actor{workActor("s1"), {UserID: "reader", Via: "token"}} {
			_, events, err := f.ProjectBoardTx(f.ctx, tx, actor, "p")
			check(t, err)
			if events != nil {
				t.Fatal("expanded a non-web caller's board")
			}
		}
		if _, events, err := f.ProjectBoardTx(f.ctx, tx, user, "foreign"); code(err) != "FORBIDDEN" || events != nil {
			t.Fatal("foreign project read", events, err)
		}
		return nil
	}))
}
