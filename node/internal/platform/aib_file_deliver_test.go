package platform

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

func deliveryEnv(t *testing.T) {
	t.Helper()
	for _, key := range []string{"FORKSELF_RUNTIME_RELAY_KEY", "FORKSELF_RUN_ID", "FORKSELF_SCRIPT_RUN_ID"} {
		t.Setenv(key, "")
	}
	t.Setenv("FORKSELF_SESSION_TOKEN", "asess_delivery_test")
	t.Setenv("FORKSELF_SESSION_ID", "session_delivery")
	t.Setenv("FORKSELF_PROJECT_ID", "project_must_not_be_sent")
}

func TestAIBFileDeliver(t *testing.T) {
	for _, tc := range []struct {
		filename, alias, content, mediaType string
		relay, asJSON, interrupted          bool
	}{
		{"图表 1.png", "", "\x89PNG\r\n\x1a\n\x00\xff", "image/png", false, false, true},
		{"original.md", "评测报告.md", "# Report\n", "text/plain; charset=utf-8", true, true, false},
		{"export.zip", "", "PK\x03\x04\x00\xff", "application/zip", false, true, false},
		{"empty.txt", "", "", "text/plain; charset=utf-8", false, false, false},
	} {
		t.Run(tc.filename, func(t *testing.T) {
			deliveryEnv(t)
			token := os.Getenv("FORKSELF_SESSION_TOKEN")
			if tc.relay {
				token = "relay_delivery_test"
				t.Setenv("FORKSELF_RUNTIME_RELAY_KEY", token)
			}
			// Generated artifacts may live in the harness's own directory.
			local := filepath.Join(t.TempDir(), tc.filename)
			if err := os.WriteFile(local, []byte(tc.content), 0600); err != nil {
				t.Fatal(err)
			}
			args := []string{"file", "deliver", local}
			name := tc.filename
			if tc.alias != "" {
				name = tc.alias
				args = append(args, "--name", name)
			}
			if tc.asJSON {
				args = append(args, "--format", "json")
			}
			want := map[string]any{"name": name, "contentBase64": base64.StdEncoding.EncodeToString([]byte(tc.content))}
			var keys []string
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
				if req.Method != http.MethodPost || req.URL.RequestURI() != "/api/v1/runtime/files/deliver" || req.Header.Get("Authorization") != "Bearer "+token {
					t.Error("delivery must use this session's runtime endpoint and injected credential")
				}
				var got map[string]any
				if err := json.NewDecoder(req.Body).Decode(&got); err != nil || !reflect.DeepEqual(got, want) {
					t.Errorf("delivery payload: %v, %v", got, err)
				}
				keys = append(keys, req.Header.Get("Idempotency-Key"))
				if tc.interrupted && len(keys) == 1 {
					w.Header().Set("Content-Length", "100")
					io.WriteString(w, "{")
					return
				}
				w.WriteHeader(http.StatusCreated)
				fmt.Fprintf(w, "{\"attachment\":{\"assetId\":\"asset_a\",\"name\":%q,\"size\":%d,\"mediaType\":%q,\"previewable\":%t}}", name, len(tc.content), tc.mediaType, tc.mediaType == "image/png")
			}))
			defer srv.Close()
			t.Setenv("FORKSELF_RUNTIME_ENDPOINT", srv.URL)
			var out bytes.Buffer
			if err := RunAIB(t.Context(), args, nil, &out); err != nil {
				t.Fatal(err)
			}
			if len(keys) == 0 || keys[0] == "" || tc.interrupted && (len(keys) != 2 || keys[1] != keys[0]) || !tc.interrupted && len(keys) != 1 {
				t.Fatalf("delivery keys %v", keys)
			}
			if !strings.Contains(out.String(), name) || !strings.Contains(out.String(), "asset_a") || strings.Contains(out.String(), local) || json.Valid(out.Bytes()) != tc.asJSON {
				t.Fatalf("unexpected delivery receipt %q", out.String())
			}
		})
	}
}

func TestAIBFileDeliverLocalChecks(t *testing.T) {
	deliveryEnv(t)
	srv := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {
		t.Error("invalid calls must not send a file")
	}))
	defer srv.Close()
	t.Setenv("FORKSELF_RUNTIME_ENDPOINT", srv.URL)
	dir := t.TempDir()
	local := filepath.Join(dir, "report.md")
	if err := os.WriteFile(local, []byte("test"), 0600); err != nil {
		t.Fatal(err)
	}
	reject := func(args ...string) {
		t.Helper()
		if err := RunAIB(t.Context(), append([]string{"file", "deliver"}, args...), nil, io.Discard); err == nil {
			t.Fatalf("accepted %v", args)
		}
	}
	reject()
	reject(dir)
	reject("file:///report.png")
	reject(local, "other.md")
	reject(local, "--format", "xml")
	reject(local, "--project", "project_1")
	reject(local, "--personal")
	reject(local, "--to", "session_other")
	for _, name := range []string{"", "..", "../report", "link\\test", "bad\tname", " NUL", "NUL.zip", "com1", "bad.", strings.Repeat("字", 61)} {
		reject(local, "--name", name)
	}
	if filepath.Separator == '\\' {
		reject(local+":stream", "--name", "report")
		reject("\\\\test.invalid\\example\\name.png")
	}
	link := filepath.Join(t.TempDir(), "linked")
	fixtureTransferLink(t, dir, link)
	reject(filepath.Join(link, filepath.Base(local)))
	t.Setenv("FORKSELF_RUN_ID", "run_test")
	reject(local)
	t.Setenv("FORKSELF_RUN_ID", "")
	t.Setenv("FORKSELF_SESSION_TOKEN", "personal_token")
	reject(local)
	t.Setenv("FORKSELF_SESSION_TOKEN", "")
	t.Setenv("FORKSELF_SESSION_ID", "")
	if err := RunAIB(t.Context(), []string{"file", "deliver", local}, nil, io.Discard); err == nil || !strings.Contains(err.Error(), "active ForkSelf session") {
		t.Fatalf("expected session-only credentials error, got %v", err)
	}
	if err := os.Truncate(local, 64<<20+1); err != nil {
		t.Fatal(err)
	}
	t.Setenv("FORKSELF_SESSION_TOKEN", "asess_delivery_test")
	reject(local)
	for _, args := range [][]string{{"--help"}, {"file", "--help"}, {"file", "deliver", "--help"}} {
		var out bytes.Buffer
		if err := RunAIB(t.Context(), args, nil, &out); err != nil || !strings.Contains(out.String(), "forkself file deliver PATH") {
			t.Fatalf("missing delivery help for %v", args)
		}
	}
}

func TestAIBFileDeliverRejectsInvalidReceipts(t *testing.T) {
	deliveryEnv(t)
	local := filepath.Join(t.TempDir(), "report.md")
	if err := os.WriteFile(local, []byte("test"), 0600); err != nil {
		t.Fatal(err)
	}
	var calls int
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		if calls == 1 {
			w.WriteHeader(http.StatusForbidden)
			io.WriteString(w, "{\"error\":{\"code\":\"DENIED\"}}")
			return
		}
		io.WriteString(w, "{\"attachment\":{\"assetId\":\"asset_bad\",\"name\":\"report.md\",\"size\":3,\"mediaType\":\"text/plain\"}}")
	}))
	defer srv.Close()
	t.Setenv("FORKSELF_RUNTIME_ENDPOINT", srv.URL)
	for _, msg := range []string{"DENIED", "inconsistent attachment"} {
		var out bytes.Buffer
		err := RunAIB(t.Context(), []string{"file", "deliver", local, "--format", "json"}, nil, &out)
		if err == nil || !strings.Contains(err.Error(), msg) || out.Len() != 0 {
			t.Fatalf("unexpected result %q, %v", out.String(), err)
		}
	}
	if calls != 2 {
		t.Fatalf("unexpected retries: %d calls", calls)
	}
}
