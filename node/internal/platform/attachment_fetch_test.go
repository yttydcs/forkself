package platform

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func attachmentFetchPayload(cwd, dest, name string) map[string]any {
	return map[string]any{
		"sessionId": "historical", "sourceEventId": "reply", "cwd": cwd,
		"harnessId": "codex", "nativeSessionId": "", "destination": dest,
		"name": name, "maxBytes": int64(16 << 20),
	}
}

func TestFetchAttachmentSessionlessUpload(t *testing.T) {
	const name = "结果 + 1.json"
	text := `{"result":"` + strings.Repeat("a", 1<<20) + `"}`
	var uploads atomic.Int32
	peer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		uploads.Add(1)
		if req.Method != http.MethodPost || req.URL.Path != "/api/v1/node/commands/cmd_fetch/attachment" ||
			req.Header.Get("Authorization") != "Bearer synthetic-batch-token" || req.Header.Get("Content-Type") != "application/json" {
			t.Error("unexpected upload route or missing credentials")
		}
		var file struct {
			Name string `json:"name"`
			Data []byte `json:"contentBase64"`
		}
		decoder := json.NewDecoder(req.Body)
		decoder.DisallowUnknownFields()
		if err := decoder.Decode(&file); err != nil || file.Name != name || string(file.Data) != text {
			t.Errorf("wrong attachment upload: %q, %d bytes, %v", file.Name, len(file.Data), err)
		}
		fmt.Fprint(w, `{"attachment":{"assetId":"asset_1","name":"private-name.json","mediaType":"application/json"}}`)
	}))
	defer peer.Close()
	r := transferTestRuntime(t)
	cwd := filepath.Join(r.cfg.Roots[0], ".forkself", "projects", "project_a", "workspaces", "ws_"+strings.Repeat("b", 32))
	path := autoDeliveryFixture(t, cwd, "out/"+name, text)
	mtime := time.Now().Add(-24 * time.Hour)
	if err := os.Chtimes(path, mtime, mtime); err != nil {
		t.Fatal(err)
	}
	if _, _, err := readAutoDeliveryFile(cwd, "codex", "", path, mtime.Add(-time.Hour), time.Now(), int64(len(text))); !errors.Is(err, errAutoDeliveryType) {
		t.Fatal("manual format was enabled for automatic delivery", err)
	}
	if err := r.store.Enroll("machine-batch", "synthetic-batch-token"); err != nil {
		t.Fatal(err)
	}
	r.client = NewClient(peer.URL, r.store)
	ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
	r.ctx = ctx
	defer func() { cancel(); r.wg.Wait() }()
	c := Command{ID: "cmd_fetch", MachineID: "machine-batch", Type: "fetch_attachment", Payload: attachmentFetchPayload(cwd, "out/结果%20+%201.json", name)}
	c.Payload["maxBytes"] = float64(len(text))
	for _, invalid := range []Command{
		{Type: c.Type, ID: c.ID, MachineID: "other", Payload: c.Payload},
		{Type: c.Type, ID: c.ID, MachineID: c.MachineID, SessionID: "bad", Payload: c.Payload},
	} {
		if err := r.dispatch(invalid); err == nil {
			t.Fatal("accepted a foreign or session-scoped fetch")
		}
	}
	if err := r.dispatch(c); err != nil {
		t.Fatal(err)
	}
	for {
		if item, ok := r.store.First(); ok {
			if item.Path != "/machines/machine-batch/commands/cmd_fetch/result" || string(item.Body) != `{"data":{"assetId":"asset_1"},"ok":true}` {
				t.Fatalf("unexpected fetch ACK: %.200s", item.Body)
			}
			break
		}
		select {
		case err := <-r.fatal:
			t.Fatal(err)
		case <-ctx.Done():
			t.Fatal("fetch did not complete")
		case <-time.After(5 * time.Millisecond):
		}
	}
	if err := r.dispatch(c); err != nil {
		t.Fatal(err)
	}
	r.store.mu.Lock()
	record := r.store.data.Commands[c.ID]
	r.store.mu.Unlock()
	if uploads.Load() != 1 || !record.Complete || record.InspectionAt == 0 {
		t.Fatal("fetch did not use the durable read command cache")
	}
}

func TestFetchAttachmentUploadFailureIsPrivate(t *testing.T) {
	peer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		switch req.URL.Path {
		case "/api/v1/node/commands/denied/attachment":
			w.WriteHeader(http.StatusForbidden)
			fmt.Fprint(w, `{"error":{"message":"server-private upload details"}}`)
		case "/api/v1/node/commands/invalid/attachment":
			fmt.Fprint(w, `{"attachment":{"assetId":"../private/path"}}`)
		default:
			t.Error("rejected request reached the upload endpoint")
		}
	}))
	defer peer.Close()
	r := transferTestRuntime(t)
	r.ctx = t.Context()
	r.client = NewClient(peer.URL, batchStore(t, peer.URL))
	root := r.cfg.Roots[0]
	autoDeliveryFixture(t, root, "report.md", "# Report")
	for _, id := range []string{"denied", "invalid"} {
		data, err := r.fetchAttachment(Command{ID: id, Payload: attachmentFetchPayload(root, "report.md", "report.md")})
		if data != nil || !errors.Is(err, errAttachmentUpload) {
			t.Fatalf("unsafe upload error %v or ACK %+v", err, data)
		}
	}
	if data, err := r.fetchAttachment(Command{ID: "unsafe", Payload: attachmentFetchPayload(root, "../report.md", "report.md")}); err == nil || data != nil {
		t.Fatal("accepted unsafe path")
	}
}

func TestFetchAttachmentManualFiles(t *testing.T) {
	r := transferTestRuntime(t)
	root := r.cfg.Roots[0]
	for name, content := range map[string]string{
		"report.md": "# Report", "data.CSV": "name\nvalue", "note.txt": "hello", "data.tsv": "a\tb",
		"sample.png": "\x89PNG\r\n\x1a\n", "photo.jpg": "\xff\xd8\xff", "report.pdf": "%PDF-1.5",
		"project.zip": "PK\x03\x04", "slides.pptx": "PK\x03\x04", "text.docx": "PK\x03\x04", "sheet.xlsx": "PK\x03\x04",
		"main.go": "package main\n", "app.tsx": "const n = 123", "test.html": "<!DOCTYPE html><p>hello</p>",
		"data.xml": `<?xml version="1.0"?><root/>`, "sample.toml": "title = \"example\"\n",
		"sample.mp3": "ID3\x04", "voice.wav": "RIFF1234WAVE", "voice.ogg": "OggS\x00",
		"video.mp4": "\x00\x00\x00\x10ftypmp42\x00\x00\x00\x00", "video.webm": "\x1a\x45\xdf\xa3",
	} {
		path := autoDeliveryFixture(t, root, "files/"+name, content)
		got, data, err := r.readFetchedAttachment(attachmentFetchPayload(root, autoDeliveryURL(path), name))
		if err != nil || got != name || string(data) != content {
			t.Errorf("failed to fetch %s: %s, %v", name, got, err)
		}
	}
}

func TestFetchAttachmentInlinePreview(t *testing.T) {
	r := transferTestRuntime(t)
	root := r.cfg.Roots[0]
	const png = "\x89PNG\r\n\x1a\n"
	preview := func(name string) map[string]any {
		p := attachmentFetchPayload(root, name, name)
		p["inlinePreview"] = true
		return p
	}
	for name, content := range map[string]string{
		"chart.PNG": png, "photo.jpg": "\xff\xd8\xff", "pic.jpeg": "\xff\xd8\xff",
		"anim.gif": "GIF89a", "image.webp": "RIFF1234WEBPVP8 ",
	} {
		autoDeliveryFixture(t, root, name, content)
		got, data, err := r.readFetchedAttachment(preview(name))
		if err != nil || got != name || string(data) != content {
			t.Errorf("inline preview %s failed: %v", name, err)
		}
	}
	for name, content := range map[string]string{
		"note.md": "# Test", "audit.json": "{}", "test.mjs": "export default 1", "report.pdf": "%PDF-1.5",
		"vector.svg": "<svg/>", "video.webm": "\x1a\x45\xdf\xa3", "fake.jpg": png, "fake.png": "private",
	} {
		autoDeliveryFixture(t, root, name, content)
		if _, data, err := r.readFetchedAttachment(preview(name)); !errors.Is(err, errAttachmentFormat) || data != nil {
			t.Errorf("accepted inline preview of %s: %v", name, err)
		}
	}
	p := preview("note.md")
	p["inlinePreview"] = false
	if _, data, err := r.readFetchedAttachment(p); err != nil || string(data) != "# Test" {
		t.Fatal("manual fetch failed", err)
	}
	for _, bad := range []any{"true", nil, 1} {
		p["inlinePreview"] = bad
		if _, data, err := r.readFetchedAttachment(p); !errors.Is(err, errAttachmentRequest) || data != nil {
			t.Fatal("accepted invalid preview flag", bad)
		}
	}
	p = preview("chart.PNG")
	p["maxBytes"] = len(png) - 1
	if _, data, err := r.readFetchedAttachment(p); err == nil || data != nil {
		t.Fatal("ignored lower controller size limit")
	}
	if err := os.Truncate(filepath.Join(root, "chart.PNG"), (16<<20)+1); err != nil {
		t.Fatal(err)
	}
	p["maxBytes"] = 64 << 20
	if _, data, err := r.readFetchedAttachment(p); err == nil || data != nil {
		t.Fatal("preview exceeded 16 MiB")
	}
}

func TestFetchAttachmentPrivateAndInvalidFiles(t *testing.T) {
	r := transferTestRuntime(t)
	root := r.cfg.Roots[0]
	cwd := filepath.Join(root, "work")
	path := autoDeliveryFixture(t, cwd, "report.md", "valid")
	other := autoDeliveryFixture(t, root, "other/report.md", "private")
	deny := func(p map[string]any) {
		t.Helper()
		name, data, err := r.readFetchedAttachment(p)
		if err == nil || name != "" || data != nil || strings.Contains(err.Error(), root) || strings.Contains(err.Error(), "report.md") {
			t.Errorf("unsafe fetch or nonprivate error for %v: %q, %d bytes, %v", p, name, len(data), err)
		}
	}
	for rel, content := range map[string]string{
		".env.json": "{}", ".git/log.json": "{}", "auth.json": "{}", "credentials.json": "{}", "privateKey.json": "{}",
		"keys/data.json": "{}", "secrets.json": "{}", "password.txt": "private", "config.json": `{"access_token":"sensitive"}`,
		"dump.ini": "apiKey = confidential", "settings.yaml": "client_secret: confidential", "logs.log": "Authorization: Bearer confidential",
		"registry.json": `{"auths":{"example.test":{"auth":"encoded"}}}`, "cli.log": "bearer 123456789012345",
		"misc.txt": "ghp_abcdefgh12345678", "client.json": `{"secretKey":"example"}`,
		"sample.ts": "-----BEGIN RSA PRIVATE KEY-----", "connection.txt": "https://user:pass@host/path",
		"report.svg": "<svg/>", "app.exe": "msg", "fake.png": "hello", "fake.mp3": "RIFF1234WAVE", "fake.mp4": "none",
		"binary.js": "\x00raw", "bad.sql": "\xff", "invalid.ini": "a\x01b", "renamed.log": "%PDF-1.6",
	} {
		autoDeliveryFixture(t, cwd, rel, content)
		deny(attachmentFetchPayload(cwd, rel, filepath.Base(rel)))
	}
	for _, dest := range []string{other, autoDeliveryURL(other), "../work/report.md", "%2e%2e/work/report.md", "https://host/report.md", "file://host/report.md", "//host/report.md", "report.md#L1", "report.md?download", "report.md:foo", "missing/report.md", "report.md/"} {
		deny(attachmentFetchPayload(cwd, dest, "report.md"))
	}
	for _, outside := range []string{r.cfg.StorageDir, r.cfg.CacheDir, t.TempDir()} {
		autoDeliveryFixture(t, outside, "report.md", "private")
		deny(attachmentFetchPayload(outside, "report.md", "report.md"))
	}
	for _, dir := range []string{"secrets", ".private", "credentials"} {
		hidden := filepath.Join(root, dir)
		autoDeliveryFixture(t, hidden, "report.md", "private")
		deny(attachmentFetchPayload(hidden, "report.md", "report.md"))
	}
	for key, invalid := range map[string][]any{
		"cwd": {cwd + string(filepath.Separator) + "../work", true, "."}, "harnessId": {"../codex", false},
		"nativeSessionId": {true, nil}, "name": {"REPORT.md", "other.md", "../report.md", ""},
		"maxBytes": {0, -1, 1, 1.2, maxFetchedAttachmentBytes + 1, nil, "5"}, "report.md": {true},
	} {
		for _, value := range invalid {
			p := attachmentFetchPayload(cwd, "report.md", "report.md")
			p[key] = value
			deny(p)
		}
	}
	fixtureTransferLink(t, filepath.Dir(other), filepath.Join(cwd, "alias"))
	deny(attachmentFetchPayload(cwd, "alias/report.md", "report.md"))
	deny(attachmentFetchPayload(filepath.Join(cwd, "alias"), "report.md", "report.md"))
	if err := os.Link(path, filepath.Join(cwd, "hard.md")); err != nil {
		t.Fatal(err)
	}
	deny(attachmentFetchPayload(cwd, "hard.md", "hard.md"))
	deny(attachmentFetchPayload(cwd, "report.md", "report.md"))
	volume := filepath.VolumeName(cwd) + string(filepath.Separator)
	systemDirs := []string{"etc", "proc/1", "sys", "dev", "private/etc", "var/log"}
	if filepath.Separator == '\\' {
		systemDirs = []string{"Windows/System32", "ProgramData", "Program Files"}
		if !validFetchDirectory(filepath.Join(volume, "dev", "project")) {
			t.Fatal("rejected a Windows development directory")
		}
	}
	for _, dir := range systemDirs {
		if validFetchDirectory(filepath.Join(volume, dir)) {
			t.Errorf("allowed system path %s", dir)
		}
	}
}

func TestFetchAttachmentNativeOutput(t *testing.T) {
	r := transferTestRuntime(t)
	home := t.TempDir()
	t.Setenv("USERPROFILE", home)
	t.Setenv("HOME", home)
	path := autoDeliveryFixture(t, home, ".gemini/antigravity-cli/brain/native_1/notes.md", "current")
	p := attachmentFetchPayload(r.cfg.Roots[0], autoDeliveryURL(path), "notes.md")
	p["harnessId"], p["nativeSessionId"] = "antigravity", "native_1"
	if _, data, err := r.readFetchedAttachment(p); err != nil || string(data) != "current" {
		t.Fatal("native fetch failed", err)
	}
	for key, value := range map[string]string{"harnessId": "codex", "nativeSessionId": "native_2", "cwd": r.cfg.CacheDir} {
		old := p[key]
		p[key] = value
		if _, data, err := r.readFetchedAttachment(p); err == nil || data != nil {
			t.Error("accepted mismatched native output", key)
		}
		p[key] = old
	}
}

func TestFetchAttachmentMarkdownImages(t *testing.T) {
	r := transferTestRuntime(t)
	cwd := r.cfg.Roots[0]
	const png = "\x89PNG\r\n\x1a\n"
	const rel = "./charts/图%201.png"
	autoDeliveryFixture(t, cwd, "docs/charts/图 1.png", png+"expected")
	autoDeliveryFixture(t, cwd, "charts/图 1.png", png+"wrong cwd")
	autoDeliveryFixture(t, cwd, "docs/same.gif", "GIF89a")
	absolute := autoDeliveryURL(autoDeliveryFixture(t, cwd, "images/outside.jpg", "\xff\xd8\xff"))
	body := "![图](" + rel + "#detail)\n\n![同级][id]\n\n[id]: same.gif\n\n![绝对链接](" + absolute + ")\n"
	for _, ext := range []string{".md", ".markdown", ".mdx"} {
		source := autoDeliveryFixture(t, cwd, "docs/report 1"+ext, body)
		for _, tc := range []struct{ dest, name, want string }{
			{rel, "图 1.png", png + "expected"}, {"same.gif", "same.gif", "GIF89a"}, {absolute, "outside.jpg", "\xff\xd8\xff"},
		} {
			p := attachmentFetchPayload(cwd, tc.dest, tc.name)
			p["markdownDestination"], p["markdownHash"], p["markdownAssetId"] = autoDeliveryURL(source), testTransferHash(body), "asset_md"
			p["inlinePreview"] = ext == ".md"
			name, data, err := r.readFetchedAttachment(p)
			if err != nil || name != tc.name || string(data) != tc.want {
				t.Errorf("failed to resolve %q in %s: %q, %v", tc.dest, ext, name, err)
			}
		}
	}
}

func TestFetchAttachmentRejectsUnverifiedMarkdownImages(t *testing.T) {
	r := transferTestRuntime(t)
	cwd := r.cfg.Roots[0]
	const png = "\x89PNG\r\n\x1a\n"
	const source = "docs/report.md"
	const destination = "charts/a.png"
	const body = "![图](charts/a.png)"
	autoDeliveryFixture(t, cwd, "docs/"+destination, png)
	autoDeliveryFixture(t, cwd, "docs/note.txt", "private")
	autoDeliveryFixture(t, cwd, "docs/fake.png", "not an image")
	autoDeliveryFixture(t, cwd, "docs/.hidden/a.png", png)
	autoDeliveryFixture(t, cwd, "a.png", png)
	autoDeliveryFixture(t, cwd, "docs/report.txt", body)
	other := autoDeliveryFixture(t, t.TempDir(), "a.png", png)
	fixtureTransferLink(t, filepath.Join(cwd, "docs", "charts"), filepath.Join(cwd, "docs", "alias"))
	deny := func(p map[string]any) {
		t.Helper()
		if name, data, err := r.readFetchedAttachment(p); err == nil || name != "" || data != nil || strings.Contains(err.Error(), cwd) {
			t.Errorf("invalid Markdown image accepted or path leaked: %v, %v", p, err)
		}
	}
	payload := func(content, dest, name string) map[string]any {
		autoDeliveryFixture(t, cwd, source, content)
		p := attachmentFetchPayload(cwd, dest, name)
		p["markdownDestination"], p["markdownHash"] = source, testTransferHash(content)
		return p
	}
	for _, content := range []string{"no image", "[link](charts/a.png)", "`" + body + "`", "~~~\n" + body + "\n~~~", "> " + body, "![" + body + "](outer.png)", body + strings.Repeat(" ", maxFetchedMarkdownBytes)} {
		deny(payload(content, destination, "a.png"))
	}
	for _, dest := range []string{"../a.png", "%2e%2e/a.png", "https://host/a.png", autoDeliveryURL(other), ".hidden/a.png", "alias/a.png", "note.txt", "fake.png"} {
		deny(payload("![image]("+dest+")", dest, filepath.Base(dest)))
	}
	for key, values := range map[string][]any{
		"markdownHash":        {nil, "", testTransferHash(body + "x")},
		"markdownDestination": {"", nil, "docs/report.txt", "../docs/report.md"},
		"markdownAssetId":     {nil, "../asset", true}, "name": {"other.png"},
	} {
		for _, value := range values {
			p := payload(body, destination, "a.png")
			p[key] = value
			deny(p)
		}
	}
	p := payload(body, destination, "a.png")
	autoDeliveryFixture(t, cwd, source, body+" edited")
	deny(p)
}

func TestFetchAttachmentMarkdownCannotCrossNativeOutputBoundary(t *testing.T) {
	r := transferTestRuntime(t)
	cwd := r.cfg.Roots[0]
	home, err := canonicalDirectory(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("USERPROFILE", home)
	t.Setenv("HOME", home)
	brain := filepath.Join(home, ".gemini", "antigravity-cli", "brain", "native")
	const png = "\x89PNG\r\n\x1a\n"
	workspaceImage := autoDeliveryURL(autoDeliveryFixture(t, cwd, "a.png", png))
	nativeImage := autoDeliveryURL(autoDeliveryFixture(t, brain, "a.png", png))
	for _, tc := range []struct{ dir, dest string }{{cwd, nativeImage}, {brain, workspaceImage}, {brain, "a.png"}} {
		body := "![图](" + tc.dest + ")"
		source := autoDeliveryURL(autoDeliveryFixture(t, tc.dir, "report.md", body))
		p := attachmentFetchPayload(cwd, tc.dest, "a.png")
		p["harnessId"], p["nativeSessionId"] = "antigravity", "native"
		p["markdownDestination"], p["markdownHash"] = source, testTransferHash(body)
		_, data, err := r.readFetchedAttachment(p)
		if tc.dest == "a.png" {
			if err != nil || string(data) != png {
				t.Errorf("same-root native image denied: %v", err)
			}
		} else if err == nil || data != nil {
			t.Error("resolved image across workspace and native output roots")
		}
	}
}
