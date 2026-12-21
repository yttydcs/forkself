package platform

import (
	"path/filepath"
	"testing"
	"time"

	"golang.org/x/sys/windows"
)

func TestAutoDeliveryRejectsWindowsHiddenFilesAndDirectories(t *testing.T) {
	base, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	for _, rel := range []string{"file.md", "nested/file.md"} {
		path := autoDeliveryFixture(t, base, rel, "private")
		if rel != "file.md" {
			path = filepath.Dir(path)
		}
		ptr, err := windows.UTF16PtrFromString(path)
		if err != nil {
			t.Fatal(err)
		}
		attrs, err := windows.GetFileAttributes(ptr)
		if err != nil {
			t.Fatal(err)
		}
		if err := windows.SetFileAttributes(ptr, attrs|windows.FILE_ATTRIBUTE_HIDDEN); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() {
			if err := windows.SetFileAttributes(ptr, attrs); err != nil {
				t.Error(err)
			}
		})
		if _, _, err := readAutoDeliveryFile(base, "pi", "", rel, time.Now().Add(-time.Minute), time.Now(), 128); err == nil {
			t.Fatalf("accepted hidden output %q", rel)
		}
	}
}
