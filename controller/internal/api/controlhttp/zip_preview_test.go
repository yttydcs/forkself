package controlhttp

import (
	"archive/zip"
	"bytes"
	"fmt"
	"strings"
	"testing"
)

func testArchive(t *testing.T, count, padding int) []byte {
	t.Helper()
	var buf bytes.Buffer
	writer := zip.NewWriter(&buf)
	for i := range count {
		name := fmt.Sprintf("测试/%03d%s.md", i, strings.Repeat("x", padding))
		file, err := writer.CreateHeader(&zip.FileHeader{Name: name, Method: zip.Store})
		if err != nil {
			t.Fatal(err)
		}
		if _, err = file.Write([]byte("notes")); err != nil {
			t.Fatal(err)
		}
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func TestZIPDirectoryPreview(t *testing.T) {
	raw := testArchive(t, 101, 0)
	// Corrupt the body of an entry. Preview must not read entry data.
	raw[bytes.Index(raw, []byte("notes"))] = '!'
	result, err := previewZip(raw)
	if err != nil || result.Total != 101 || len(result.Entries) != 100 || !result.Truncated ||
		result.Entries[0] != (zipEntry{Name: "测试/000.md", Size: 5}) {
		t.Fatalf("unexpected directory: %+v, %v", result, err)
	}
	for _, sample := range [][]byte{[]byte("invalid ZIP"), testArchive(t, 1, 1200), testArchive(t, 700, 864)} {
		if _, err := previewZip(sample); err == nil {
			t.Fatal("malformed or excessive directory should be download-only")
		}
	}
}
