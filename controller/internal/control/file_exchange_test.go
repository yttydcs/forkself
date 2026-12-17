package control

import (
	"fmt"
	"strings"
	"testing"

	"github.com/yttydcs/forkself/controller/internal/capabilities/storage"
)

func TestCompareContentAndConfirmedBaselines(t *testing.T) {
	var local, remote []storage.WorkspaceFile
	base := map[string]string{}
	for _, triple := range []struct{ path, a, b, last string }{
		{"a", "one", "one", "old"},
		{"b", "one", "", ""},
		{"c", "", "two", ""},
		{"d", "one", "two", "two"},
		{"e", "one", "two", "one"},
		{"f", "one", "two", "none"},
		{"g", "one", "two", ""},
		{"h", "", "two", "two"},
		{"i", "one", "", "old"},
	} {
		if triple.a != "" {
			local = append(local, storage.WorkspaceFile{Path: triple.path, Size: 4, SHA256: triple.a})
		}
		if triple.b != "" {
			remote = append(remote, storage.WorkspaceFile{Path: triple.path, Size: 4, SHA256: triple.b})
		}
		base[triple.path] = triple.last
	}
	rows, s, err := compareFiles(local, remote, base, false)
	if err != nil || s != (FileSummary{Total: 9, Equal: 1, LocalOnly: 1, RemoteOnly: 1, LocalChanged: 1, RemoteChanged: 1, Conflict: 3, Unknown: 1, LocalBytes: 24, RemoteBytes: 24}) {
		t.Fatalf("summary %+v, %v", s, err)
	}
	for i, want := range []string{"equal", "localOnly", "remoteOnly", "localChanged", "remoteChanged", "conflict", "unknown", "conflict", "conflict"} {
		if rows[i].Status != want {
			t.Errorf("%s = %s, want %s", rows[i].Path, rows[i].Status, want)
		}
	}
	remote[0].Path = "A"
	if _, _, err = compareFiles(local, remote, base, true); err == nil {
		t.Fatal("case collision was treated as two independent copies")
	}
}

func TestWorkspaceFileBoundary(t *testing.T) {
	f := storage.WorkspaceFile{Path: "art/图集.png", Size: 5, SHA256: strings.Repeat("1", 64)}
	if err := validateManifest([]storage.WorkspaceFile{f}, "art"); err != nil {
		t.Fatal(err)
	}
	if err := validateManifest([]storage.WorkspaceFile{f, f}, "art"); err == nil {
		t.Fatal("duplicate manifest entry")
	}
	for _, p := range []string{"art-2/x", "art/../x", "art/./x", "art/x:y", "art/x\\file", "/art/x", "art/hello\n", "art//x"} {
		f.Path = p
		if err := validateManifest([]storage.WorkspaceFile{f}, "art"); err == nil {
			t.Fatalf("bad node result: %q", p)
		}
	}
	for _, req := range []FileRequest{{Path: ".."}, {Path: "asset", MachineID: "m", Against: "x"}, {Path: "/data", MachineID: "m"}, {Path: "x", Against: "delivery_a"}, {Path: ".", MachineID: "m", ExpectedSHA256: "short"}} {
		if err := req.Validate("push"); err == nil {
			t.Errorf("unsafe request: %+v", req)
		}
	}
	req := FileRequest{Path: "./目录/", MachineID: "湖北 Linux"}
	if err := req.Validate("diff"); err != nil || req.Path != "目录" {
		t.Fatalf("%+v %v", req, err)
	}
}

func TestLargeWorkspaceManifestPagination(t *testing.T) {
	files := make([]storage.WorkspaceFile, 8000)
	for i := range files {
		files[i] = storage.WorkspaceFile{Path: fmt.Sprintf("batch/%04d", i), Size: 1 << 30, SHA256: strings.Repeat("0", 64)}
	}
	if err := validateManifest(files, "batch"); err != nil {
		t.Fatal(err)
	}
	if err := validateManifest(append(files, files[0]), "."); err == nil {
		t.Fatal("oversized manifest")
	}
	changes, summary, err := compareFiles(files, files, nil, false)
	if err != nil || summary.Equal != 8000 || summary.LocalBytes+summary.RemoteBytes != 0 {
		t.Fatalf("%+v: %v", summary, err)
	}
	page := filePage(changes, FileRequest{Offset: 7999, Limit: 100})
	if len(page) != 1 || page[0].Path != "batch/7999" {
		t.Fatal("unexpected page")
	}
}
