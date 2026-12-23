package platform

import (
	"bytes"
	"encoding/json"
	"io"
	"maps"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestAIBAutomationRouting(t *testing.T) {
	token := "asess_" + strings.Repeat("a", 32)
	t.Setenv("FORKSELF_SESSION_TOKEN", token)
	t.Setenv("FORKSELF_RUNTIME_RELAY_KEY", "")
	const pending = `{"hint":"End this turn and wait for the user. The result returns to this session. Do not repeat.","requestId":"req_1","status":"pending"}`
	const preview = `{"route":{"chatId":"oc_group","residentId":"res_1","sourceId":"src_1"},"status":"preview"}`
	maxReason := strings.Repeat("群", 500)
	for _, tc := range []struct {
		name  string
		args  []string
		body  map[string]string
		reply string
	}{
		{"access", []string{"request-access"}, map[string]string{}, pending},
		{"configuration", []string{"request-access", "--capability", "automation_config"}, map[string]string{"capability": "automation_config"}, pending},
		{"diagnostics", []string{"request-access", "--capability", "messages.inspect", "--duration", "hour", "--reason", " 查看投递 "}, map[string]string{"capability": "messages.inspect", "duration": "hour", "reason": "查看投递"}, pending},
		{"system", []string{"request-access", "--capability=platform.inspect", "--duration=always"}, map[string]string{"capability": "platform.inspect", "duration": "always"}, pending},
		{"duration", []string{"request-access", "--duration", "hour"}, map[string]string{"duration": "hour"}, `{"status":"granted"}`},
		{"reason", []string{"request-access", "--reason", maxReason}, map[string]string{"reason": maxReason}, pending},
		{"preview", []string{"route-preview", "--source", "src_1", "--resident", "res_1", "--chat-id", "oc_group", "--format", "json"}, map[string]string{"sourceId": "src_1", "residentId": "res_1", "chatId": "oc_group"}, preview},
		{"request", []string{"route-request", "--source", "src_1", "--resident", "res_1", "--chat-id", "oc_group", "--reason", "处理群消息"}, map[string]string{"sourceId": "src_1", "residentId": "res_1", "chatId": "oc_group", "reason": "处理群消息"}, pending},
		{"channel", []string{"route-request", "--source", "src_1", "--resident", "res_1"}, map[string]string{"sourceId": "src_1", "residentId": "res_1"}, pending},
	} {
		t.Run(tc.name, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Method != "POST" || r.URL.RequestURI() != "/api/v1/runtime/automation/"+tc.args[0] || r.Header.Get("Idempotency-Key") == "" || r.Header.Get("Authorization") != "Bearer "+token {
					t.Errorf("unexpected automation request %s %s or missing headers", r.Method, r.URL)
				}
				var body map[string]string
				if err := json.NewDecoder(r.Body).Decode(&body); err != nil || body == nil || !maps.Equal(body, tc.body) {
					t.Errorf("unexpected body %v, err %v", body, err)
				}
				io.WriteString(w, tc.reply)
			}))
			defer server.Close()
			t.Setenv("FORKSELF_RUNTIME_ENDPOINT", server.URL)
			var out, compact bytes.Buffer
			if err := RunAIB(t.Context(), append([]string{"automation"}, tc.args...), nil, &out); err != nil {
				t.Fatal(err)
			}
			if err := json.Compact(&compact, out.Bytes()); err != nil || compact.String() != tc.reply {
				t.Fatalf("unexpected JSON response %q, err %v", out.String(), err)
			}
		})
	}
}

func TestAIBAutomationRoutingRejectsInvalidRequestsLocally(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		t.Errorf("invalid request reached controller at %s", r.URL)
		w.WriteHeader(http.StatusBadRequest)
	}))
	defer server.Close()
	t.Setenv("FORKSELF_RUNTIME_ENDPOINT", server.URL)
	t.Setenv("FORKSELF_RUNTIME_RELAY_KEY", "")
	t.Setenv("FORKSELF_SESSION_TOKEN", "asess_"+strings.Repeat("b", 32))
	for _, args := range [][]string{
		{"route-preview", "--source", "src"},
		{"route-request", "--resident", "res"},
		{"route-request", "--source", "a/b", "--resident", "res"},
		{"route-preview", "--source", "src", "--resident", "a b"},
		{"route-preview", "--source", "src", "--resident", "res", "--reason", "x"},
		{"route-request", "--source", "src", "--resident", "res", "--chat-id="},
		{"route-preview", "--source", "src", "--resident", "res", "--chat-id", "oc_"},
		{"route-request", "--source", "src", "--resident", "res", "--chat-id", "ou_user"},
		{"route-request", "--source", "src", "--resident", "res", "--chat-id", "oc_a b"},
		{"request-access", "--project", "other"},
		{"request-access", "--capability", "messages.unknown"},
		{"request-access", "--capability="},
		{"request-access", "--capability", "messages.inspect", "--capability", "platform.inspect"},
		{"request-access", "--duration", "forever"},
		{"request-access", "--duration="},
		{"request-access", "--duration", "hour", "--duration", "always"},
		{"route-preview", "--source", "src", "--resident", "res", "--capability", "messages.inspect"},
		{"route-request", "--source", "src", "--resident", "res", "--duration", "always"},
		{"request-access", "--reason", strings.Repeat("群", 501)},
		{"route-request", "--source", "src", "--resident", "res", "--reason", "\xff"},
	} {
		if err := RunAIB(t.Context(), append([]string{"automation"}, args...), nil, io.Discard); err == nil {
			t.Fatalf("accepted invalid input %q", args)
		}
	}
	t.Setenv("FORKSELF_SESSION_TOKEN", "amem_"+strings.Repeat("c", 32))
	for _, action := range []string{"request-access", "route-preview", "route-request"} {
		args := []string{"automation", action}
		if action != "request-access" {
			args = append(args, "--source", "src", "--resident", "res")
		}
		if err := RunAIB(t.Context(), args, nil, io.Discard); err == nil || !strings.Contains(err.Error(), "Session credential") {
			t.Fatalf("expected Session credential error for %s, got %v", action, err)
		}
	}
}

func TestAIBAutomationRoutingDiscoveryAndHelp(t *testing.T) {
	t.Setenv("FORKSELF_SESSION_TOKEN", "asess_"+strings.Repeat("d", 32))
	t.Setenv("FORKSELF_RUNTIME_RELAY_KEY", "")
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "GET" || r.URL.Path != "/api/v1/runtime/automation/discover" || len(r.URL.Query()) != 1 {
			t.Errorf("unexpected discovery request %s %s", r.Method, r.URL)
		}
		if r.URL.Query().Get("scope") == "system" {
			json.NewEncoder(w).Encode("system")
			return
		}
		json.NewEncoder(w).Encode(r.URL.Query().Get("kind"))
	}))
	defer server.Close()
	t.Setenv("FORKSELF_RUNTIME_ENDPOINT", server.URL)
	var system bytes.Buffer
	if err := RunAIB(t.Context(), []string{"automation", "discover", "--system"}, nil, &system); err != nil || system.String() != "\"system\"\n" {
		t.Fatalf("system discovery: %q, err %v", system.String(), err)
	}
	for _, kind := range []string{"channels", "event_sources", "residents", "message_routes"} {
		var out bytes.Buffer
		if err := RunAIB(t.Context(), []string{"automation", "discover", "--kind", kind}, nil, &out); err != nil || out.String() != "\""+kind+"\"\n" {
			t.Fatalf("discover %s: %q, err %v", kind, out.String(), err)
		}
	}
	for _, args := range [][]string{{"automation", "--help"}, {"automation", "route-request", "--help"}} {
		var out bytes.Buffer
		if err := RunAIB(t.Context(), args, nil, &out); err != nil || !strings.Contains(out.String(), "status=pending") || !strings.Contains(out.String(), "whole channel") {
			t.Fatalf("missing route guidance for %q: %v", args, err)
		}
	}
}

func TestAIBAutomationAccessGuidance(t *testing.T) {
	var help bytes.Buffer
	if err := RunAIB(t.Context(), []string{"automation", "request-access", "--help"}, nil, &help); err != nil {
		t.Fatal(err)
	}
	for _, text := range []string{help.String(), builtinForkSelfSkill} {
		for _, key := range []string{"messages.inspect", "platform.inspect", "automation_config", "discover --system", "PAT", "status=pending", "hour", "always"} {
			if !strings.Contains(text, key) {
				t.Fatalf("missing %q in automation guidance", key)
			}
		}
	}
	for _, key := range []string{"forkself message channels", "forkself event sources", "forkself event deliveries", "quotedReplyStatus", "not_recorded"} {
		if !strings.Contains(builtinForkSelfSkill, key) {
			t.Fatalf("missing %q in diagnostics guidance", key)
		}
	}
}
