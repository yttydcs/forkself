package platform

import (
	"bytes"
	"encoding/base64"
	"errors"
	"math/rand"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"
	"time"
)

const nativeBundleMain = "---\nname: native-test\ndescription: Verify bundle installs\n---\n"

type skillFixtureFile = struct {
	content string
	mode    int64
}

func bundlePreview(t *testing.T, p HarnessConfig, id string, extra map[string]skillFixtureFile) map[string]any {
	t.Helper()
	files := map[string]skillFixtureFile{"SKILL.md": {nativeBundleMain, 0644}}
	for k, v := range extra {
		files[k] = v
	}
	raw, hash := buildTestSkillTarGz(t, files)
	m := syncPreview(id, p, base64.StdEncoding.EncodeToString(raw))
	m["targetId"] = syncVendor(p) + "-user-skills"
	m["filename"] = "skill.tar.gz"
	m["resourceKind"] = "skill_bundle"
	m["contentHash"] = hash
	return m
}

func installBundle(t *testing.T, s *ResourceSync, p HarnessConfig, id string, extra map[string]skillFixtureFile) HarnessSyncResult {
	t.Helper()
	preview := bundlePreview(t, p, id+"-preview", extra)
	r := mustSync(t, s, p, preview)
	if !r.CanApply {
		t.Fatalf("blocked install: %+v", r)
	}
	install := syncApply(id, id+"-preview", p, preview, r.CurrentHash)
	result := mustSync(t, s, p, install)
	if result.AppliedHash != r.ResultHash || result.BackupID == "" || mustSync(t, s, p, install).BackupID != result.BackupID {
		t.Fatal("apply receipt is inconsistent with preview or replay")
	}
	return result
}

func TestResourceSyncBundleInstallUpgradeRollback(t *testing.T) {
	for vendor, dir := range map[string]string{
		"codex": ".agents/skills", "pi": ".pi/agent/skills", "antigravity": ".gemini/config/skills",
		"claude": ".claude/skills", "opencode": ".config/opencode/skills", "qwen": ".qwen/skills", "copilot": ".copilot/skills",
	} {
		t.Run(vendor, func(t *testing.T) {
			s, roots, _ := syncFixture(t)
			p := pluginByID(vendor).preset
			dest := filepath.Join(roots.Home, dir, "native-test")
			targets := mustSync(t, s, p, syncPayload("targets", "targets", p)).Targets
			i := slices.IndexFunc(targets, func(target HarnessSyncTarget) bool { return target.ID == vendor+"-user-skills" })
			if i < 0 {
				t.Fatalf("no native skill target for %s", vendor)
			}
			target := targets[i]
			if !slices.Contains(target.Kinds, "skill_bundle") || !slices.Contains(target.Kinds, "skill") || target.MaxBytes != maxNodeCloudSkillArchiveBytes {
				t.Fatalf("target missing bundle support: %+v", target)
			}
			data := make([]byte, 600<<10)
			_, _ = rand.New(rand.NewSource(101)).Read(data)
			files := map[string]skillFixtureFile{"scripts/tool": {"#!/bin/sh\nexit 0\n", 0755}, "assets/img.bin": {string(data), 0644}, "agents/openai.yaml": {"fixture: true\n", 0644}, "references/data.md": {"说明", 0644}}
			initial := installBundle(t, s, p, "create", files)
			assertSyncFile(t, filepath.Join(dest, "SKILL.md"), nativeBundleMain)
			assertSyncFile(t, filepath.Join(dest, "assets", "img.bin"), string(data))
			cmd := filepath.Join(dest, "scripts", "tool")
			if info, err := os.Stat(cmd); err != nil || runtime.GOOS != "windows" && info.Mode().Perm() != 0700 {
				t.Fatal("lost executable permission", err)
			}
			if raw, err := os.ReadFile(filepath.Join(s.dir, "manifest.json")); err != nil || bytes.Contains(raw, []byte("fixture: true")) || len(raw) > 8192 {
				t.Fatal("manifest retained native file contents")
			}
			second := installBundle(t, s, p, "upgrade", map[string]skillFixtureFile{"scripts/tool": {"new", 0600}, "references/data.md": {"new version", 0644}})
			assertSyncFile(t, cmd, "new")
			if _, err := os.Stat(filepath.Join(dest, "assets")); !os.IsNotExist(err) {
				t.Fatal("removed files survived upgrade")
			}
			restored := mustSync(t, s, p, syncRollback("undo-upgrade", "upgrade", p, second))
			if restored.AppliedHash != initial.AppliedHash {
				t.Fatal("wrong hash after upgrade rollback")
			}
			assertSyncFile(t, filepath.Join(dest, "assets", "img.bin"), string(data))
			assertSyncFile(t, cmd, "#!/bin/sh\nexit 0\n")
			undone := mustSync(t, s, p, syncRollback("undo-create", "create", p, initial))
			if undone.AppliedHash != "absent" {
				t.Fatal("initial apply rollback must remove directory")
			}
			if _, err := os.Stat(dest); !os.IsNotExist(err) {
				t.Fatal("directory still installed")
			}
		})
	}
}

func TestResourceSyncBundleRejectsUnsafeRequests(t *testing.T) {
	s, roots, p := syncFixture(t)
	for _, key := range []string{"../escape", "SKILL.MD", "scripts/../tool", "C:/shell", "CON.txt"} {
		if _, err := s.Handle(t.Context(), p, bundlePreview(t, p, "unsafe", map[string]skillFixtureFile{key: {"payload", 0600}})); err == nil {
			t.Errorf("accepted %s", key)
		}
	}
	for k, bad := range map[string]string{"filename": "SKILL.md", "targetId": "codex-user-instructions", "contentHash": strings.Repeat("0", 64), "content": "not base64"} {
		m := bundlePreview(t, p, "unsafe", nil)
		m[k] = bad
		if _, err := s.Handle(t.Context(), p, m); err == nil {
			t.Errorf("accepted invalid %s", k)
		}
	}
	if _, err := os.Lstat(filepath.Join(roots.Home, ".agents")); !os.IsNotExist(err) {
		t.Fatal("preview wrote native files")
	}
}

func TestResourceSyncBundleConflictProtectsNativeFiles(t *testing.T) {
	s, roots, p := syncFixture(t)
	dir := filepath.Join(roots.Home, ".agents", "skills", "native-test")
	local := filepath.Join(dir, "scripts", "tool")
	if err := syncAtomic(local, []byte("local")); err != nil {
		t.Fatal(err)
	}
	preview := bundlePreview(t, p, "conflict", nil)
	view := mustSync(t, s, p, preview)
	if view.CanApply || view.SafeToAutoApply {
		t.Fatal("unmanaged directory allowed")
	}
	if _, err := s.Handle(t.Context(), p, syncApply("overwrite", "conflict", p, preview, view.CurrentHash)); err == nil {
		t.Fatal("overwrote unmanaged file")
	}
	assertSyncFile(t, local, "local")
	if err := os.Rename(dir, filepath.Join(roots.Home, "local")); err != nil {
		t.Fatal(err)
	}
	installed := installBundle(t, s, p, "install", map[string]skillFixtureFile{"scripts/tool": {"v1", 0600}})
	update := bundlePreview(t, p, "updating", nil)
	before := mustSync(t, s, p, update)
	if err := syncAtomic(local, []byte("edited")); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Handle(t.Context(), p, syncApply("stale", "updating", p, update, before.CurrentHash)); err == nil {
		t.Fatal("stale preview allowed")
	}
	if _, err := s.Handle(t.Context(), p, syncRollback("stale-undo", "install", p, installed)); err == nil {
		t.Fatal("rollback would erase edit")
	}
	if next := mustSync(t, s, p, bundlePreview(t, p, "edited", nil)); next.CanApply {
		t.Fatal("fresh preview allowed overwrite of edited bundle")
	}
	assertSyncFile(t, local, "edited")
	if err := os.Link(local, filepath.Join(dir, "hardlink")); err == nil {
		if _, err := s.Handle(t.Context(), p, bundlePreview(t, p, "linked", nil)); err == nil {
			t.Fatal("linked files allowed")
		}
	}
}

func TestResourceSyncBundleCrashRecovery(t *testing.T) {
	for _, stage := range []string{"intent", "shifted", "replaced"} {
		t.Run(stage, func(t *testing.T) {
			s, roots, p := syncFixture(t)
			path := filepath.Join(roots.Home, ".agents", "skills", "native-test", "source.md")
			installBundle(t, s, p, "initial", map[string]skillFixtureFile{"source.md": {"before", 0644}})
			update := bundlePreview(t, p, "preview", map[string]skillFixtureFile{"source.md": {"after", 0644}})
			r := mustSync(t, s, p, update)
			apply := syncApply("upgrade", "preview", p, update, r.CurrentHash)
			stop := errors.New("injected interruption")
			s.fault = func(at string) error {
				if at == stage {
					return stop
				}
				return nil
			}
			if _, err := s.Handle(t.Context(), p, apply); !errors.Is(err, stop) {
				t.Fatal(err)
			}
			again, err := newResourceSyncWithResolver(strings.TrimSuffix(s.dir, ".resource-sync"), s.resolve)
			if err != nil {
				t.Fatal(err)
			}
			result, err := again.Handle(t.Context(), p, apply)
			if stage == "replaced" {
				if err != nil || result.AppliedHash != r.ResultHash {
					t.Fatalf("lost commit: %v", err)
				}
				assertSyncFile(t, path, "after")
			} else {
				if err == nil {
					t.Fatal("incomplete replacement reported as success")
				}
				assertSyncFile(t, path, "before")
			}
			pending, _ := filepath.Glob(filepath.Join(filepath.Dir(filepath.Dir(path)), ".forkself-skill-*"))
			if len(pending) != 0 {
				t.Fatal("orphaned directories", pending)
			}
		})
	}
}

func TestResourceSyncBundleDowngradeAndCorruptBackup(t *testing.T) {
	s, roots, p := syncFixture(t)
	dir := filepath.Join(roots.Home, ".agents", "skills", "native-test")
	installBundle(t, s, p, "create", map[string]skillFixtureFile{"source.md": {"before", 0644}})
	s.now = func() time.Time { return time.Now().Add(9 * 24 * time.Hour) }
	single := syncPreview("single", p, nativeBundleMain+"Single")
	single["resourceKind"] = "skill"
	single["targetId"] = "codex-user-skills"
	single["filename"] = "SKILL.md"
	view := mustSync(t, s, p, single)
	applied := mustSync(t, s, p, syncApply("apply", "single", p, single, view.CurrentHash))
	assertSyncFile(t, filepath.Join(dir, "SKILL.md"), nativeBundleMain+"Single")
	if _, err := os.Stat(filepath.Join(dir, "source.md")); !os.IsNotExist(err) {
		t.Fatal("retired file survived downgrade")
	}
	if err := syncAtomic(filepath.Join(s.dir, applied.BackupID+".bin"), []byte("modified")); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Handle(t.Context(), p, syncRollback("undo", "apply", p, applied)); err == nil {
		t.Fatal("corrupted rollback permitted")
	}
	assertSyncFile(t, filepath.Join(dir, "SKILL.md"), nativeBundleMain+"Single")
}

func TestResourceSyncBundlePromotesManagedFile(t *testing.T) {
	s, roots, p := syncFixture(t)
	single := syncPreview("one", p, nativeBundleMain)
	single["resourceKind"] = "skill"
	single["targetId"] = "codex-user-skills"
	single["filename"] = "SKILL.md"
	view := mustSync(t, s, p, single)
	first := mustSync(t, s, p, syncApply("first", "one", p, single, view.CurrentHash))
	// Simulate a pre-bundle Node that kept the receipt but no ownership map.
	disk, err := s.load()
	if err != nil {
		t.Fatal(err)
	}
	disk.ManagedSkills = nil
	if err := s.save(disk); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(roots.Home, ".agents", "skills", "native-test")
	second := installBundle(t, s, p, "two", map[string]skillFixtureFile{"asset": {"added", 0600}})
	assertSyncFile(t, filepath.Join(path, "asset"), "added")
	mustSync(t, s, p, syncRollback("undo-two", "two", p, second))
	assertSyncFile(t, filepath.Join(path, "SKILL.md"), nativeBundleMain)
	mustSync(t, s, p, syncRollback("undo-one", "first", p, first))
	if _, err := os.Stat(filepath.Join(path, "SKILL.md")); !os.IsNotExist(err) {
		t.Fatal("legacy file remained after restoration")
	}
}
