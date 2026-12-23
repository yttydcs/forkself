package platform

import (
	"bytes"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
)

func askEnv(t *testing.T, endpoint string) {
	t.Helper()
	messageReplyEnv(t, endpoint)
	t.Setenv("FORKSELF_SESSION_ID", "session_worker")
	t.Setenv("FORKSELF_PROJECT_ID", "")
	t.Setenv("FORKSELF_CASE_ID", "")
}

func TestAIBAskHelp(t *testing.T) {
	askEnv(t, "")
	t.Setenv("FORKSELF_SESSION_TOKEN", "")
	for _, args := range [][]string{{"--help"}, {"ask", "--help"}} {
		var out bytes.Buffer
		if err := RunAIB(t.Context(), args, nil, &out); err != nil ||
			!strings.Contains(out.String(), "forkself ask --text") || !strings.Contains(out.String(), "forkself ask --file") {
			t.Fatalf("help for %v missing: %v", args, err)
		}
	}
}

func TestAIBAskWithoutCase(t *testing.T) {
	const batch = `{"questions":[{"question":"哪些端？","options":["Web","App"],"is_multi_select":true},{"question":"补充要求？","options":[]}]}`
	path := filepath.Join(t.TempDir(), "questions.json")
	if err := os.WriteFile(path, []byte(batch), 0600); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		name  string
		args  []string
		input string
		want  string
	}{
		{"free text", []string{"ask", "--text", "Any constraints?"}, "", `{"questions":[{"question":"Any constraints?","options":[]}]}`},
		{"options", []string{"ask", "--text", "Build?", "--option", "Web", "--option", "移动端", "--multiple"}, "", `{"questions":[{"question":"Build?","options":["Web","移动端"],"is_multi_select":true}]}`},
		{"stdin", []string{"ask", "--file", "-", "--format", "json"}, batch, batch},
		{"file", []string{"ask", "--file", path}, "", batch},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var calls atomic.Int32
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				calls.Add(1)
				body, err := io.ReadAll(r.Body)
				if r.Method != "POST" || r.RequestURI != "/api/v1/sessions/session_worker/messages/ask" ||
					r.Header.Get("Authorization") != "Bearer asess_fixture" || !submissionKey.MatchString(r.Header.Get("Idempotency-Key")) ||
					r.Header.Get("Content-Type") != "application/json" || err != nil || string(body) != tc.want {
					t.Errorf("wrong request: %s %s %s %v", r.Method, r.RequestURI, body, err)
				}
				_, _ = io.WriteString(w, `{"requestId":"ask_123","queued":true}`)
			}))
			defer server.Close()
			askEnv(t, server.URL)
			var out bytes.Buffer
			err := RunAIB(t.Context(), tc.args, strings.NewReader(tc.input), &out)
			if err != nil || calls.Load() != 1 || strings.Join(strings.Fields(out.String()), "") != `{"queued":true,"requestId":"ask_123"}` {
				t.Fatalf("output %q, calls %d, err %v", out.String(), calls.Load(), err)
			}
		})
	}
}

func TestAIBAskRelayAndDelegatedResponses(t *testing.T) {
	for _, cmd := range []struct{ args, path string }{
		{"ask --text pick", "ask"},
		{"case answer intr_1 --text yes", "answer"},
		{"case escalate intr_1 --text unsure", "escalate"},
	} {
		t.Run(cmd.path, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.RequestURI != "/api/v1/sessions/session_worker/messages/"+cmd.path || r.Header.Get("Authorization") != "Bearer asess_origin" {
					t.Errorf("wrong route or credentials for %s", r.RequestURI)
				}
				_, _ = io.WriteString(w, `{"requestId":"ask_123","queued":true}`)
			}))
			defer server.Close()
			relay, err := (runtimeGitRelay{endpoint: server.URL, token: "asess_origin"}).start()
			if err != nil {
				t.Fatal(err)
			}
			defer relay.close()
			askEnv(t, relay.origin)
			t.Setenv("FORKSELF_SESSION_TOKEN", "")
			t.Setenv("FORKSELF_RUNTIME_RELAY_KEY", relay.apiKey)
			if err := RunAIB(t.Context(), strings.Fields(cmd.args), nil, io.Discard); err != nil {
				t.Fatal(err)
			}
		})
	}
}

func TestAIBAskRejectsBeforeSend(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { t.Error("unexpected request") }))
	defer server.Close()
	askEnv(t, server.URL)
	for _, tc := range []struct{ key, value string }{
		{"SESSION_TOKEN", ""}, {"SESSION_TOKEN", "personal_token"}, {"SESSION_ID", "session_../bad"},
		{"SCRIPT_RUN_ID", "script_1"}, {"RUN_ID", "run_1"},
	} {
		t.Run(tc.key, func(t *testing.T) {
			t.Setenv("FORKSELF_"+tc.key, tc.value)
			if strings.HasSuffix(tc.key, "RUN_ID") {
				t.Setenv("FORKSELF_RUNTIME_RELAY_KEY", "script_relay")
				if err := RunAIB(t.Context(), strings.Fields("case answer intr_1 --text yes"), nil, io.Discard); err == nil {
					t.Error("accepted script relay for a session response")
				}
			}
			if err := RunAIB(t.Context(), []string{"ask", "--text", "hi"}, nil, io.Discard); err == nil {
				t.Fatal("accepted non-session identity")
			}
		})
	}
	for _, args := range []string{"ask", "ask --option x", "ask --text x --text y", "ask --text x --session session_other",
		"ask --text x --file -", "ask --file - --multiple", "ask --file - --option x", "ask --text x --option x --option x"} {
		if err := RunAIB(t.Context(), strings.Fields(args), strings.NewReader(`{"questions":[{"question":"Q","options":[]}]}`), io.Discard); err == nil {
			t.Errorf("accepted %s", args)
		}
	}
	for _, input := range []string{
		`{"question":"Q","options":null}`, `{"question":"Q","options":[" "]}`, `{"question":"Q","options":["a"," a "]}`,
		`{"question":"Q","options":[],"is_multi_select":"true"}`, `{"question":"Q","options":[],"is_multi_select":null}`,
		`{"question":"Q","question":"Q2","options":[]}`, `{"question":"Q","options":[],"owner":"me"}`,
		`{"question":"Q\nQ","options":[]}`, `{"question":"","options":[]}`,
	} {
		if err := RunAIB(t.Context(), []string{"ask", "--file", "-"}, strings.NewReader(`{"questions":[`+input+`]}`), io.Discard); err == nil {
			t.Errorf("accepted %s", input)
		}
	}
}

func TestAIBAskByteAndCountLimits(t *testing.T) {
	q := sessionQuestion{Question: strings.Repeat("x", 4096), Options: []string{strings.Repeat("字", 801) + "x"}}
	if err := validateSessionQuestions([]sessionQuestion{q}); err != nil {
		t.Fatal(err)
	}
	options := make([]string, 33)
	for i := range options {
		options[i] = strconv.Itoa(i)
	}
	batch := make([]sessionQuestion, 17)
	for i := range batch {
		batch[i] = sessionQuestion{Question: strconv.Itoa(i), Options: options[:32]}
	}
	if err := validateSessionQuestions(batch[:16]); err != nil {
		t.Fatal(err)
	}
	for _, questions := range [][]sessionQuestion{
		nil, batch, {{Question: "q", Options: options}},
		{{Question: q.Question + "x", Options: []string{}}}, {q, {Question: "q", Options: []string{}}},
	} {
		if err := validateSessionQuestions(questions); err == nil {
			t.Fatal("accepted out-of-range question set")
		}
	}
}

func TestAIBAskRetriesOnlyLostResponse(t *testing.T) {
	for _, tc := range []struct {
		name, response string
		count          int32
	}{
		{"lost", `{"requestId":"ask_123","queued":true}`, 2},
		{"not queued", `{"requestId":"ask_123","queued":false}`, 1},
		{"missing ID", `{"queued":true}`, 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var calls atomic.Int32
			var key atomic.Value
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				k := r.Header.Get("Idempotency-Key")
				if calls.Add(1) == 1 {
					key.Store(k)
					if tc.name == "lost" {
						w.Header().Set("Content-Length", "128")
						_, _ = io.WriteString(w, "{")
						return
					}
				} else if k == "" || k != key.Load() {
					t.Error("retry changed the idempotency key")
				}
				_, _ = io.WriteString(w, tc.response)
			}))
			defer server.Close()
			askEnv(t, server.URL)
			err := RunAIB(t.Context(), []string{"ask", "--text", "pick"}, nil, io.Discard)
			if (err == nil) != (tc.name == "lost") || calls.Load() != tc.count {
				t.Fatalf("calls %d, err %v", calls.Load(), err)
			}
		})
	}
}
