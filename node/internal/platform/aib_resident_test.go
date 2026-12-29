package platform

import (
	"bytes"
	"io"
	"net/http"
	"strings"
	"testing"
)

func TestAIBResident(t *testing.T) {
	for _, tt := range []struct {
		args               []string
		method, path, body string
	}{
		{[]string{"list"}, "GET", "", ""},
		{[]string{"create", "--name", "Research", "--instructions", " Check weekly. "}, "POST", "", `{"instructions":"Check weekly.","name":"Research"}`},
		{[]string{"promote", "--name", " 招聘复核 ", "--instructions", " 每周复核来源 "}, "POST", "/promote", `{"instructions":"每周复核来源","name":"招聘复核"}`},
		{[]string{"promote", "self", "--name", "QA", "--instructions", "Review changes."}, "POST", "/promote", `{"instructions":"Review changes.","name":"QA"}`},
		{[]string{"promote", "session_review", "--name", "QA", "--instructions", "Review changes.", "--format", "json"}, "POST", "/promote", `{"instructions":"Review changes.","name":"QA","sessionId":"session_review"}`},
		{[]string{"ensure", "agt_1", "--format", "json"}, "POST", "/agt_1/ensure-session", "{}"},
	} {
		t.Run(tt.args[0], func(t *testing.T) {
			caseTestServer(t, func(w http.ResponseWriter, r *http.Request) {
				raw, err := io.ReadAll(r.Body)
				if err != nil || r.Method != tt.method || r.URL.Path != "/api/v1/runtime/resident-agents"+tt.path || string(raw) != tt.body {
					t.Errorf("unexpected request %s %s %s: %v", r.Method, r.URL.Path, raw, err)
				}
				if tt.method == "POST" && r.Header.Get("Idempotency-Key") == "" {
					t.Error("missing idempotency key")
				}
				if r.Header.Get("Authorization") != "Bearer asess_"+strings.Repeat("c", 32) {
					t.Error("request must use the injected session identity")
				}
				io.WriteString(w, `{"agent":{"id":"agt_1"}}`)
			})
			var out bytes.Buffer
			if err := RunAIB(t.Context(), append([]string{"resident"}, tt.args...), nil, &out); err != nil || !strings.Contains(out.String(), "agt_1") {
				t.Fatalf("output %q: %v", out.String(), err)
			}
		})
	}
}

func TestAIBResidentRestrictions(t *testing.T) {
	caseTestServer(t, func(w http.ResponseWriter, r *http.Request) { t.Errorf("unexpected request %s", r.URL.Path) })
	for _, args := range [][]string{
		{"list", "--project", "other"}, {"create", "--name", "No assignment"},
		{"create", "--name", "Research", "--instructions", "Check", "--role", "router"},
		{"create", "--name", "Research", "--instructions", "Check", "--auto-approve"},
		{"promote", "--name", "No instructions"},
		{"promote", "--name", strings.Repeat("名", 43), "--instructions", "Check"},
		{"promote", "--name", "QA", "--instructions", strings.Repeat("a", 16001)},
		{"promote", "", "--name", "QA", "--instructions", "Check"},
		{"promote", "agt_1", "--name", "QA", "--instructions", "Check"},
		{"promote", "session_", "--name", "QA", "--instructions", "Check"},
		{"promote", "session_1/other", "--name", "QA", "--instructions", "Check"},
		{"promote", "session_1", "session_2", "--name", "QA", "--instructions", "Check"},
		{"promote", "self", "--name", "QA", "--instructions", "Check", "--role", "router"},
		{"promote", "session_1", "--name", "QA", "--instructions", "Check", "--auto-approve"},
		{"promote", "--name", "QA", "--instructions", "Check", "--project", "other"},
		{"ensure"}, {"ensure", "../other"}, {"ensure", "agt_x/other"}, {"ensure", "session_x"},
	} {
		if err := RunAIB(t.Context(), append([]string{"resident"}, args...), nil, io.Discard); err == nil {
			t.Fatalf("accepted %q", args)
		}
	}
}

func TestAIBResidentPromoteNeedsSession(t *testing.T) {
	t.Setenv("FORKSELF_SESSION_TOKEN", "")
	t.Setenv("FORKSELF_RUNTIME_RELAY_KEY", "")
	var out bytes.Buffer
	if err := RunAIB(t.Context(), []string{"resident", "promote", "--help"}, nil, &out); err != nil || !strings.Contains(out.String(), "SESSION_ID|self") {
		t.Fatalf("help unavailable: %q %v", out.String(), err)
	}
	err := RunAIB(t.Context(), []string{"resident", "promote", "--name", "QA", "--instructions", "Check"}, nil, io.Discard)
	if err == nil || !strings.Contains(err.Error(), "authorized ForkSelf session") {
		t.Fatalf("expected an injected session requirement, got %v", err)
	}
}
