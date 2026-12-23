package platform

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/google/uuid"
)

func messageReplyEnv(t *testing.T, endpoint string) {
	t.Helper()
	t.Setenv("FORKSELF_RUNTIME_ENDPOINT", endpoint)
	t.Setenv("FORKSELF_SESSION_TOKEN", "asess_fixture")
	t.Setenv("FORKSELF_RUNTIME_RELAY_KEY", "")
	t.Setenv("FORKSELF_RUN_ID", "")
	t.Setenv("FORKSELF_SCRIPT_RUN_ID", "")
}

func TestAIBMessageReplyAndCapabilities(t *testing.T) {
	path := filepath.Join(t.TempDir(), "图.png")
	if err := os.WriteFile(path, []byte("abc"), 0600); err != nil {
		t.Fatal(err)
	}
	const mixed = `[{"type":"markdown","text":"**结果**"},{"type":"image","assetId":"asset_1"},{"type":"video","assetId":"asset_2"}]`
	const card = `{"msg_type":"interactive","card":{"elements":[{"tag":"markdown","content":"ok"}]}}`
	const reply = "/runtime/messages/reply"
	for _, tc := range []struct {
		name             string
		args             []string
		stdin, uri, body string
	}{
		{"implicit source", []string{"message", "capabilities"}, "", "/runtime/messages/capabilities", ""},
		{"explicit source", []string{"message", "capabilities", "--event", "evt_demo"}, "", "/runtime/messages/capabilities?eventId=evt_demo", ""},
		{"text", []string{"message", "reply", "--text", "你好"}, "", reply, `{"content":[{"type":"text","text":"你好"}]}`},
		{"markdown", []string{"message", "reply", "--event", "evt_demo", "--markdown", "**ok**"}, "", reply, `{"eventId":"evt_demo","content":[{"type":"markdown","text":"**ok**"}]}`},
		{"image once", []string{"message", "reply", "--image", path}, "", reply, `{"content":[{"type":"image","name":"图.png","contentBase64":"YWJj"}]}`},
		{"file once", []string{"message", "reply", "--file", path}, "", reply, `{"content":[{"type":"file","name":"图.png","contentBase64":"YWJj"}]}`},
		{"mixed", []string{"message", "reply", "--content", "-"}, mixed, reply, `{"content":` + mixed + `}`},
		{"voice", []string{"message", "reply", "--content", `[{"type":"audio","assetId":"asset_3"}]`}, "", reply, `{"content":[{"type":"audio","assetId":"asset_3"}]}`},
		{"native", []string{"message", "reply", "--provider", "feishu", "--native", "-"}, card, reply, `{"content":[{"type":"native","provider":"feishu","payload":` + card + `}]}`},
		{"legacy quote", []string{"message", "send", "ch_demo", "--reply-to-event", "evt_demo", "--text", "hello"}, "", "/channels/ch_demo/send", `{"text":"hello","replyToEventId":"evt_demo"}`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var calls atomic.Int32
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				calls.Add(1)
				if r.RequestURI != "/api/v1"+tc.uri || r.Header.Get("Authorization") != "Bearer asess_fixture" {
					t.Errorf("wrong identity or destination: %s %s", r.Method, r.RequestURI)
				}
				key := r.Header.Get("Idempotency-Key")
				if tc.body == "" {
					if r.Method != http.MethodGet || key != "" {
						t.Errorf("unexpected read method %s or idempotency key", r.Method)
					}
				} else {
					if tc.uri == reply {
						if id, err := uuid.Parse(key); err != nil || id.Version() != 4 || len(key) != 36 {
							t.Errorf("invalid reply UUID %q", key)
						}
					}
					var got, want any
					if r.Method != http.MethodPost || r.Header.Get("Content-Type") != "application/json" || json.NewDecoder(r.Body).Decode(&got) != nil || json.Unmarshal([]byte(tc.body), &want) != nil || !reflect.DeepEqual(got, want) {
						t.Errorf("unexpected %s body: %#v, want %s", r.Method, got, tc.body)
					}
				}
				_, _ = io.WriteString(w, `{"ok":true}`)
			}))
			defer server.Close()
			messageReplyEnv(t, server.URL)
			relay, err := (runtimeGitRelay{endpoint: server.URL, token: "asess_fixture"}).start()
			if err != nil {
				t.Fatal(err)
			}
			defer relay.close()
			for i := 1; i <= 2; i++ {
				if i == 2 {
					t.Setenv("FORKSELF_RUNTIME_ENDPOINT", relay.origin)
					t.Setenv("FORKSELF_RUNTIME_RELAY_KEY", relay.apiKey)
					t.Setenv("FORKSELF_SESSION_TOKEN", "")
				}
				var out bytes.Buffer
				if err := RunAIB(t.Context(), tc.args, strings.NewReader(tc.stdin), &out); err != nil || !strings.Contains(out.String(), `"ok":true`) || int(calls.Load()) != i {
					t.Fatalf("call %d: %v, output %q (requests %d)", i, err, out.String(), calls.Load())
				}
			}
		})
	}
}

func TestAIBMessageReplyRejectsBeforeTransport(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		t.Errorf("invalid reply reached %s", r.URL.Path)
	}))
	defer server.Close()
	messageReplyEnv(t, server.URL)
	dir := t.TempDir()
	empty, large := filepath.Join(dir, "empty"), filepath.Join(dir, "large")
	for _, path := range []string{empty, large} {
		if err := os.WriteFile(path, nil, 0600); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Truncate(large, replyMediaLimit+1); err != nil {
		t.Fatal(err)
	}
	for i, args := range [][]string{
		{"capabilities", "--event", "evt_1&to=other"},
		{"capabilities", "--event", "evt_1", "--event", "evt_2"},
		{"reply"}, {"reply", "--text", " "}, {"reply", "--text", "a", "--markdown", "b"},
		{"reply", "--text", "a", "--to", "other"}, {"reply", "--text", "a", "--event", "other"},
		{"reply", "--text", "a", "--provider", "feishu"}, {"reply", "--native", "{}"},
		{"reply", "--native", "[]", "--provider", "feishu"}, {"reply", "--native", "{} {}", "--provider", "feishu"},
		{"reply", "--native", strings.Repeat(" ", replyTextLimit) + "{}", "--provider", "feishu"},
		{"reply", "--content", "{}"}, {"reply", "--content", "[]"}, {"reply", "--content", "-"},
		{"reply", "--content", `[{"type":"text","text":"` + strings.Repeat("你", replyTextLimit/3) + `"},{"type":"markdown","text":"a"}]`},
		{"reply", "--content", `[` + strings.Repeat(`{"type":"text","text":"a"},`, 16) + `{"type":"text","text":"a"}]`},
		{"reply", "--content", `[{"type":"image","path":"secret"}]`},
		{"reply", "--content", `[{"type":"image","assetId":"a","name":"b","contentBase64":"YQ=="}]`},
		{"reply", "--content", `[{"type":"text","text":"hi","recipient":"other"}]`},
		{"reply", "--content", `[{"type":"audio","assetId":"a"},{"type":"text","text":"x"}]`},
		{"reply", "--content", `[{"type":"interaction","interactionId":"ask_1"}]`},
		{"reply", "--content", `[{"type":"native","payload":{}}]`},
		{"reply", "--image", "file://invalid"}, {"reply", "--image", dir}, {"reply", "--file", empty}, {"reply", "--file", large},
	} {
		if err := RunAIB(t.Context(), append([]string{"message"}, args...), strings.NewReader(""), io.Discard); err == nil {
			t.Errorf("accepted invalid argument set %d", i)
		}
	}
	for _, env := range []struct{ token, key, run string }{{"", "", ""}, {"asrun_fixture", "", ""}, {"", "local", "run_1"}, {"asess_fixture", "", "run_1"}} {
		t.Setenv("FORKSELF_SESSION_TOKEN", env.token)
		t.Setenv("FORKSELF_RUNTIME_RELAY_KEY", env.key)
		t.Setenv("FORKSELF_SCRIPT_RUN_ID", env.run)
		for _, args := range [][]string{{"message", "reply", "--text", "ok"}, {"message", "capabilities"}} {
			if err := RunAIB(t.Context(), args, nil, io.Discard); err == nil || !strings.Contains(err.Error(), "Session credential") {
				t.Errorf("unexpected error %v", err)
			}
		}
	}
}

func TestAIBMessageReplyDoesNotResend(t *testing.T) {
	for _, status := range []int{200, 409, 502} {
		var calls atomic.Int32
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			calls.Add(1)
			if status == 200 {
				w.Header().Set("Content-Length", "100")
			}
			w.WriteHeader(status)
			_, _ = io.WriteString(w, `{"error":{"code":"occupied","message":"already replied"}}`)
		}))
		messageReplyEnv(t, server.URL)
		err := RunAIB(t.Context(), []string{"message", "reply", "--text", "ok"}, nil, io.Discard)
		server.Close()
		if calls.Load() != 1 || err == nil || strings.Contains(err.Error(), "outcome unknown") != (status != 409) {
			t.Errorf("status %d: requests %d, error %v", status, calls.Load(), err)
		}
	}
}
