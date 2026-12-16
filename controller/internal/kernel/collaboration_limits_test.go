package kernel

import (
	"testing"

	"github.com/jackc/pgx/v5"
)

func TestCollaborationUnlimitedCase(t *testing.T) {
	f := newWorkFixture(t)
	d := f.get(t)
	if d.Case.MaxSessions != 5 {
		t.Fatal("new case default limit should be 5", d.Case)
	}
	configure := func(n int) workCall {
		return func(tx pgx.Tx) (BoardDetail, error) {
			return f.ManageTx(f.ctx, tx, workActor("s1"), f.id, WorkManage{Action: "configure", ExpectedVersion: d.Case.Version, MaxSessions: &n})
		}
	}
	f.reject(t, "INVALID_ARGUMENT", configure(-1))
	for _, n := range []int{0, 128, 0} {
		d = f.ok(t, configure(n))
		if d.Case.MaxSessions != n {
			t.Fatalf("got %d, want %d", d.Case.MaxSessions, n)
		}
	}
	zero := 0
	d = f.ok(t, func(tx pgx.Tx) (BoardDetail, error) {
		return f.CreateTx(f.ctx, tx, workActor("s1"), WorkCreate{ProjectID: "p", Title: "unlimited", Objective: "test", MaxSessions: &zero})
	})
	if d.Case.MaxSessions != 0 {
		t.Fatal("zero was replaced with default", d.Case)
	}
}
