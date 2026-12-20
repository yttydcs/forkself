package kernel

import (
	"context"
	"maps"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
)

func TestTaskUsageValidation(t *testing.T) {
	ctx := context.Background()
	now := time.Now()
	for _, test := range []struct {
		project       string
		limit, offset int
		end           time.Time
	}{{"", 1, 0, now.Add(time.Hour)}, {"p", -1, 0, now.Add(time.Hour)}, {"p", 1, -1, now.Add(time.Hour)}, {"p", 1, 0, now}} {
		if _, err := ReadTaskUsage(ctx, nil, test.project, "", now, test.end, test.limit, test.offset); code(err) != "INVALID_ARGUMENT" {
			t.Fatalf("invalid input accepted: %+v, error %v", test, err)
		}
	}
	if _, err := ReadCompletionCounts(ctx, nil, "p", "", now, now.Add(time.Hour), "hours"); code(err) != "INVALID_ARGUMENT" {
		t.Fatal(err)
	}
}

func TestTaskUsageWindowsAndThroughput(t *testing.T) {
	f := newWorkFixture(t)
	d := f.ok(t, f.create(WorkTaskCreate{Title: "Reviewed", AssigneeSessionID: "author",
		Reviewers: []WorkReviewer{{"code", "reviewer"}, {"test", "tester"}}}))
	d = f.ok(t, f.submit(d.Tasks[0], "A"))
	d = f.ok(t, f.decide(latestReview(t, d, "code"), WorkFinding{Title: "Fix code"}))
	d = f.ok(t, f.decide(latestReview(t, d, "test"), WorkFinding{Title: "Fix test"}))
	d = f.ok(t, f.submit(d.Tasks[0], "B", d.Tasks[1].ID, d.Tasks[2].ID))
	d = f.ok(t, f.decide(latestReview(t, d, "code")))
	f.ok(t, f.decide(latestReview(t, d, "test")))
	d = f.ok(t, f.create(WorkTaskCreate{Title: "Direct", AssigneeSessionID: "author"}))
	f.ok(t, f.submit(d.Tasks[3], "D"))
	f.ok(t, f.create(WorkTaskCreate{Title: "Open"}))

	check(t, pgx.BeginFunc(f.ctx, f.db.Pool, func(tx pgx.Tx) error {
		_, err := tx.Exec(f.ctx, `
 set local time zone 'Asia/Shanghai';
 update aib_work_tasks set created_at=timestamptz '2025-01-02 00:00Z' +
   case title when 'Reviewed' then -10 when 'Direct' then -2 else 5 end * interval '1 minute';
 update aib_work_submissions set created_at=timestamptz '2025-01-02 00:00Z' +
   case artifact_ref when 'A' then -3 when 'B' then 2 else -1 end * interval '1 minute';
 update aib_work_reviews set decided_at=timestamptz '2025-01-02 00:00Z' +
   case when status='changes_requested' then case requirement_key when 'code' then -2 else 0 end
        else case requirement_key when 'code' then 3 else 6 end end * interval '1 minute';
 insert into aib_work_cases(id,project_id,title,objective,priority,max_sessions,status,created_by)
   values('other','p','Other','Other','P2',1,'open','u'),('foreign','q','Foreign','Other','P2',1,'open','u');
 insert into aib_work_tasks(case_id,id,title,acceptance,state,created_at)
   select id,'same','Outside','','open','2025-01-01 00:00Z' from aib_work_cases where id in ('other','foreign')`)
		check(t, err)
		at := func(minutes int) time.Time { return time.Date(2025, 1, 2, 0, minutes, 0, 0, time.UTC) }
		read := func(caseID string, start, end, limit, offset int) TaskUsagePage {
			t.Helper()
			result, err := ReadTaskUsage(f.ctx, tx, "p", caseID, at(start), at(end), limit, offset)
			check(t, err)
			return result
		}
		page := read(f.id, -3, 7, 1, 0)
		if page.TaskCount != 3 || page.CompletedCount != 2 || page.SubmissionCount != 3 || page.ReworkCount != 1 || len(page.Tasks) != 1 {
			t.Fatalf("wrong totals across pages: %+v", page)
		}
		task := page.Tasks[0]
		if task.TaskID != d.Tasks[0].ID || task.CaseID != f.id || task.AssigneeSessionID != "author" ||
			task.State != "done" || task.CompletedAt == nil || *task.CompletedAt != at(6) ||
			task.DurationMs == nil || *task.DurationMs != 9*60000 || task.WaitMs == nil || *task.WaitMs != 5*60000 ||
			task.SubmissionCount != 2 || task.ReworkCount != 1 {
			t.Fatalf("unexpected reviewed task: %+v", task)
		}
		page = read(f.id, -3, 7, 2, 1)
		if len(page.Tasks) != 2 || page.Tasks[0].Title != "Open" || page.Tasks[1].Title != "Direct" ||
			page.Tasks[1].WaitMs == nil || *page.Tasks[1].WaitMs != 0 || page.Tasks[1].CompletedAt == nil || *page.Tasks[1].CompletedAt != at(-1) {
			t.Fatalf("unexpected second page: %+v", page)
		}
		page = read(f.id, 0, 6, 5, 0)
		if page.TaskCount != 2 || page.CompletedCount != 0 || page.ReworkCount != 0 || page.SubmissionCount != 1 ||
			page.Tasks[0].CompletedAt != nil || *page.Tasks[0].WaitMs != 4*60000 || *page.Tasks[0].DurationMs != 6*60000 {
			t.Fatalf("miscounted at the exclusive upper bound: %+v", page)
		}
		if p := read(f.id, 6, 7, 0, 0); p.CompletedCount != 1 || p.Tasks == nil || len(p.Tasks) != 0 {
			t.Fatalf("wrong summary at the inclusive lower bound: %+v", p)
		}
		if p := read("", -3, 7, 1, 100); p.TaskCount != 4 || p.CompletedCount != 2 || len(p.Tasks) != 0 {
			t.Fatalf("pagination changed project totals: %+v", p)
		}
		if p := read("foreign", -3, 7, 5, 0); p.TaskCount != 0 {
			t.Fatalf("foreign case visible: %+v", p)
		}
		for group, expected := range map[string]map[string]int{
			"days":  {"2025-01-01": 1, "2025-01-02": 1},
			"cases": {f.id: 2},
		} {
			counts, err := ReadCompletionCounts(f.ctx, tx, "p", "", at(-3), at(7), group)
			check(t, err)
			if !maps.Equal(counts, expected) {
				t.Fatalf("unexpected %s: %+v", group, counts)
			}
		}
		_, err = tx.Exec(f.ctx, "update aib_work_reviews set decided_at=null where status='approved'")
		check(t, err)
		if p := read(f.id, -3, 7, 4, 0); p.CompletedCount != 1 || p.Tasks[2].DurationMs != nil || p.Tasks[2].WaitMs != nil {
			t.Fatalf("missing approval times must remain unknown: %+v", p)
		}
		return nil
	}))
}

func TestTaskUsageSupersededAndCanceledReviews(t *testing.T) {
	f := newWorkFixture(t)
	d := f.ok(t, f.create(WorkTaskCreate{Title: "Transfer", AssigneeSessionID: "author", Reviewers: []WorkReviewer{{"code", "r"}}}))
	d = f.ok(t, f.submit(d.Tasks[0], "A"))
	d = f.ok(t, f.submit(d.Tasks[0], "B"))
	d = f.ok(t, f.taskManage("s1", "assign", "new-author", d.Tasks[0]))
	d = f.ok(t, f.submit(d.Tasks[0], "C"))
	f.ok(t, f.taskManage("s1", "cancel", "", d.Tasks[0]))
	d = f.ok(t, f.create(WorkTaskCreate{Title: "Other"}))
	f.ok(t, f.manage("s1", "cancel", "", d.Case.Version))
	check(t, pgx.BeginFunc(f.ctx, f.db.Pool, func(tx pgx.Tx) error {
		_, err := tx.Exec(f.ctx, `
 update aib_work_tasks set created_at='2025-01-02 00:00Z';
 update aib_work_submissions set created_at=timestamptz '2025-01-02 00:00Z' +
   case revision when 1 then 1 when 2 then 4 else 8 end * interval '1 minute';
 update aib_work_events set recorded_at=timestamptz '2025-01-02 00:00Z' +
   case kind when 'task.assign' then 6 when 'task.cancel' then 9 else 12 end * interval '1 minute'`)
		check(t, err)
		start := time.Date(2025, 1, 2, 0, 0, 0, 0, time.UTC)
		p, err := ReadTaskUsage(f.ctx, tx, "p", f.id, start, start.Add(time.Hour), 10, 0)
		check(t, err)
		if p.CompletedCount != 0 || p.SubmissionCount != 3 || p.ReworkCount != 0 || len(p.Tasks) != 2 ||
			*p.Tasks[0].DurationMs != 12*60000 || *p.Tasks[1].DurationMs != 9*60000 || *p.Tasks[1].WaitMs != 6*60000 {
			t.Fatalf("pending review ran beyond supersession: %+v", p)
		}
		return nil
	}))
}
