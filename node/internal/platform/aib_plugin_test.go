package platform

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
)

func TestAIBPluginDev(t *testing.T) {
	deliveryEnv(t)
	dir := t.TempDir()
	want := map[string]string{
		"manifest.json": `{"id":"demo","name":"示例","version":"1.0.0","type":"preview","extensions":["abc"],"entry":"index.html"}`,
		"index.html":    "<!doctype html><p>你好</p>",
	}
	for name, content := range want {
		fixtureWorkspaceFile(t, dir, name, content)
	}
	fixtureWorkspaceFile(t, dir, ".env", "private")
	fixtureWorkspaceFile(t, dir, "src/main.js", "source")
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if req.Method != "POST" || req.URL.RequestURI() != "/api/v1/runtime/files/deliver" ||
			req.Header.Get("Authorization") != "Bearer asess_delivery_test" || req.Header.Get("Idempotency-Key") == "" {
			t.Error("expected an idempotent current-session file delivery")
		}
		var payload struct {
			Name string `json:"name"`
			Data []byte `json:"contentBase64"`
		}
		d := json.NewDecoder(req.Body)
		d.DisallowUnknownFields()
		if err := d.Decode(&payload); err != nil || payload.Name != "preview.fsplugin.zip" {
			t.Errorf("invalid attachment %q: %v", payload.Name, err)
			return
		}
		r, err := zip.NewReader(bytes.NewReader(payload.Data), int64(len(payload.Data)))
		if err != nil || len(r.File) != len(want) {
			t.Errorf("invalid plugin archive: %v", err)
			return
		}
		for name, content := range want {
			f, err := r.Open(name)
			if err != nil {
				t.Error(err)
				return
			}
			got, err := io.ReadAll(f)
			f.Close()
			if err != nil || string(got) != content {
				t.Errorf("incorrect %s: %v", name, err)
			}
		}
		w.WriteHeader(http.StatusCreated)
		fmt.Fprintf(w, `{"attachment":{"assetId":"asset_demo","name":%q,"size":%d,"mediaType":"application/zip"}}`, payload.Name, len(payload.Data))
	}))
	defer srv.Close()
	t.Setenv("FORKSELF_RUNTIME_ENDPOINT", srv.URL)
	for _, format := range []string{"compact", "json"} {
		var out bytes.Buffer
		if err := RunAIB(t.Context(), []string{"plugin", "dev", dir, "--format", format}, nil, &out); err != nil {
			t.Fatal(err)
		}
		if !strings.Contains(out.String(), "asset_demo") || !strings.Contains(out.String(), "preview.fsplugin.zip") ||
			strings.Contains(out.String(), dir) || json.Valid(out.Bytes()) != (format == "json") {
			t.Fatalf("unexpected receipt %q", out.String())
		}
	}
}

func TestAIBPluginDevChecks(t *testing.T) {
	deliveryEnv(t)
	srv := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {
		t.Error("invalid plugin calls must not send a request")
	}))
	defer srv.Close()
	t.Setenv("FORKSELF_RUNTIME_ENDPOINT", srv.URL)
	for _, args := range [][]string{{"--help"}, {"plugin", "--help"}, {"plugin", "dev", "--help"}} {
		var out bytes.Buffer
		if err := RunAIB(t.Context(), args, nil, &out); err != nil || !strings.Contains(out.String(), "forkself plugin dev DIR") {
			t.Fatalf("missing help for %v: %v", args, err)
		}
	}
	dir := t.TempDir()
	reject := func(args ...string) {
		t.Helper()
		if err := RunAIB(t.Context(), append([]string{"plugin"}, args...), nil, io.Discard); err == nil {
			t.Fatalf("accepted %v", args)
		}
	}
	reject("dev")
	reject("dev", dir)
	fixtureWorkspaceFile(t, dir, "index.html", "<p>test</p>")
	fixtureWorkspaceFile(t, dir, "manifest.json", strings.Repeat(" ", (8<<10)+1))
	if _, err := packagePreviewPlugin(dir); err == nil || !strings.Contains(err.Error(), "8 KiB") {
		t.Fatalf("expected the actual manifest size limit, got %v", err)
	}
	for _, content := range []string{"", "null", "[]", "{", "{\"name\":\"\xff\"}", "{}" + strings.Repeat(" ", 8<<10)} {
		fixtureWorkspaceFile(t, dir, "manifest.json", content)
		reject("dev", dir)
	}
	fixtureWorkspaceFile(t, dir, "manifest.json", "{}")
	for _, content := range []string{"", "\xff", "\x00", strings.Repeat("a", 1<<20+1)} {
		fixtureWorkspaceFile(t, dir, "index.html", content)
		reject("dev", dir)
	}
	fixtureWorkspaceFile(t, dir, "index.html", "<p>test</p>")
	reject("install", dir)
	reject("dev", "file:///dir")
	reject("dev", dir, dir)
	reject("dev", dir, "--format", "xml")
	reject("dev", dir, "--project", "p")
	reject("dev", dir, "--install")
	link := filepath.Join(t.TempDir(), "linked")
	fixtureTransferLink(t, dir, link)
	reject("dev", link)
	t.Setenv("FORKSELF_RUN_ID", "run_script")
	reject("dev", dir)
	t.Setenv("FORKSELF_RUN_ID", "")
	t.Setenv("FORKSELF_SESSION_TOKEN", "amem_personal")
	reject("dev", dir)
	t.Setenv("FORKSELF_SESSION_TOKEN", "")
	reject("dev", dir)
}
