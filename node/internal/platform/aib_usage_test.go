package platform

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"
)

func TestAIBUsageRuntime(t *testing.T) {
	const response = `{"summary":{"totalTokens":9007199254740993},"tasks":[{"durationMs":null}]}`
	for _, test := range []struct{ args, query string }{
		{"summary", "projectId=P&view=summary"},
		{"sessions --project current --case C --sort duration --offset 1000000 --limit 100",
			"caseId=C&limit=100&offset=1000000&projectId=P&sort=duration&view=sessions"},
		{"models --project project_b --sort tokens", "projectId=project_b&view=models"},
		{"tasks --case case_1 --limit 1", "caseId=case_1&limit=1&projectId=P&view=tasks"},
		{"cases --since 2025-01-01T00:00:00+08:00 --until 2025-01-05T00:00:00Z",
			"projectId=P&since=2025-01-01T00%3A00%3A00%2B08%3A00&until=2025-01-05T00%3A00%3A00Z&view=cases"},
		{"days --since 7d --until 2025-01-08T08:00:00+08:00",
			"projectId=P&since=2025-01-01T00%3A00%3A00Z&until=2025-01-08T00%3A00%3A00Z&view=days"},
		{"residents --format json", "projectId=P&view=residents"},
	} {
		t.Run(test.args, func(t *testing.T) {
			caseTestServer(t, func(w http.ResponseWriter, r *http.Request) {
				if r.Method != "GET" || r.URL.RequestURI() != "/api/v1/runtime/usage?"+test.query {
					t.Errorf("unexpected request %s %s", r.Method, r.URL.RequestURI())
				}
				if r.Header.Get("Authorization") != "Bearer asess_"+strings.Repeat("c", 32) {
					t.Error("missing session credential")
				}
				_, _ = io.WriteString(w, response)
			})
			var out bytes.Buffer
			if err := RunAIB(t.Context(), strings.Fields("usage "+test.args), nil, &out); err != nil {
				t.Fatal(err)
			}
			var compact bytes.Buffer
			if err := json.Compact(&compact, out.Bytes()); err != nil || compact.String() != response {
				t.Fatalf("response changed: %q, %v", out.String(), err)
			}
			if strings.Contains(out.String(), "\n  ") != strings.Contains(test.args, "--format json") {
				t.Fatalf("unexpected formatting: %q", out.String())
			}
		})
	}
}

func TestAIBUsageSavedUser(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	for _, name := range []string{"AIB_SESSION_TOKEN", "AIB_RUNTIME_RELAY_KEY", "AIB_SESSION_ID", "AIB_RUN_ID", "AIB_SCRIPT_RUN_ID", "AIB_PROJECT_ID"} {
		t.Setenv(name, "")
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "GET" || r.URL.RequestURI() != "/api/v1/usage?projectId=demo&view=summary" ||
			r.Header.Get("Authorization") != "" || r.Header.Get("Cookie") != "ai_builder_session=test" {
			t.Errorf("expected cookie request to user endpoint, got %s %s", r.Method, r.URL.RequestURI())
		}
		w.WriteHeader(http.StatusForbidden)
		_, _ = io.WriteString(w, `{"error":{"code":"FORBIDDEN","message":"denied"}}`)
	}))
	defer srv.Close()
	p, err := aibCredentialPath()
	if err != nil {
		t.Fatal(err)
	}
	raw, err := json.Marshal(aibCredentials{Endpoint: srv.URL, CookieName: "ai_builder_session", Cookie: "test"})
	if err != nil {
		t.Fatal(err)
	}
	if err := syncAtomic(p, raw); err != nil {
		t.Fatal(err)
	}
	var out bytes.Buffer
	err = RunAIB(t.Context(), []string{"usage", "summary", "--project", "demo"}, nil, &out)
	if err == nil || !strings.Contains(err.Error(), "FORBIDDEN") || out.Len() != 0 {
		t.Fatalf("missing API error: %v %q", err, out.String())
	}
}

func TestAIBUsageArguments(t *testing.T) {
	caseTestServer(t, func(w http.ResponseWriter, r *http.Request) { t.Error("invalid usage command contacted the server") })
	for _, args := range []string{
		"usage", "usage other", "usage summary extra", "usage cases --project ../x", "usage summary --case=",
		"usage tasks --sort tokens", "usage days --sort cost", "usage models --limit 0", "usage cases --limit 101",
		"usage sessions --offset -1", "usage sessions --offset 1000001", "usage models --format csv",
		"usage summary --since 0d", "usage summary --since 94d", "usage days --since 1w", "usage tasks --until today",
		"usage summary --since 2025-01-01T00:00:00Z --until 2025-04-05T00:00:00Z",
		"usage summary --since 2025-01-01T00:00:00Z --until 2025-01-01T00:00:00Z",
	} {
		if err := RunAIB(t.Context(), strings.Fields(args), nil, io.Discard); err == nil {
			t.Errorf("accepted invalid arguments %q", args)
		}
	}
	t.Setenv("AIB_PROJECT_ID", "")
	if err := RunAIB(t.Context(), []string{"usage", "summary", "--project", "current"}, nil, io.Discard); err == nil {
		t.Error("accepted missing current project")
	}
	var help bytes.Buffer
	if err := RunAIB(t.Context(), []string{"usage", "tasks", "--help"}, nil, &help); err != nil || !strings.Contains(help.String(), "93d") {
		t.Fatalf("help unavailable: %v %q", err, help.String())
	}
	now := time.Date(2025, 4, 4, 0, 0, 0, 123, time.UTC)
	q := url.Values{"since": {"93d"}}
	if err := usageTimeRange(q, now); err != nil || q.Get("until") != now.Format(time.RFC3339Nano) ||
		q.Get("since") != "2025-01-01T00:00:00.000000123Z" {
		t.Fatalf("incorrect relative bounds: %v %v", q, err)
	}
}
