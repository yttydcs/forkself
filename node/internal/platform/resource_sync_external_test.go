package platform

import (
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func externalSkillProfile(dir string) HarnessConfig {
	// Reusing a known command must never grant that tool's other targets.
	return HarnessConfig{ID: "sample", Protocol: "acp", Command: "agy", external: &externalHarness{skillDir: dir}}
}

func TestResourceSyncExternalSkillTargets(t *testing.T) {
	s, roots, _ := syncFixture(t)
	p := externalSkillProfile(".sample/skills")
	view := mustSync(t, s, p, syncPayload("targets", "targets", p))
	if !view.Supported || len(view.Targets) != 1 || view.Targets[0].ID != "sample-user-skills" ||
		!slices.Equal(view.Targets[0].Scopes, []string{"user"}) || !slices.Equal(view.Targets[0].Kinds, []string{"skill", "skill_bundle"}) {
		t.Fatalf("unexpected plugin targets %+v", view)
	}
	if canProvisionBuiltinSkill(p) || resourcesFor(p.ID) != nil || syncTargets(p.ID) != nil {
		t.Fatal("external skill provider escaped its runtime")
	}
	for _, target := range []string{"sample-user-mcp", "sample-user-instructions", "sample-user-settings", "antigravity-user-skills"} {
		preview := syncPreview("invalid", p, "not a skill")
		preview["targetId"] = target
		if _, err := s.Handle(t.Context(), p, preview); err == nil {
			t.Fatalf("accepted unadvertised target %s", target)
		}
	}
	for _, dir := range []string{"", "../sample/skills", ".sample/../other/skills", "/tmp/skills", "C:/tmp/skills", ".sample\\skills", ".agents/skills", ".config/other/skills"} {
		p := externalSkillProfile(dir)
		if mustSync(t, s, p, syncPayload("targets", "targets", p)).Supported || canProvisionBuiltinSkill(p) {
			t.Fatalf("accepted unsafe directory %q", dir)
		}
	}
	for _, id := range []string{"agents", "claude", "copilot", "opencode", "qwen"} {
		shadow := externalSkillProfile("." + id + "/skills")
		shadow.ID = id
		if syncVendor(shadow) != "" || canProvisionBuiltinSkill(shadow) {
			t.Fatalf("accepted protected skill directory for %s", id)
		}
	}
	if _, err := os.Stat(filepath.Join(roots.Home, ".sample")); !os.IsNotExist(err) {
		t.Fatal("enumerating targets wrote to native storage")
	}
	outside := t.TempDir()
	fixtureTransferLink(t, outside, filepath.Join(roots.Home, ".sample"))
	if _, err := s.Handle(t.Context(), p, bundlePreview(t, p, "linked", nil)); err == nil {
		t.Fatal("accepted a linked plugin skill directory")
	}
	if entries, err := os.ReadDir(outside); err != nil || len(entries) != 0 {
		t.Fatal("wrote through a linked directory", err)
	}
}

func TestResourceSyncExternalSkillRetarget(t *testing.T) {
	s, roots, builtin := syncFixture(t)
	installed := installedHarness{Manifest: harnessManifest{
		SchemaVersion: 1, ID: "sample", Name: "Sample", Version: "v1", Protocol: "acp", Command: "agy",
		SkillDir: "~/.sample/skills",
	}}
	p, err := installed.profile(roots.Home)
	if err != nil {
		t.Fatal(err)
	}
	preview := syncPreview("preview", p, nativeBundleMain)
	preview["targetId"], preview["resourceKind"], preview["filename"] = "sample-user-skills", "skill", "SKILL.md"
	view := mustSync(t, s, p, preview)
	if view.PathLabel != "~/.sample/skills/native-test/SKILL.md" || view.CurrentHash != "absent" || !view.CanApply {
		t.Fatalf("unexpected preview %+v", view)
	}
	apply := syncApply("save", "preview", p, preview, view.CurrentHash)
	saved := mustSync(t, s, p, apply)
	path := filepath.Join(roots.Home, ".sample", "skills", "native-test", "SKILL.md")
	assertSyncFile(t, path, nativeBundleMain)
	rollback := syncRollback("undo", "save", p, saved)

	// A hot replacement must not reuse the old preview, apply or rollback.
	installed.Manifest.SkillDir = "~/.config/sample/skills"
	changed, err := installed.profile(roots.Home)
	if err != nil {
		t.Fatal(err)
	}
	for _, request := range []map[string]any{apply, rollback} {
		assertSyncTestTarget(t, s, changed, request)
		if _, err := s.Handle(t.Context(), changed, request); err == nil {
			t.Fatal("a new destination accepted an old receipt")
		}
	}
	assertSyncFile(t, path, nativeBundleMain)
	if _, err := os.Stat(filepath.Join(roots.Home, ".config")); !os.IsNotExist(err) {
		t.Fatal("replay created a new skill")
	}
	before, err := s.forProfile(p, roots)
	if err != nil {
		t.Fatal(err)
	}
	after, err := s.forProfile(changed, roots)
	if err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile(filepath.Join(before.dir, "manifest.json"))
	if err != nil {
		t.Fatal(err)
	}
	if err := syncAtomic(filepath.Join(after.dir, "manifest.json"), raw); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Handle(t.Context(), changed, rollback); err == nil {
		t.Fatal("accepted foreign receipt copied into the new plugin's journal")
	}
	mustSync(t, s, builtin, syncPreview("builtin", builtin, "instructions"))
	mustSync(t, s, p, rollback)
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Fatal("original plugin failed to roll back")
	}
}

func TestResourceSyncExternalSkillCrashRecovery(t *testing.T) {
	s, roots, builtin := syncFixture(t)
	t.Setenv("HOME", roots.Home)
	t.Setenv("USERPROFILE", roots.Home)
	state := strings.TrimSuffix(s.dir, ".resource-sync")
	p := externalSkillProfile(".sample/skills")
	initial := installBundle(t, s, p, "created", map[string]skillFixtureFile{"scripts/helper": {"before", 0600}})
	path := filepath.Join(roots.Home, ".sample", "skills", "native-test", "scripts", "helper")
	assertSyncFile(t, path, "before")
	preview := bundlePreview(t, p, "next", map[string]skillFixtureFile{"scripts/helper": {"after", 0600}})
	view := mustSync(t, s, p, preview)
	apply := syncApply("update", "next", p, preview, view.CurrentHash)
	stop := errors.New("interrupted plugin upgrade")
	s.fault = func(stage string) error {
		if stage == "shifted" {
			return stop
		}
		return nil
	}
	assertSyncTestTarget(t, s, p, apply)
	if _, err := s.Handle(t.Context(), p, apply); !errors.Is(err, stop) {
		t.Fatal(err)
	}
	s.fault = nil
	changed := externalSkillProfile(".config/sample/skills")
	if err := recoverInstalledSkills(state, changed); err != nil {
		t.Fatal(err)
	}
	mustSync(t, s, builtin, syncPreview("builtin", builtin, "instructions"))
	installBundle(t, s, changed, "created", map[string]skillFixtureFile{"scripts/helper": {"other", 0600}})
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Fatal("inactive plugin files were modified")
	}
	if err := recoverInstalledSkills(state, p); err != nil {
		t.Fatal(err)
	}
	assertSyncFile(t, path, "before")
	mustSync(t, s, p, syncRollback("undo", "created", p, initial))
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Fatal("original plugin bundle rollback failed")
	}
	assertSyncFile(t, filepath.Join(roots.Home, ".config", "sample", "skills", "native-test", "scripts", "helper"), "other")
}
