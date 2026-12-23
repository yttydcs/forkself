package resources

import (
	"bytes"
	"strings"
	"testing"
)

func TestOfficialWorkflows(t *testing.T) {
	skills, err := LoadEmbeddedOfficialSkills()
	if err != nil {
		t.Fatal(err)
	}
	expected := map[string]string{"runtime-guardian": "task show", "team-management": "resident ensure", "large-scale": "case focus", "continuous-work": "timer cancel"}
	for _, s := range skills {
		command, ok := expected[s.Slug]
		if !ok {
			continue
		}
		name, desc, body := ParseSkillFrontmatter(string(s.BlobBytes))
		if s.SkillBundle || name != s.Slug || desc != s.Description || !strings.Contains(body, "forkself "+command) || !s.AutoInstall || !s.DefaultSyncToNode {
			t.Errorf("incorrect embedded catalog entry %q", s.Slug)
		}
		delete(expected, s.Slug)
	}
	if len(expected) > 0 {
		t.Fatal("missing workflows", expected)
	}
}

func TestOfficialBundleFileTypes(t *testing.T) {
	files := map[string][]byte{"demo/SKILL.md": []byte("# Demo"), "demo/assets/image.bin": {0, 0xff}, "demo/scripts/read.py": []byte("print(1)")}
	item := officialSkillManifestItem{Key: "official-skill:demo", Slug: "demo", Path: "demo", Files: []string{"SKILL.md", "assets/image.bin", "scripts/read.py"}}
	read := func(p string) ([]byte, error) { return files[p], nil }
	snap, err := buildOfficialSnapshot(item, read)
	if err != nil {
		t.Fatal(err)
	}
	entries, err := UnpackSkillTarGz(snap.BlobBytes)
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 3 {
		t.Fatal("incomplete skill")
	}
	for i, f := range entries {
		if f.Path == "SKILL.md" {
			continue
		}
		script := f.Path == "scripts/read.py"
		if f.IsText != script || f.Executable != script || !bytes.Equal(f.Raw, files["demo/"+f.Path]) || snap.SkillFiles[i].IsText != f.IsText || snap.SkillFiles[i].Executable != f.Executable {
			t.Fatal("file metadata or bytes changed", f.Path)
		}
	}
	files["demo/SKILL.md"] = []byte{0, 0xff}
	if _, err = buildOfficialSnapshot(item, read); err == nil {
		t.Fatal("accepted a binary entry point")
	}
}
