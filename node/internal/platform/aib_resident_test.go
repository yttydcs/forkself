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
		{"ensure"}, {"ensure", "../other"}, {"ensure", "agt_x/other"}, {"ensure", "session_x"},
	} {
		if err := RunAIB(t.Context(), append([]string{"resident"}, args...), nil, io.Discard); err == nil {
			t.Fatalf("accepted %q", args)
		}
	}
}
