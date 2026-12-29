package platform

import (
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func TestForkSelfConfigEnv(t *testing.T) {
	t.Setenv("AI_BUILDER_TEST_MIGRATION", "legacy")
	t.Setenv("FORKSELF_TEST_MIGRATION", "current")
	if got := ConfigEnv("FORKSELF_TEST_MIGRATION"); got != "current" {
		t.Fatal(got)
	}
	t.Setenv("FORKSELF_TEST_MIGRATION", "")
	if got := ConfigEnv("FORKSELF_TEST_MIGRATION"); got != "" {
		t.Fatal("explicit empty must stay empty")
	}
	if err := os.Unsetenv("FORKSELF_TEST_MIGRATION"); err != nil {
		t.Fatal(err)
	}
	if got := ConfigEnv("FORKSELF_TEST_MIGRATION"); got != "" {
		t.Fatalf("removed AI_BUILDER_* fallback must not be read, got %q", got)
	}
}

func TestForkSelfCredentialPaths(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	legacy := filepath.Join(home, ".aib", "credentials.json")
	current := filepath.Join(home, ".forkself", "credentials.json")
	if err := syncAtomic(legacy, []byte("{}")); err != nil {
		t.Fatal(err)
	}
	if path, err := aibCredentialPath(); err != nil || path != current {
		t.Fatal(path, err)
	}
}

func TestForkSelfCLIAliases(t *testing.T) {
	originalPath := os.Getenv("PATH")
	statePath := filepath.Join(t.TempDir(), "state.json")
	suffix := ""
	if runtime.GOOS == "windows" {
		suffix = ".exe"
	}
	staleLegacy := filepath.Join(statePath+".bin", "aib"+suffix)
	if err := syncAtomic(staleLegacy, []byte("stale")); err != nil {
		t.Fatal(err)
	}
	path, err := prepareAIB(statePath)
	if err != nil {
		t.Fatal(err)
	}
	if os.Getenv("PATH") != originalPath {
		t.Fatal("CLI setup changed the Node process PATH")
	}
	if filepath.Base(path) != "forkself"+suffix {
		t.Fatal(path)
	}
	if info, err := os.Stat(filepath.Join(filepath.Dir(path), "forkself"+suffix)); err != nil || !info.Mode().IsRegular() {
		t.Fatal("forkself", err)
	}
	if _, err := os.Stat(staleLegacy); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("expected stale legacy aib alias to be removed, got %v", err)
	}
	userDir := t.TempDir()
	t.Setenv("PATH", managedCLIPath(path, userDir))
	alias := filepath.Join(filepath.Dir(path), "aliases", "fs"+suffix)
	if got, err := exec.LookPath("fs"); err != nil || got != alias {
		t.Fatal("missing managed fs alias", got, err)
	}
	userFS := filepath.Join(userDir, "fs"+suffix)
	if err := os.WriteFile(userFS, []byte("user command"), 0700); err != nil {
		t.Fatal(err)
	}
	if got, err := exec.LookPath("fs"); err != nil || got != userFS {
		t.Fatal("managed fs shadows an existing executable", got, err)
	}
	if parts := filepath.SplitList(managedCLIPath(path, "")); len(parts) != 2 || parts[0] != filepath.Dir(path) || parts[1] != filepath.Dir(alias) {
		t.Fatal("empty host PATH must not add a current-directory entry", parts)
	}
}

func TestForkSelfCLIRefreshesAliasAfterUpgrade(t *testing.T) {
	dir := t.TempDir()
	for _, version := range []string{"old", "new"} {
		source := filepath.Join(dir, version)
		if err := os.WriteFile(source, []byte(version), 0700); err != nil {
			t.Fatal(err)
		}
		alias, err := installCLI(dir, source, "fs", true)
		if err != nil {
			t.Fatal(err)
		}
		if got, err := os.ReadFile(alias); err != nil || string(got) != version {
			t.Fatal("incorrect fs version after upgrade", string(got), err)
		}
	}
}

func TestForkSelfSkillMigration(t *testing.T) {
	for _, mode := range []string{"managed", "modified", "extra-files", "unmanaged", "custom-target"} {
		t.Run(mode, func(t *testing.T) {
			s, err := OpenStore(filepath.Join(t.TempDir(), "state.json"), "http://localhost")
			if err != nil {
				t.Fatal(err)
			}
			defer s.Close()
			root := t.TempDir()
			oldPath := filepath.Join(root, "ai-builder", "SKILL.md")
			newPath := filepath.Join(root, "forkself", "SKILL.md")
			original := []byte("name: ai-builder")
			if mode != "unmanaged" {
				s.data.BuiltinSkillHashes = map[string]string{oldPath: syncHash(original)}
			}
			if mode == "modified" {
				original = append(original, []byte(" (edited)")...)
			}
			if err := syncAtomic(oldPath, original); err != nil {
				t.Fatal(err)
			}
			if mode == "extra-files" {
				if err := syncAtomic(filepath.Join(filepath.Dir(oldPath), "support.md"), []byte("extra")); err != nil {
					t.Fatal(err)
				}
			}
			want := builtinForkSelfSkill
			if !strings.Contains(want, "name: forkself") || !strings.Contains(want, "forkself status") {
				t.Fatal("incorrect built-in CLI or skill name")
			}
			if mode == "custom-target" {
				want = "custom forkself"
				if err := syncAtomic(newPath, []byte(want)); err != nil {
					t.Fatal(err)
				}
			}
			for range 2 {
				if err := s.provisionBuiltinSkill(newPath); err != nil {
					t.Fatal(err)
				}
			}
			if raw, err := os.ReadFile(newPath); err != nil || string(raw) != want {
				t.Fatal("unexpected new skill", err)
			}
			raw, err := os.ReadFile(oldPath)
			if mode == "managed" {
				if !errors.Is(err, os.ErrNotExist) || s.data.BuiltinSkillHashes[oldPath] != "" {
					t.Fatal("legacy managed skill remains")
				}
			} else if err != nil || string(raw) != string(original) {
				t.Fatal("changed a user-owned skill", err)
			}
		})
	}
}
