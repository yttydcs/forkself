package platform

import (
	"bytes"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestAIBTimer(t *testing.T) {
	for _, tc := range []struct {
		args       string
		path, body string
	}{
		{"create --message review --after 30m", "", `{"after":"30m","message":"review"}`},
		{"create --message review --after 30m --mode wake", "", `{"after":"30m","message":"review"}`},
		{"create --message review --after 30m --mode isolated", "", `{"after":"30m","executionMode":"isolated","message":"review"}`},
		{"create --message review --after 30m --mode child --context agenda", "", `{"after":"30m","context":"agenda","executionMode":"child","message":"review"}`},
		{"create --message review --at 2035-12-31T00:00:00Z", "", `{"at":"2035-12-31T00:00:00Z","message":"review"}`},
		{"create --message review --cron 0_9_*_*_* --tz Asia/Shanghai", "", `{"cron":"0 9 * * *","message":"review","tz":"Asia/Shanghai"}`},
		{"list", "", ""},
		{"pause timer_test", "/timer_test/pause", "{}"},
		{"resume timer_test", "/timer_test/resume", "{}"},
		{"cancel timer_test --format json", "/timer_test/cancel", "{}"},
	} {
		t.Run(tc.args, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path != "/api/v1/runtime/timers"+tc.path || r.Header.Get("Authorization") != "Bearer asess_fixture" {
					t.Errorf("request = %s %v", r.URL.Path, r.Header)
				}
				data, err := io.ReadAll(r.Body)
				if err != nil || string(data) != tc.body || tc.body == "" && r.Method != "GET" || tc.body != "" && (r.Method != "POST" || r.Header.Get("Idempotency-Key") == "") {
					t.Errorf("%s %s %v", r.Method, data, err)
				}
				_, _ = io.WriteString(w, `{"ok":true}`)
			}))
			defer server.Close()
			t.Setenv("FORKSELF_SESSION_TOKEN", "asess_fixture")
			t.Setenv("FORKSELF_RUNTIME_ENDPOINT", server.URL)
			args := strings.Fields("timer " + tc.args)
			for i, v := range args {
				if v == "0_9_*_*_*" {
					args[i] = "0 9 * * *"
				}
			}
			var out bytes.Buffer
			if err := RunAIB(t.Context(), args, strings.NewReader(""), &out); err != nil || !strings.Contains(out.String(), `"ok"`) {
				t.Fatal(err, out.String())
			}
		})
	}
}

func TestAIBTimerInvalid(t *testing.T) {
	t.Setenv("FORKSELF_SESSION_TOKEN", "asess_fixture")
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { t.Error("invalid timer made a request") }))
	defer server.Close()
	t.Setenv("FORKSELF_RUNTIME_ENDPOINT", server.URL)
	for _, options := range []string{"--mode stale", "--mode child", "--context extra", "--mode isolated --context text", "--mode child --context " + strings.Repeat("中", 2731)} {
		args := strings.Fields("timer create --message review --after 30m " + options)
		if err := RunAIB(t.Context(), args, strings.NewReader(""), io.Discard); err == nil {
			t.Error("invalid mode/context accepted")
		}
	}
	for _, args := range []string{"create --message hello", "create --message hello --after 0s", "create --message hello --after 3h --tz UTC", "create --message a --at now", "create --message x --after 1h --cron expr", "create --after 1h", "pause ../x", "pause timer_x/foo", "resume", "cancel timer_x timer_y", "list --format no", "create --target session_x --message x --after 1h"} {
		if err := RunAIB(t.Context(), strings.Fields("timer "+args), strings.NewReader(""), io.Discard); err == nil {
			t.Error(args)
		}
	}
	t.Setenv("FORKSELF_SESSION_TOKEN", "asrun_fixture")
	if err := RunAIB(t.Context(), []string{"timer", "list"}, strings.NewReader(""), io.Discard); err == nil {
		t.Error("script credential accepted")
	}
}
