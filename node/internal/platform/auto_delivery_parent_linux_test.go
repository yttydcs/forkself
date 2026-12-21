package platform

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestAutoDeliverySearchOnlyAncestor(t *testing.T) {
	base, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	service := filepath.Join(base, "service")
	cwd := filepath.Join(service, "workspace")
	autoDeliveryFixture(t, cwd, "out/report.md", "ok")
	if err := os.Symlink(cwd, filepath.Join(service, "alias")); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(service, 0100); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := os.Chmod(service, 0700); err != nil {
			t.Error(err)
		}
	})
	since := time.Now().Add(-time.Minute)
	name, body, err := readAutoDeliveryFile(cwd, "pi", "", "out/report.md", since, time.Now(), 128)
	if err != nil || name != "report.md" || string(body) != "ok" {
		t.Fatalf("search-only ancestor: %q %q %v", name, body, err)
	}
	if _, body, err := readAutoDeliveryFile(filepath.Join(service, "alias"), "pi", "", "out/report.md", since, time.Now(), 128); err == nil || len(body) != 0 {
		t.Fatal("followed a symlink through a search-only ancestor")
	}
}
