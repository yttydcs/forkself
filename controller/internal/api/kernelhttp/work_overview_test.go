package kernelhttp

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"
	"time"

	"github.com/yttydcs/forkself/controller/internal/api"
	"github.com/yttydcs/forkself/controller/internal/kernel"
)

func TestWorkOverviewBoundary(t *testing.T) {
	now := time.Date(2026, time.December, 19, 12, 0, 0, 0, time.UTC)
	user := kernel.Actor{UserID: "owner", Via: "web"}
	actor := user
	mux := http.NewServeMux()
	var start time.Time
	RegisterWork(api.Registrar{Mux: mux}, WorkHandler{
		Authorize: func(*http.Request) (kernel.Actor, error) { return actor, nil },
		Now:       func() time.Time { return now },
		Overview: func(_ context.Context, id string, since, until time.Time) (json.RawMessage, error) {
			if id != user.UserID || !until.Equal(now) {
				t.Fatal("incorrect principal or clock")
			}
			start = since
			return json.RawMessage(`{}`), nil
		},
	})
	const path = "/api/v1/work-overview"
	get := func(query string, want int) {
		t.Helper()
		start = time.Time{}
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, httptest.NewRequest("GET", path+query, nil))
		if w.Code != want || (want == 200) == start.IsZero() {
			t.Fatalf("GET %s = %d (start %v), want %d", query, w.Code, start, want)
		}
	}
	if _, pattern := mux.Handler(httptest.NewRequest("GET", "/api/v1/runtime/work-overview", nil)); pattern != "" {
		t.Fatal("unexpected runtime endpoint")
	}
	query := func(d time.Duration) string { return "?since=" + url.QueryEscape(now.Add(d).Format(time.RFC3339)) }
	for _, a := range []kernel.Actor{
		{}, {UserID: "owner", Via: "runtime", Runtime: true},
		{UserID: "owner", Via: "web", Execution: &kernel.ExecutionRef{}},
		{UserID: "owner", Via: "web", SessionID: "session"},
	} {
		actor = a
		get(query(-time.Hour), 403)
	}
	actor = user
	for _, q := range []string{"", "?since=no", query(0) + "&since=again", query(0) + "&userId=other",
		query(-26*time.Hour - time.Second), query(5*time.Minute + time.Second)} {
		get(q, 400)
	}
	get(query(-26*time.Hour), 200)
	get(query(5*time.Minute), 200)
	get("?since=2026-12-19T00:00:00%2B08:00", 200)
	if !start.Equal(now.Add(-20 * time.Hour)) {
		t.Fatalf("offset lost: %v", start)
	}
}
