package platform

import (
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
)

func TestStoreCodexPackageResolution(t *testing.T) {
	root := t.TempDir()
	path := filepath.Join(root, "app", "resources", "codex.exe")
	if _, err := codexPackageExecutable("."); err == nil {
		t.Fatal("accepted relative package")
	}
	if _, err := codexPackageExecutable(root); err == nil {
		t.Fatal("accepted missing executable")
	}
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte("must not be executed"), 0600); err != nil {
		t.Fatal(err)
	}
	if got, err := codexPackageExecutable(root); err != nil || got != path {
		t.Fatalf("path=%q, err=%v", got, err)
	}
}
func TestStoreCodexQuery(t *testing.T) {
	path, err := packagedCodex()
	if errors.Is(err, exec.ErrNotFound) {
		t.Skip("No registered Codex Desktop package")
	}
	if err != nil || !filepath.IsAbs(path) || filepath.Base(path) != "codex.exe" {
		t.Fatalf("path=%q, err=%v", path, err)
	}
	t.Logf("Found registered Codex Desktop binary: %s", path)
}
