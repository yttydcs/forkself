package platform

import (
	"errors"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func autoDeliveryFixture(t *testing.T, home, name, text string) string {
	t.Helper()
	path := filepath.Join(home, name)
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(text), 0600); err != nil {
		t.Fatal(err)
	}
	return path
}

func autoDeliveryURL(path string) string {
	return (&url.URL{Scheme: "file", Path: "/" + strings.TrimPrefix(filepath.ToSlash(path), "/")}).String()
}

func TestAutoDeliveryFileReferences(t *testing.T) {
	base, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	since := time.Now().Add(-time.Minute)
	const name = "图表 + 1.png"
	const data = "\x89PNG\r\n\x1a\n\x00\xff"
	rel := "output/" + name
	path := autoDeliveryFixture(t, base, rel, data)
	if _, _, err := readAutoDeliveryFile(base, "codex", "", path, since, since.Add(time.Second), 128); !errors.Is(err, errAutoDeliveryStale) {
		t.Fatalf("file written after the final reply was accepted: %v", err)
	}
	for _, dest := range []string{rel, "./" + rel, filepath.FromSlash(rel), path, filepath.ToSlash(path), autoDeliveryURL(path) + "#L160-L217", "output/图表%20+%201.png"} {
		got, content, err := readAutoDeliveryFile(base, "codex", "", dest, since, time.Now(), int64(len(data)))
		if err != nil || got != name || string(content) != data {
			t.Errorf("read %q: %q, %d bytes, %v", dest, got, len(content), err)
		}
	}
	for _, tc := range []struct {
		since time.Time
		limit int64
		want  error
	}{
		{since, int64(len(data)) - 1, errAutoDeliverySize},
		{time.Now().Add(time.Hour), 1 << 20, errAutoDeliveryStale},
		{time.Time{}, 1 << 20, errAutoDeliveryStale},
	} {
		if _, data, err := readAutoDeliveryFile(base, "codex", "", path, tc.since, time.Now(), tc.limit); !errors.Is(err, tc.want) || len(data) != 0 {
			t.Errorf("got %v, want %v", err, tc.want)
		}
	}
}

func TestAutoDeliveryFileManagedRoots(t *testing.T) {
	base, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	workspace := "ws_" + strings.Repeat("1", 32)
	since := time.Now().Add(-time.Minute)
	for _, cwd := range []string{
		filepath.Join(base, ".forkself", "projects", "proj_a", "workspaces", workspace),
		filepath.Join(base, ".aib-workspaces", workspace),
		filepath.Join(base, ".aib-worktrees", "work"),
	} {
		path := autoDeliveryFixture(t, cwd, "report.md", "ok")
		if _, data, err := readAutoDeliveryFile(cwd, "pi", "", "report.md", since, time.Now(), 128); err != nil || string(data) != "ok" {
			t.Errorf("managed checkout failed: %v", err)
		}
		if _, _, err := readAutoDeliveryFile(base, "pi", "", path, since, time.Now(), 128); err == nil {
			t.Fatal("accepted access through a private directory outside the checkout")
		}
	}
}

func TestAutoDeliveryNativeOutputOnlyForCurrentAntigravity(t *testing.T) {
	base, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	home := filepath.Join(base, "home")
	t.Setenv("USERPROFILE", home)
	t.Setenv("HOME", home)
	const native = "native-session-1"
	cwd := filepath.Join(home, "work")
	brain := filepath.Join(home, ".gemini", "antigravity-cli", "brain")
	link := autoDeliveryURL(autoDeliveryFixture(t, brain, native+"/report.md", "# Report")) + "#L160-L217"
	since := time.Now().Add(-time.Minute)
	name, body, err := readAutoDeliveryFile(cwd, "antigravity", native, link, since, time.Now(), 128)
	if err != nil || name != "report.md" || string(body) != "# Report" {
		t.Fatalf("native report: %v, %q", err, name)
	}
	autoDeliveryFixture(t, home, "other.md", "other")
	for _, tc := range []struct{ base, harness, native, dest string }{
		{cwd, "antigravity", "different", link},
		{cwd, "antigravity", "", link},
		{cwd, "codex", native, link},
		{cwd, "antigravity", "../" + native, link},
		{brain, "antigravity", "different", native + "/report.md"},
		{home, "pi", "", "other.md"},
		{base, "pi", "", "home/other.md"},
		{filepath.VolumeName(home) + string(filepath.Separator), "pi", "", filepath.Join(home, "other.md")},
	} {
		if _, _, err := readAutoDeliveryFile(tc.base, tc.harness, tc.native, tc.dest, since, time.Now(), 128); err == nil {
			t.Errorf("accepted %+v", tc)
		}
	}
}

func TestAutoDeliveryRejectsUnsafeReferences(t *testing.T) {
	base, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	cwd := filepath.Join(base, "project")
	path := autoDeliveryFixture(t, cwd, "report.md", "ok")
	other := autoDeliveryFixture(t, base, "project2/report.md", "private")
	bad := []string{other, autoDeliveryURL(other), "../project2/report.md", "../project/report.md", "tmp/%2E%2e/report.md", "tmp/..%2freport.md",
		"file:report.md", "file://remote/report.md", "file:////remote/share/report.md", "file:///%2Fremote/share/report.md", "//remote/share/report.md",
		"\\\\remote\\share\\report.md", "\\\\?\\C:\\report.md", "https://host/report.md", "data:text/markdown,report.md", "sandbox:/report.md", "C:report.md",
		"report.md?unsafe", "report.md%00", "bad%zz.md", "report.md:secret.md", "report.md%3Asecret.md", "report.md/", "report.md/.", "report.md%5c../report.md"}
	for _, name := range []string{".env.md", ".auth/file.md", "secrets/report.txt", "password.txt", "api-key.txt", "report.svg", "report.exe", "renamed.png", "private.pem", "credentials.csv", "file.md.bak"} {
		bad = append(bad, autoDeliveryFixture(t, cwd, name, "private"))
	}
	bad = append(bad, autoDeliveryFixture(t, cwd, "binary.md", "\x00binary"))
	if err := os.Mkdir(filepath.Join(cwd, "directory.txt"), 0700); err != nil {
		t.Fatal(err)
	}
	bad = append(bad, "directory.txt")
	for _, dst := range bad {
		if n, data, err := readAutoDeliveryFile(cwd, "pi", "", dst, time.Now().Add(-time.Minute), time.Now(), 1<<20); err == nil || n != "" || len(data) != 0 || strings.Contains(err.Error(), base) {
			t.Errorf("unsafe read %q: name=%q, error=%v", dst, n, err)
		}
	}
	if err := os.Link(path, filepath.Join(cwd, "linked.md")); err != nil {
		t.Fatal(err)
	}
	if _, _, err := readAutoDeliveryFile(cwd, "pi", "", "linked.md", time.Now().Add(-time.Minute), time.Now(), 128); err == nil {
		t.Fatal("accepted hard link")
	}
}

func TestAutoDeliveryRejectsSymlinks(t *testing.T) {
	base, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	target := autoDeliveryFixture(t, base, "output/file.md", "private")
	fixtureTransferLink(t, filepath.Dir(target), filepath.Join(base, "alias"))
	if _, _, err := readAutoDeliveryFile(base, "pi", "", "alias/file.md", time.Now().Add(-time.Minute), time.Now(), 128); err == nil {
		t.Fatal("accepted symlinked directory")
	}
	t.Run("leaf", func(t *testing.T) {
		if err := os.Symlink(target, filepath.Join(base, "copy.md")); err != nil {
			t.Skipf("file symlinks unavailable: %v", err)
		}
		if _, _, err := readAutoDeliveryFile(base, "pi", "", "copy.md", time.Now().Add(-time.Minute), time.Now(), 128); err == nil {
			t.Fatal("accepted symlinked file")
		}
	})
}
