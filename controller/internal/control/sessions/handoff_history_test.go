package sessions

import "testing"

func TestHandoffHistoryOnlyLimitsDirectSource(t *testing.T) {
	source := View{
		Session: Session{
			ID: "source", OwnerID: "owner", Status: "error",
			Details: Details{Title: "changed title", Error: "late error", NativeSessionID: "native"},
		},
		LastSequence: 20, EventCount: 20, LastResultSequence: 19,
	}
	for _, mode := range []string{"branch", "handoff"} {
		reader := Session{OwnerID: "owner", Details: Details{HandoffMode: mode, HandoffFromSessionID: source.ID}}
		for _, cutoff := range []int64{0, 5, 30} {
			reader.HandoffUpToSequence = cutoff
			view := reader.RuntimeViewer().LimitHistory(source)
			want := min(cutoff, source.LastSequence)
			if view.LastSequence != want || view.LastResultSequence > want || view.EventCount != want ||
				view.Title == source.Title || view.Error != "" || view.NativeSessionID != "" || view.Status == source.Status {
				t.Fatalf("%s cutoff %d leaked live history: %+v", mode, cutoff, view)
			}
		}
		reader.HandoffFromSessionID = "unrelated"
		if got := reader.RuntimeViewer().LimitHistory(source); got.Error != source.Error {
			t.Fatal("unrelated session was limited")
		}
	}
	// A resident rollover has a predecessor, but no user-selected cutoff.
	resident := Session{OwnerID: "owner", Details: Details{HandoffFromSessionID: source.ID}}
	if got := resident.RuntimeViewer().LimitHistory(source); got.LastSequence != source.LastSequence {
		t.Fatal("resident rollover lost its unbounded history")
	}
}
