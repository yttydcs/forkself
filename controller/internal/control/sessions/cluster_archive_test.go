package sessions

import "testing"

func TestClusterSessionArchivePolicy(t *testing.T) {
	for _, tc := range []struct {
		name, cwd, mount        string
		restore, native, create bool
	}{
		{"new replica", "/workspace/project", "/workspace", false, true, true},
		{"existing replica", "/workspace/project", "/workspace", true, true, false},
		{"personal", "/workspace", "/workspace", true, true, false},
		{"temporary storage", "/workspace/project", "", true, false, true},
		{"similar prefix", "/workspace-local", "/workspace", false, false, true},
		{"escaping mount", "/workspace/../tmp", "/workspace", false, false, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			open := map[string]any{"cwd": tc.cwd, "createDirectory": true, "persistArchive": true, "archiveMode": "stale"}
			if tc.restore {
				open["restoreArchive"] = true
			}
			configureSessionArchive(open, tc.mount)
			if open["persistArchive"] != true || (open["archiveMode"] == "native_only") != tc.native || (!tc.native && open["archiveMode"] != nil) ||
				(open["createDirectory"] == true) != tc.create || (open["restoreArchive"] == true) != tc.restore {
				t.Fatal(open)
			}
		})
	}
}
