package platform

import (
	"bytes"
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

func TestAIBFilesCommands(t *testing.T) {
	hash := strings.Repeat("a", 64)
	for _, tc := range []struct {
		args, want, response, output string
		partial                      bool
	}{
		{"list --machine node_b --limit 4 --offset 3", `{"path":".","machineId":"node_b","limit":4,"offset":3}`,
			`{"total":4,"offset":3,"excluded":1,"entries":[{"path":"a.txt","size":2,"sha256":"abc"}]}`, "abc  2  a.txt\nexcluded=1\noffset=3 entries=4", false},
		{"list ./assets --against asset_v3 --format json", `{"path":"assets","against":"asset_v3","limit":500}`,
			`{"total":0,"entries":[]}`, `"total": 0`, false},
		{"diff ./assets/ --machine node_b --workspace ws_test --details", `{"path":"assets","machineId":"node_b","workspaceId":"ws_test","details":true,"limit":500}`,
			`{"total":1,"summary":{"total":1,"localChanged":1},"entries":[{"path":"a.txt","status":"localChanged","local":{"sha256":"a"},"remote":{"sha256":"b"}}]}`, "localChanged  a.txt  local=a  remote=b", false},
		{"diff --against asset_v3", `{"path":".","against":"asset_v3","limit":500}`,
			`{"summary":{"total":5,"equal":3,"unknown":2}}`, "total=5 equal=3", false},
		{"diff 音频 --machine 湖北 --changed-only --details", `{"path":"音频","machineId":"湖北","limit":500,"details":true,"changedOnly":true}`,
			`{"summary":{"total":50,"equal":50},"entries":[]}`, "total=50 equal=50", false},
		{"push .\\assets --machine node_b --changed-only", `{"path":"assets","machineId":"node_b","changedOnly":true}`,
			`{"summary":{"transferred":4,"bytesTransferred":23}}`, "transferred=4 bytesTransferred=23 skipped=0", false},
		{"pull file.txt --against asset_v3 --expect-sha256 " + strings.ToUpper(hash), `{"path":"file.txt","against":"asset_v3","changedOnly":true,"expectedSHA256":"` + hash + `"}`,
			`{"summary":{"conflict":1,"transferred":1,"bytesTransferred":23}}`, "transferred=1", false},
		{"push assets --workspace ws_peer", `{"path":"assets","workspaceId":"ws_peer","changedOnly":true}`,
			`{"summary":{"transferred":1,"conflict":1,"skipped":1}}`, "skipped=1", true},
		{"pull assets --machine node_b --format json", `{"path":"assets","machineId":"node_b","changedOnly":true}`,
			`{"summary":{"skipped":1}}`, `"skipped": 1`, true},
		{"send assets --to session_a", `{"path":"assets","sessionId":"session_a"}`,
			`{"id":"d_1","name":"pack","count":3,"bytes":22}`, "d_1  pack  files=3 bytes=22", false},
		{"publish ./ --name build1", `{"path":".","name":"build1"}`,
			`{"id":"d_2","name":"build1","count":3,"bytes":22}`, "d_2  build1", false},
		{"inbox", `{"limit":500}`, `{"items":[{"id":"d_1","name":"pack\nname","count":3,"bytes":22}]}`, `d_1  pack\nname`, false},
	} {
		t.Run(tc.args, func(t *testing.T) {
			args := strings.Fields(tc.args)
			t.Setenv("FORKSELF_RUNTIME_RELAY_KEY", "relay_token")
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Method != http.MethodPost || r.URL.Path != "/api/v1/runtime/files/"+args[0] || r.Header.Get("Authorization") != "Bearer relay_token" || r.Header.Get("Idempotency-Key") == "" {
					t.Errorf("invalid request %s %s", r.Method, r.URL.Path)
				}
				var got, want map[string]any
				if json.NewDecoder(r.Body).Decode(&got) != nil || json.Unmarshal([]byte(tc.want), &want) != nil || !reflect.DeepEqual(got, want) {
					t.Errorf("got %#v want %s", got, tc.want)
				}
				io.WriteString(w, tc.response)
			}))
			defer server.Close()
			t.Setenv("FORKSELF_RUNTIME_ENDPOINT", server.URL)
			var out bytes.Buffer
			err := RunAIB(t.Context(), append([]string{"files"}, args...), nil, &out)
			if (err != nil) != tc.partial || !strings.Contains(out.String(), tc.output) {
				t.Fatalf("output %q, err %v", out.String(), err)
			}
		})
	}
}

func TestAIBFilesInputBoundaries(t *testing.T) {
	t.Setenv("FORKSELF_RUNTIME_RELAY_KEY", "")
	t.Setenv("FORKSELF_SESSION_TOKEN", "")
	for _, args := range []string{
		"files list /outside", "files push ../escape --machine node_b", "files send D:\\escape --to s1",
		"files publish assets --name=", "files diff .", "files diff --machine node_b --against asset_v3",
		"files pull assets --workspace ../ws", "files push --machine node_b", "files push . --machine node_b --changed-only=invalid",
		"files pull file --machine node_b --expect-sha256 abcd", "files inbox .", "files inbox --limit 1001",
		"files send .", "files send . --to s1 --machine node_b", "files list --offset -1", "files list --format yaml",
		"files diff . --against bad/id", "files push a b --machine node_b", "files list --machine=",
	} {
		if err := RunAIB(t.Context(), strings.Fields(args), nil, io.Discard); err == nil || strings.Contains(err.Error(), "active ForkSelf") {
			t.Errorf("expected argument error for %q, got %v", args, err)
		}
	}
	for _, cmd := range []string{"list", "diff", "pull", "push", "send", "publish", "inbox"} {
		var out bytes.Buffer
		if err := RunAIB(t.Context(), []string{"files", cmd, "--help"}, nil, &out); err != nil || !strings.Contains(out.String(), "Usage:") {
			t.Fatalf("%s --help: %q %v", cmd, out.String(), err)
		}
	}
}

func TestAIBWorkspaceCheckout(t *testing.T) {
	workspace := t.TempDir()
	t.Setenv("FORKSELF_RUNTIME_RELAY_KEY", "")
	t.Setenv("FORKSELF_SESSION_TOKEN", "asess_"+strings.Repeat("b", 32))
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, err := io.ReadAll(r.Body)
		if err != nil || string(body) != "{}" || r.Method != http.MethodPost || r.URL.Path != "/api/v1/runtime/workspace/checkout" || r.Header.Get("Idempotency-Key") == "" {
			t.Error("bad checkout request")
		}
		fmt.Fprintf(w, `{"workspace":{"id":%q,"logicalWorkspaceId":"logical_main","path":%q,"name":"Main","kind":"main","repos":[{"relPath":".","branch":"main"}]}}`, wsFixtureParent, workspace)
	}))
	defer server.Close()
	t.Setenv("FORKSELF_RUNTIME_ENDPOINT", server.URL)
	var out bytes.Buffer
	if err := RunAIB(t.Context(), []string{"workspace", "checkout"}, nil, &out); err != nil || !strings.Contains(out.String(), "logical_main") || !strings.Contains(out.String(), ".  main") {
		t.Fatal(err, out.String())
	}
}

func TestExplicitCheckoutUsesEmptyDirectoryInPlace(t *testing.T) {
	r, branch := workspaceFixture(t)
	initWorkspaceFixture(t, branch.OriginPath)
	target := filepath.Join(r.cfg.Roots[0], "live")
	if err := os.Mkdir(target, 0700); err != nil {
		t.Fatal(err)
	}
	before, err := os.Stat(target)
	if err != nil {
		t.Fatal(err)
	}
	ws := workspaceDisk{ID: wsFixtureParent, Kind: "main", Path: target}
	opts := map[string]any{"explicitCheckout": true, "repoManifest": map[string]any{"primaryRemoteUrl": branch.OriginPath, "defaultBranch": "main"}}
	writeFirstClassWorkspaceFixture(t, filepath.Join(target, "keep.txt"), "keep")
	if _, err := callWorkspace(t, r, "workspace_prepare", ws, opts); err == nil || !strings.Contains(err.Error(), "empty workspace") {
		t.Fatalf("non-empty checkout: %v", err)
	}
	requireWorkspaceFile(t, target, "keep.txt", "keep")
	if err := os.Remove(filepath.Join(target, "keep.txt")); err != nil {
		t.Fatal(err)
	}
	prepared, err := callWorkspace(t, r, "workspace_prepare", ws, opts)
	if err != nil {
		t.Fatal(err)
	}
	after, err := os.Stat(target)
	if err != nil || !os.SameFile(before, after) || !prepared.(workspaceDisk).HasGit {
		t.Fatal("checkout replaced the active directory or left it empty", err)
	}
	if data, err := os.ReadFile(filepath.Join(target, "tracked.txt")); err != nil || strings.TrimSpace(string(data)) != "base" {
		t.Fatal("checkout did not materialize expected Git contents", err)
	}
	writeFirstClassWorkspaceFixture(t, filepath.Join(target, "tracked.txt"), "modified")
	if _, err := callWorkspace(t, r, "workspace_prepare", ws, opts); err == nil {
		t.Fatal("checkout unexpectedly replaced an existing checkout")
	}
	requireWorkspaceFile(t, target, "tracked.txt", "modified")
}
