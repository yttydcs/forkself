package platform

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestAIBSessionAdmin(t *testing.T) {
	token := "asess_" + strings.Repeat("a", 32)
	t.Setenv("FORKSELF_RUNTIME_RELAY_KEY", "")
	t.Setenv("FORKSELF_SESSION_TOKEN", token)
	for _, tc := range []struct{ command, path, method, body string }{
		{"permissions", "/runtime/automation/permissions", "GET", ""},
		{"grants", "/session-grants", "GET", ""},
		{"grant --session ses_user --capability platform.admin --duration hour", "/session-grants", "PUT", `{"capability":"platform.admin","id":"ses_user","kind":"session","mode":"hour"}`},
		{"revoke --resident agt_user --capability messages.reply", "/session-grants", "PUT", `{"capability":"messages.reply","id":"agt_user","kind":"resident","mode":"revoke"}`},
		{"settings", "/system-settings", "GET", ""},
		{"settings-update --file -", "/system-settings", "PUT", `{"expectedVersion":17}`},
		{"releases", "/node-releases", "GET", ""},
		{"release-sync --file -", "/node-releases/sync", "POST", `{"expectedVersion":17}`},
		{"update-batch --file -", "/machines/update-batch", "POST", `{"expectedVersion":17}`},
		{"request-access --capability messages.send --duration always", "/runtime/automation/request-access", "POST", `{"capability":"messages.send","duration":"always"}`},
		{"request-access --capability scripts.run:scr_0123456789abcdef0123456789abcdef:87 --duration hour", "/runtime/automation/request-access", "POST", `{"capability":"scripts.run:scr_0123456789abcdef0123456789abcdef:87","duration":"hour"}`},
		{"request-access --capability scripts.cancel:scr_0123456789abcdef0123456789abcdef:87 --duration hour", "/runtime/automation/request-access", "POST", `{"capability":"scripts.cancel:scr_0123456789abcdef0123456789abcdef:87","duration":"hour"}`},
	} {
		t.Run(tc.command, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.RequestURI() != "/api/v1"+tc.path || r.Method != tc.method || r.Header.Get("Authorization") != "Bearer "+token || tc.method != "GET" && r.Header.Get("Idempotency-Key") == "" {
					t.Error(r.URL, r.Method)
				}
				raw, err := io.ReadAll(r.Body)
				if err != nil || string(raw) != tc.body {
					t.Error(string(raw), err)
				}
				json.NewEncoder(w).Encode(map[string]bool{"ok": true})
			}))
			defer server.Close()
			t.Setenv("FORKSELF_RUNTIME_ENDPOINT", server.URL)
			if err := RunAIB(t.Context(), strings.Fields("automation "+tc.command), strings.NewReader(`{"expectedVersion":17}`), io.Discard); err != nil {
				t.Fatal(err)
			}
		})
	}
}

func TestAIBSessionAdminRejectsInvalidRequests(t *testing.T) {
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { t.Error("unexpected request", r.URL) }))
	defer s.Close()
	t.Setenv("FORKSELF_RUNTIME_RELAY_KEY", "")
	t.Setenv("FORKSELF_RUNTIME_ENDPOINT", s.URL)
	t.Setenv("FORKSELF_SESSION_TOKEN", "asess_"+strings.Repeat("b", 32))
	for _, cmd := range []string{
		"grant --resident r --session s --capability platform.admin --duration always",
		"grant --session s --capability platform.admin", "grant --session s --capability all --duration hour",
		"revoke --session s --session other --capability messages.send", "revoke --session s --capability platform.admin --duration hour",
		"settings-update", "settings --file -", "grants --project p", "permissions --session s",
		"request-access --capability scripts.run",
		"request-access --capability scripts.cancel",
		"request-access --capability scripts.cancel:scr_0123456789abcdef0123456789abcdef:0",
		"request-access --capability scripts.cancel:scr_0123456789abcdef0123456789abcdef:9223372036854775808",
		"request-access --capability scripts.run:scr_a:1",
		"request-access --capability scripts.run:scr_0123456789abcdef0123456789abcdef:0",
		"request-access --capability scripts.run:scr_0123456789abcdef0123456789abcdef:9223372036854775808",
		"grant --session ses_user --duration hour --capability scripts.run:scr_0123456789abcdef0123456789abcdef:7:all",
	} {
		if err := RunAIB(t.Context(), strings.Fields("automation "+cmd), nil, io.Discard); err == nil {
			t.Error(cmd)
		}
	}
	t.Setenv("FORKSELF_SESSION_TOKEN", "amem_"+strings.Repeat("b", 32))
	if err := RunAIB(t.Context(), []string{"automation", "grants"}, nil, io.Discard); err == nil {
		t.Error("accepted non-session credential")
	}
}
