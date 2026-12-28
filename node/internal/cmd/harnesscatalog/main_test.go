package main

import (
	"bytes"
	"os"
	"path/filepath"
	"testing"
)

func TestGeneratedHarnessCatalogIsCurrent(t *testing.T) {
	root := "../../../.."
	if _, err := os.Stat(filepath.Join(root, "dashboard", "package.json")); os.IsNotExist(err) {
		t.Skip("standalone Node checkout")
	}
	files, err := generate()
	if err != nil {
		t.Fatal(err)
	}
	for path, want := range files {
		got, err := os.ReadFile(filepath.Join(root, path))
		if err != nil {
			t.Fatal(err)
		}
		if !bytes.Equal(bytes.ReplaceAll(got, []byte("\r\n"), []byte("\n")), want) {
			t.Errorf("%s is out of date; run go -C node generate ./internal/platform", path)
		}
	}
}
