package platform

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// The ACP fixture echoes its input, so the test observes both sides of the
// boundary without invoking a model or relying on the user's installed tools.
func TestDelegationScopeOnOpenAndResume(t *testing.T) {
	for _, managed := range []bool{true, false} {
		name := "unmanaged"
		if managed {
			name = "managed"
		}
		t.Run(name, func(t *testing.T) {
			t.Setenv("FORKSELF_SESSION_ID", "inherited")
			t.Setenv("FORKSELF_SESSION_TOKEN", "inherited-credential")
			t.Setenv("AIB_SESSION_ID", "inherited")
			r, open := reclaimRuntime(t, 1)
			token := "asess_" + strings.Repeat("a", 32)
			if managed {
				open.Payload["runtimeEndpoint"] = "https://controller.test"
				open.Payload["sessionToken"] = token
			}
			for i := range 2 {
				if err := r.execute(open); err != nil {
					t.Fatal(err)
				}
				for j, text := range []string{"delegate to a model", "continue an external thread"} {
					if err := r.prompt(Command{ID: "message", SessionID: open.SessionID, Type: "message", Payload: map[string]any{"text": text}}); err != nil {
						t.Fatal(err)
					}
					users := sessionEventsOfType(t, r, open.SessionID, "user_message")
					if len(users) != i*2+j+1 || users[len(users)-1].Text != text {
						t.Fatal("platform guidance changed the recorded user message")
					}
					echoes := sessionEventsOfType(t, r, open.SessionID, "assistant_delta")
					if len(echoes) == 0 {
						t.Fatal("missing ACP reply")
					}
					got := echoes[len(echoes)-1].Text
					want := text
					if managed && j == 0 {
						want = delegationGuidance + "\n\n" + text
					}
					if got != "你好 "+want || strings.Contains(got, token) {
						t.Fatalf("unexpected guidance in %s open %d turn %d", name, i, j)
					}
				}
				if i == 0 {
					open.Payload["resumeSessionId"] = r.sessions[open.SessionID].nativeSessionID
					if err := r.execute(Command{SessionID: open.SessionID, Type: "reclaim", Payload: map[string]any{}}); err != nil {
						t.Fatal(err)
					}
				}
			}
		})
	}
}

func TestDelegationCLIUsesOneRuntime(t *testing.T) {
	const token = "asess_fixture"
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/v1/runtime/sessions/start" || r.Method != "POST" || r.Header.Get("Authorization") != "Bearer "+token {
			t.Error("wrong delegation endpoint or credential")
			w.WriteHeader(http.StatusForbidden)
			return
		}
		var req map[string]any
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req["harnessId"] != "codex" || req["modelId"] != "test-model" || req["watch"] != true {
			t.Error("incorrect delegation request")
		}
		io.WriteString(w, `{"sessionId":"session_child","watching":true}`)
	}))
	defer srv.Close()
	t.Setenv("AIB_RUNTIME_ENDPOINT", "https://old.invalid")
	t.Setenv("AIB_RUNTIME_RELAY_KEY", "old-relay")
	t.Setenv("AIB_PROJECT_ID", "previous-project")
	t.Setenv("AIB_CASE_ID", "previous-case")
	t.Setenv("FORKSELF_RUNTIME_ENDPOINT", srv.URL)
	t.Setenv("FORKSELF_SESSION_TOKEN", token)
	t.Setenv("FORKSELF_SESSION_ID", "session_owner")
	t.Setenv("FORKSELF_PROJECT_ID", "new-project")
	if runtimeEnvValue("PROJECT_ID") != "new-project" || runtimeEnvValue("CASE_ID") != "" {
		t.Fatal("a legacy session was mixed into the new scope")
	}
	if err := RunAIB(context.Background(), []string{"session", "start", "--harness", "codex", "--model", "test-model", "--prompt", "task"}, strings.NewReader(""), io.Discard); err != nil {
		t.Fatal(err)
	}
	t.Setenv("FORKSELF_RUNTIME_RELAY_KEY", "new-relay")
	if c, ok := injectedAIBCredentials(); !ok || c.Token != "new-relay" || c.Endpoint != srv.URL {
		t.Fatal("expected relay from the current runtime")
	}
}

func TestIncompleteRuntimeDoesNotUseOtherCredentials(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	if err := os.Mkdir(filepath.Join(home, ".forkself"), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(home, ".forkself", "credentials.json"), []byte(`{"endpoint":"https://personal.invalid","token":"saved"}`), 0600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("AIB_RUNTIME_ENDPOINT", "https://old.invalid")
	t.Setenv("AIB_SESSION_TOKEN", "legacy")
	if _, ok := injectedAIBCredentials(); ok {
		t.Fatal("removed AIB_* runtime variables must not supply credentials")
	}
	t.Setenv("FORKSELF_SESSION_TOKEN", "current")
	creds, ok := injectedAIBCredentials()
	if !ok || creds.Endpoint != "" {
		t.Fatal("new token would go to an old endpoint")
	}
	if _, err := newAIBClient(creds); err == nil {
		t.Fatal("accepted missing endpoint")
	}
	t.Setenv("FORKSELF_SESSION_TOKEN", "")
	if _, err := loadAIBCredentials(); err == nil || !strings.Contains(err.Error(), "missing its injected") {
		t.Fatal("did not fail closed on an empty credential")
	}
}
