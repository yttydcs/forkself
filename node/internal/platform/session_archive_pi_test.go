package platform

import (
	"bytes"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestNativeOnlyPiVolumeRestoreAndReclaim(t *testing.T) {
	oldHome := t.TempDir()
	t.Setenv("PI_CODING_AGENT_DIR", oldHome)
	const rel = "--workspace-recruitment--/2026-01-01_fixture.jsonl"
	source := filepath.Join(oldHome, "sessions", filepath.FromSlash(rel))
	random := make([]byte, 1200<<10)
	rand.Read(random)
	history := `{"type":"message","message":{"role":"assistant","content":"` + base64.StdEncoding.EncodeToString(random) + `"}}` + "\n"
	writeFirstClassWorkspaceFixture(t, source, history)
	writeFirstClassWorkspaceFixture(t, filepath.Join(oldHome, "sessions", "other", filepath.Base(source)), "different history")
	stale := t.TempDir()
	writeFirstClassWorkspaceFixture(t, filepath.Join(stale, "notes.txt"), "old version")
	full, err := packSessionArchive(t.Context(), stale, "pi", source)
	if err != nil {
		t.Fatal(err)
	}

	r, open := reclaimRuntime(t, 1)
	profile := nativeProfile(t, "native-pi")
	profile.Protocol = "pi-rpc"
	r.cfg.Harnesses = []HarnessConfig{profile}
	r.accounts = newAccountSyncFixture(t).engine
	newHome := t.TempDir()
	t.Setenv("PI_CODING_AGENT_DIR", newHome)
	target := filepath.Join(newHome, "sessions", filepath.FromSlash(rel))
	cwd := r.cfg.Roots[0]
	writeFirstClassWorkspaceFixture(t, filepath.Join(cwd, "notes.txt"), "live edit")
	large := filepath.Join(cwd, "assets.bin")
	writeFirstClassWorkspaceFixture(t, large, "")
	if err := os.Truncate(large, 17<<20); err != nil {
		t.Fatal(err)
	}
	var uploads atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if req.Method == http.MethodGet {
			_, _ = w.Write(full)
			return
		}
		body, err := io.ReadAll(req.Body)
		if err != nil || len(body) <= 1<<20 {
			t.Errorf("missing large history: %d bytes, %v", len(body), err)
		}
		files, meta, err := decodeSessionArchive(body)
		if err != nil || meta.NativeID != target || len(files) != 2 || string(files["native/"+rel].data) != history {
			t.Errorf("wrong native-only archive: %v, %d entries, %v", meta, len(files), err)
		}
		uploads.Add(1)
	}))
	defer server.Close()
	r.client = NewClient(server.URL, r.store)
	r.client.http.Transport = catalogHTTPTransport(func(req *http.Request) (*http.Response, error) {
		deadline, ok := req.Context().Deadline()
		if remaining := time.Until(deadline); !ok || remaining < 75*time.Second || remaining > 90*time.Second {
			t.Errorf("expected bounded native archive deadline for %s, got %s", req.Method, remaining)
		}
		return http.DefaultTransport.RoundTrip(req)
	})
	nativeClient := r.client.sessionArchiveClient("native_only")
	if nativeClient.http.CheckRedirect == nil || nativeClient.http.CheckRedirect(nil, nil) == nil {
		t.Fatal("native archive request must still reject redirects")
	}
	open.Payload = map[string]any{
		"harnessId": profile.ID, "cwd": cwd, "projectId": "project-test", "scopeCwd": cwd,
		"workspace":      workspaceDisk{ID: wsFixtureParent, Kind: "main", Path: cwd},
		"persistArchive": true, "archiveMode": "native_only", "restoreArchive": true,
		"resumeSessionId": source, "suppressReplay": true,
	}
	if err := r.execute(open); err != nil {
		t.Fatal(err)
	}
	if got := r.sessions[open.SessionID].nativeSessionID; got != target {
		t.Fatalf("Pi opened %q instead of the relocated session %q", got, target)
	}
	requireWorkspaceFile(t, cwd, "notes.txt", "live edit")
	requireWorkspaceFile(t, filepath.Dir(target), filepath.Base(target), history)
	other := filepath.Join(newHome, "sessions", "other", filepath.Base(source))
	if _, err := os.Stat(other); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("restored another project's Pi history", err)
	}
	writeFirstClassWorkspaceFixture(t, other, "not this session")
	if err := r.execute(Command{Type: "message", SessionID: open.SessionID, Payload: map[string]any{"text": "continue"}}); err != nil || uploads.Load() != 1 {
		t.Fatal("turn did not archive native history independently of workspace size", err)
	}
	if err := os.Rename(target, target+".saved"); err != nil {
		t.Fatal(err)
	}
	reclaim := Command{Type: "reclaim", SessionID: open.SessionID}
	if err := r.execute(reclaim); err == nil || uploads.Load() != 1 || r.sessions[open.SessionID] == nil {
		t.Fatal("lost native history must not overwrite the last good archive or release the session")
	}
	if err := os.Rename(target+".saved", target); err != nil {
		t.Fatal(err)
	}
	if err := r.execute(reclaim); err != nil || uploads.Load() != 2 {
		t.Fatal("failed to reclaim after recovering history", err)
	}
	if r.client.http.Timeout != 15*time.Second || r.client.sessionArchiveClient("") != r.client {
		t.Fatal("native archive timeout leaked to regular requests")
	}
}

func TestNativeOnlyPiLargeHistoryAcrossWorkers(t *testing.T) {
	oldHome := t.TempDir()
	t.Setenv("PI_CODING_AGENT_DIR", oldHome)
	rel := filepath.Join("sessions", "--workspace-project--", "history.jsonl")
	source := filepath.Join(oldHome, rel)
	writeFirstClassWorkspaceFixture(t, source, "")
	history := bytes.Repeat([]byte("x"), 53<<20)
	offset := copy(history, `{"type":"message","message":{"role":"assistant","content":"`)
	random := make([]byte, 37<<20)
	rand.Read(random)
	base64.StdEncoding.Encode(history[offset:], random)
	const end = `"}}` + "\n"
	copy(history[len(history)-len(end):], end)
	if err := os.WriteFile(source, history, 0600); err != nil {
		t.Fatal(err)
	}
	want := sha256.Sum256(history)
	if _, _, err := readWorkspaceFile(source); err == nil {
		t.Fatal("native history size limit leaked into ordinary workspace reads")
	}
	raw, err := packSessionArchiveMode(t.Context(), "", "pi", source, "native_only")
	if err != nil {
		t.Fatal(err)
	}
	if len(raw) < 37<<20 || len(raw) > 64<<20 {
		t.Fatalf("expected a large compressed native archive, got %d bytes", len(raw))
	}
	t.Logf("native archive: %d bytes compressed", len(raw))
	if _, err := packSessionArchive(t.Context(), t.TempDir(), "pi", source); err == nil || !strings.Contains(err.Error(), "compressed session archive exceeds") {
		t.Fatalf("full archive did not enforce the 32 MiB limit: %v", err)
	}
	r, open := reclaimRuntime(t, 1)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if req.Method == http.MethodPut {
			hash := sha256.New()
			if _, err := io.Copy(hash, req.Body); err != nil {
				t.Error(err)
			}
			expected := sha256.Sum256(raw)
			if !bytes.Equal(hash.Sum(nil), expected[:]) {
				t.Error("large session upload changed in transit")
			}
			return
		}
		w.Header().Set("Content-Type", "application/gzip")
		w.Header().Set("Content-Length", strconv.Itoa(len(raw)))
		_, _ = w.Write(raw)
	}))
	defer server.Close()
	client := NewClient(server.URL, r.store).sessionArchiveClient("native_only")
	if _, err := client.sessionArchive(t.Context(), open.SessionID, raw); err != nil {
		t.Fatal(err)
	}
	received, err := client.sessionArchive(t.Context(), open.SessionID, nil)
	if err != nil {
		t.Fatal(err)
	}
	newHome := t.TempDir()
	t.Setenv("PI_CODING_AGENT_DIR", newHome)
	target, err := restoreSessionArchiveMode(t.Context(), received, t.TempDir(), "pi", source, "native_only")
	if err != nil || target != filepath.Join(newHome, rel) {
		t.Fatalf("restore Pi history on another worker: %q, %v", target, err)
	}
	restored, err := os.ReadFile(target)
	if err != nil || sha256.Sum256(restored) != want {
		t.Fatalf("Pi history changed after relocation: %v", err)
	}
	// Even with a single native file, the archive must also fit its metadata.
	if err := os.Truncate(target, maxArchiveExtracted); err != nil {
		t.Fatal(err)
	}
	if _, err := packSessionArchiveMode(t.Context(), "", "pi", target, "native_only"); err == nil || !strings.Contains(err.Error(), "extracted size/file limits") {
		t.Fatalf("expected extracted budget check for file plus metadata, got %v", err)
	}
}

func TestNativeOnlyPiHistoryBoundaries(t *testing.T) {
	home := t.TempDir()
	t.Setenv("PI_CODING_AGENT_DIR", home)
	native := filepath.Join(home, "sessions", "project", "new.jsonl")
	usage := archiveUsage{allowEmptyPi: true}
	raw, err := usage.pack(t.Context(), "", "pi", native, "native_only")
	if err != nil {
		t.Fatal("new Pi session without a turn", err)
	}
	if files, _, err := decodeSessionArchive(raw); err != nil || len(files) != 1 {
		t.Fatal("empty Pi session should have metadata only", err)
	}
	if _, err := usage.pack(t.Context(), "", "pi", filepath.Join(home, "auth.json"), "native_only"); err == nil {
		t.Fatal("accepted a Pi session path outside its history root")
	}
	writeFirstClassWorkspaceFixture(t, native, "")
	if _, err := packSessionArchiveMode(t.Context(), "", "pi", native, "native_only"); err == nil {
		t.Fatal("accepted an empty file for an existing Pi conversation")
	}
	if err := os.Truncate(native, maxArchiveNativeFile+1); err != nil {
		t.Fatal(err)
	}
	if _, err := packSessionArchiveMode(t.Context(), "", "pi", native, "native_only"); err == nil {
		t.Fatal("accepted a highly compressible oversized session")
	}
	if _, err := restorePiHistory(t.TempDir(), native, native, map[string]archiveFile{"native/other/new.jsonl": {data: []byte("wrong")}}); err == nil {
		t.Fatal("a same-name file cannot replace missing history")
	}
}

func TestNativeOnlyRestoreRequiresExistingVolume(t *testing.T) {
	r, cmd := reclaimRuntime(t, 1)
	const project = "project-test"
	cwd := filepath.Join(r.cfg.Roots[0], ".forkself", "projects", project, "workspaces", wsFixtureParent)
	cmd.Payload["projectId"], cmd.Payload["cwd"], cmd.Payload["scopeCwd"] = project, cwd, cwd
	cmd.Payload["workspace"] = workspaceDisk{ID: wsFixtureParent, Kind: "main", Path: cwd}
	cmd.Payload["persistArchive"], cmd.Payload["archiveMode"] = true, "native_only"
	cmd.Payload["restoreArchive"], cmd.Payload["createDirectory"] = true, true
	if err := r.execute(cmd); err == nil {
		t.Fatal("restored onto an absent workspace")
	}
	if _, err := os.Stat(cwd); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("created a missing workspace on restore", err)
	}
	delete(cmd.Payload, "restoreArchive")
	if err := r.execute(cmd); err != nil {
		t.Fatal("fresh open must still support creating the workspace", err)
	}
}
