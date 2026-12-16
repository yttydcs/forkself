package resources

import (
	"strings"
	"testing"
)

func TestEmbeddedCaseDriveSelection(t *testing.T) {
	skills, err := LoadEmbeddedOfficialSkills()
	if err != nil {
		t.Fatal(err)
	}
	var selected *OfficialSkillSnapshot
	for i := range skills {
		if skills[i].Slug == "case-drive" {
			if selected != nil {
				t.Fatal("duplicate case-drive slug")
			}
			selected = &skills[i]
		}
	}
	if selected == nil || selected.Key != "official-skill:case-drive" || !selected.AutoInstall || !selected.DefaultSyncToNode || !selected.SkillBundle {
		t.Fatal("case-drive must be available as a selectable official bundle")
	}
	files, err := UnpackSkillTarGz(selected.BlobBytes)
	if err != nil {
		t.Fatal(err)
	}
	contents := make(map[string]string)
	for _, file := range files {
		contents[file.Path] = string(file.Raw)
	}
	name, description, body := ParseSkillFrontmatter(contents["SKILL.md"])
	if name != selected.Slug || description != selected.Description || strings.TrimSpace(body) == "" {
		t.Fatal("packaged skill does not match the catalog entry")
	}
	if !strings.Contains(contents["agents/openai.yaml"], "allow_implicit_invocation: false") {
		t.Fatal("missing explicit invocation policy")
	}
	if got := SkillMentions("请用 $case-drive 推进这次修复"); len(got) != 1 || got[0] != selected.Slug {
		t.Fatalf("unexpected mentions for explicit selection: %v", got)
	}
	if got := SkillMentions("解释一下 Case 和 case-drive 的区别"); len(got) != 0 {
		t.Fatalf("plain text selected skills: %v", got)
	}
}
