package platform

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"
)

func transferTestRuntime(t *testing.T) *Runtime {
	t.Helper()
	cfg := storageTestConfig("https://controller.test")
	r, err := NewRuntime(cfg, filepath.Join(t.TempDir(), "node-state.json"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { r.store.Close() })
	return r
}

func testTransferHash(data string) string {
	return fmt.Sprintf("%x", sha256.Sum256([]byte(data)))
}

func fixtureWorkspaceFile(t *testing.T, base, rel, value string) string {
	t.Helper()
	target := filepath.Join(base, filepath.FromSlash(rel))
	if err := os.MkdirAll(filepath.Dir(target), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(target, []byte(value), 0600); err != nil {
		t.Fatal(err)
	}
	return target
}

func fixtureTransferLink(t *testing.T, from, to string) {
	t.Helper()
	if err := os.Symlink(from, to); err != nil {
		if runtime.GOOS != "windows" {
			t.Fatal(err)
		}
		if out, err := exec.Command("cmd.exe", "/d", "/c", "mklink", "/J", to, from).CombinedOutput(); err != nil {
			t.Fatalf("create test junction: %v (%s)", err, out)
		}
	}
}

func TestReplicaCreationIsEmptyScopedAndIdempotent(t *testing.T) {
	r := transferTestRuntime(t)
	root := r.cfg.Roots[0]
	id := "ws_" + strings.Repeat("1", 32)
	base := filepath.Join(root, ".forkself", "projects", "proj_a", "workspaces", id)
	cmd := Command{Payload: map[string]any{"projectId": "proj_a", "scopeCwd": base, "cwd": base, "createDirectory": true}}
	if err := r.prepareEmptyReplica(cmd); err != nil {
		t.Fatal(err)
	}
	if entries, err := os.ReadDir(base); err != nil || len(entries) > 0 {
		t.Fatal("replica must start empty", entries, err)
	}
	existing := fixtureWorkspaceFile(t, base, "item.txt", "keep")
	if err := r.prepareEmptyReplica(cmd); err != nil {
		t.Fatal(err)
	}
	if b, err := os.ReadFile(existing); err != nil || string(b) != "keep" {
		t.Fatal("existing work modified", err)
	}
	for _, values := range []map[string]any{
		{"cwd": base, "projectId": "proj_a"},
		{"cwd": base, "projectId": "proj_b", "scopeCwd": base},
		{"cwd": root, "scopeCwd": root, "projectId": "proj_a"},
		{"cwd": base, "scopeCwd": base, "projectId": "proj_a", "repoManifest": map[string]any{}},
		{"cwd": base, "scopeCwd": base, "projectId": "proj_a", "worktree": true},
	} {
		if err := r.prepareEmptyReplica(Command{Payload: values}); err == nil {
			t.Fatalf("unsafe replica allowed: %v", values)
		}
	}
	victim := t.TempDir()
	fixtureTransferLink(t, victim, filepath.Join(root, ".forkself", "projects", "proj_b"))
	wrong := filepath.Join(root, ".forkself", "projects", "proj_b", "workspaces", id)
	if err := r.prepareEmptyReplica(Command{Payload: map[string]any{"cwd": wrong, "scopeCwd": wrong, "projectId": "proj_b"}}); err == nil {
		t.Fatal("created replica through link")
	}
	if entries, err := os.ReadDir(victim); err != nil || len(entries) > 0 {
		t.Fatal("wrote to link target", err)
	}
}

func TestWorkspaceManifestContentsAndBounds(t *testing.T) {
	r := transferTestRuntime(t)
	base := r.cfg.Roots[0]
	fixtureWorkspaceFile(t, base, "assets/empty.bin", "")
	a := fixtureWorkspaceFile(t, base, "assets/纹理/角色.bin", "one")
	fixtureWorkspaceFile(t, base, ".git/config", "private")
	fixtureWorkspaceFile(t, base, ".env", "private")
	fixtureWorkspaceFile(t, base, ".forkself/secret", "private")
	fixtureWorkspaceFile(t, base, ".aib-upload-part", "private")
	want := []workspaceManifestFile{{"assets/empty.bin", 0, testTransferHash("")}, {"assets/纹理/角色.bin", 3, testTransferHash("one")}}
	for _, tc := range []struct {
		path     string
		expected []workspaceManifestFile
		skipped  int
	}{
		{".", want, 4}, {"assets", want, 0}, {"assets/纹理/角色.bin", want[1:], 0}, {"missing/dir", nil, 0},
	} {
		files, skipped, err := r.workspaceManifest(t.Context(), base, tc.path)
		if err != nil || !slices.Equal(files, tc.expected) || skipped != tc.skipped {
			t.Fatalf("%s: %v skipped=%d err=%v", tc.path, files, skipped, err)
		}
	}
	info, err := os.Stat(a)
	if err != nil {
		t.Fatal(err)
	}
	fixtureWorkspaceFile(t, base, "assets/纹理/角色.bin", "two")
	if err := os.Chtimes(a, info.ModTime(), info.ModTime()); err != nil {
		t.Fatal(err)
	}
	files, _, err := r.workspaceManifest(t.Context(), base, "assets")
	if err != nil || len(files) != 2 || files[1].SHA256 != testTransferHash("two") {
		t.Fatal("equal size and time is insufficient", files, err)
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if _, _, err := r.workspaceManifest(ctx, base, "assets"); !errors.Is(err, context.Canceled) {
		t.Fatalf("cancellation: %v", err)
	}
	root, err := r.workspaceRoot(base)
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()
	for _, scan := range []*workspaceScan{{visited: manifestMaxEntries}, {files: make([]workspaceManifestFile, manifestMaxFiles)}, {bytes: manifestMaxBytes}} {
		scan.buf = make([]byte, 64)
		scan.sandbox = r.sandbox
		if err := scan.visit(t.Context(), root, ".", 0); storageErrorCode(err) != "MANIFEST_TOO_LARGE" {
			t.Fatalf("expected explicit limit, got %v", err)
		}
	}
}

func TestWorkspaceTransferRejectsEscapesAndPrivateFiles(t *testing.T) {
	r := transferTestRuntime(t)
	base := r.cfg.Roots[0]
	victim := t.TempDir()
	target := fixtureWorkspaceFile(t, victim, "secret", "hidden")
	linked := filepath.Join(base, "linked")
	fixtureTransferLink(t, victim, linked)
	if err := os.Link(target, filepath.Join(base, "hardlink")); err != nil {
		t.Fatal(err)
	}
	for _, rel := range []string{"..", "../secret", "a/../b", "a//b", "/abs", "C:/path", "folder:stream", "dir\\a", ".git/config", ".ENV.local", ".aib-worktrees/other", "linked", "linked/secret", "hardlink"} {
		if _, _, err := r.workspaceManifest(t.Context(), base, rel); err == nil {
			t.Errorf("unsafe manifest allowed: %s", rel)
		}
		req := storageRequest{BasePath: base, RelPath: rel, Length: 6, SHA256: testTransferHash("hidden")}
		if read, err := r.readWorkspaceTransfer(t.Context(), req); err == nil {
			read.Close()
			t.Errorf("unsafe read allowed: %s", rel)
		}
		if w, err := r.prepareWorkspaceTransfer(t.Context(), req); err == nil {
			w.Close()
			t.Errorf("unsafe write allowed: %s", rel)
		}
	}
	if files, n, err := r.workspaceManifest(t.Context(), base, "."); err != nil || len(files) > 0 || n != 2 {
		t.Fatalf("links listed: %v %v skipped=%d", files, err, n)
	}
	for _, dir := range []string{linked, victim, r.cfg.StorageDir} {
		if _, _, err := r.workspaceManifest(t.Context(), dir, "."); err == nil {
			t.Fatalf("unsafe workspace base: %s", dir)
		}
	}
}

func TestWorkspaceTransferPreservesConcurrentEdits(t *testing.T) {
	r := transferTestRuntime(t)
	base := r.cfg.Roots[0]
	target := fixtureWorkspaceFile(t, base, "file", "old")
	check := func(want string) {
		t.Helper()
		data, err := os.ReadFile(target)
		if err != nil || string(data) != want {
			t.Fatalf("want %q got %q %v", want, data, err)
		}
	}
	req := storageRequest{BasePath: base, RelPath: "file", SHA256: testTransferHash("new"), Length: 3}
	if _, err := r.prepareWorkspaceTransfer(t.Context(), storageRequest{BasePath: base, RelPath: "file", SHA256: req.SHA256, Length: 3, Overwrite: true}); err == nil {
		t.Fatal("overwrite flag must not bypass the expected digest")
	}
	if _, err := r.prepareWorkspaceTransfer(t.Context(), req); !errors.Is(err, errWorkspaceConflict) {
		t.Fatal("overwrite without expected digest", err)
	}
	if _, err := r.readWorkspaceTransfer(t.Context(), req); !errors.Is(err, errWorkspaceConflict) {
		t.Fatal("stale read", err)
	}
	req.ExpectedSHA256 = testTransferHash("old")
	req.Overwrite = true
	prepare := func() *storageWrite {
		t.Helper()
		w, err := r.prepareWorkspaceTransfer(t.Context(), req)
		if err != nil {
			t.Fatal(err)
		}
		return w
	}
	write := func(w *storageWrite, body string) error {
		t.Helper()
		_, err := w.WriteStreamAtomic(t.Context(), strings.NewReader(body))
		if e := w.Close(); e != nil {
			t.Fatal(e)
		}
		return err
	}
	for _, bad := range []string{"bad", "ne", "new data"} {
		if err := write(prepare(), bad); !errors.Is(err, errWorkspaceConflict) {
			t.Errorf("accepted incorrect bytes: %s, %v", bad, err)
		}
		check("old")
	}
	upload := prepare()
	fixtureWorkspaceFile(t, base, "file", "edited")
	if err := write(upload, "new"); !errors.Is(err, errWorkspaceConflict) {
		t.Fatal("accepted changed destination", err)
	}
	check("edited")
	req.ExpectedSHA256 = testTransferHash("edited")
	first, second := prepare(), prepare()
	if err := write(first, "new"); err != nil {
		t.Fatal(err)
	}
	if err := write(second, "new"); !errors.Is(err, errWorkspaceConflict) {
		t.Fatal("stale writer", err)
	}
	check("new")
	if items, err := os.ReadDir(base); err != nil || len(items) != 1 {
		t.Fatal("pending temp files", items, err)
	}
}

func TestWorkspaceRelayManifestReadAndWrite(t *testing.T) {
	r := transferTestRuntime(t)
	payload := strings.Repeat("binary\x00", 100000)
	digest := testTransferHash(payload)
	stream := make(chan []byte, 1)
	receipts := make(chan storageReceipt, 1)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		switch req.Method + " " + req.URL.Path {
		case "GET /put":
			io.WriteString(w, payload)
		case "POST /put/complete":
			var receipt storageReceipt
			if err := json.NewDecoder(req.Body).Decode(&receipt); err != nil {
				t.Error(err)
			}
			receipts <- receipt
		case "POST /get":
			data, err := io.ReadAll(req.Body)
			if err != nil {
				t.Error(err)
			}
			stream <- data
		default:
			t.Error("unexpected transfer endpoint", req.URL.Path)
			http.NotFound(w, req)
		}
	}))
	defer server.Close()
	relay := storageRelay{runtime: r, client: server.Client(), transfersURL: server.URL + "/"}
	req := storageRequest{BasePath: r.cfg.Roots[0], RelPath: "assets/sub/file", Length: int64(len(payload)), SHA256: digest}
	run := func(op, id string) storageResponse {
		t.Helper()
		req.Op, req.TransferID = op, id
		var got storageResponse
		err := relay.handle(t.Context(), t.Context(), req, func(res storageResponse) error { got = res; return nil })
		if err != nil || !got.OK {
			t.Fatal(op, got, err)
		}
		return got
	}
	run("workspace_write", "put")
	select {
	case res := <-receipts:
		if !res.OK || res.Size != req.Length || res.SHA256 != digest {
			t.Fatal(res)
		}
	default:
		t.Fatal("missing workspace write receipt")
	}
	list := run("workspace_manifest", "")
	if list.Files == nil || len(*list.Files) != 1 || (*list.Files)[0].SHA256 != digest {
		t.Fatal(list)
	}
	read := run("workspace_read", "get")
	if read.Entry == nil || read.Entry.Size != req.Length {
		t.Fatal(read)
	}
	select {
	case data := <-stream:
		if !bytes.Equal(data, []byte(payload)) {
			t.Fatal("stream mismatch")
		}
	default:
		t.Fatal("missing workspace data")
	}
}
