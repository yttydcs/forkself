package platform

import (
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"testing"
)

// Existing native bindings are keyed by the entire launch profile, including
// the distinction between an empty argument list and a nil slice.
func TestHarnessPluginLaunchCompatibility(t *testing.T) {
	legacy := []HarnessConfig{
		{ID: "codex", Name: "Codex", Protocol: "codex-app-server", Command: "codex", Args: []string{"app-server", "--listen", "stdio://"}},
		{ID: "antigravity", Name: "Antigravity CLI", Protocol: "acp", Command: "agy", Args: []string{"acp"}, StartupTimeoutSeconds: 90},
		{ID: "claude", Name: "Claude ACP", Protocol: "acp", Command: "claude-agent-acp", Args: []string{}},
		{ID: "opencode", Name: "OpenCode", Protocol: "acp", Command: "opencode", Args: []string{"acp"}},
		{ID: "copilot", Name: "Copilot CLI", Protocol: "acp", Command: "copilot", Args: []string{"--acp", "--stdio"}},
		{ID: "qwen", Name: "Qwen Code", Protocol: "acp", Command: "qwen", Args: []string{"--acp"}},
		{ID: "pi", Name: "Pi", Protocol: "pi-rpc", Command: "pi", Args: []string{"--mode", "rpc"}, StartupTimeoutSeconds: 120},
	}
	got := Presets()
	if len(got) < len(legacy) || !reflect.DeepEqual(got[:len(legacy)], legacy) {
		t.Fatalf("legacy launch profiles changed: %#v", got)
	}
	got[0].Args[0] = "mutated"
	if profileFingerprint(Presets()[0]) != profileFingerprint(legacy[0]) {
		t.Fatal("a caller mutated another session's profile")
	}
	custom := HarnessConfig{ID: "codex", Name: "Owner override", Protocol: "acp", Command: "wrapper"}
	merged := mergeHarnessProfiles([]HarnessConfig{custom}, true)
	if len(merged) != len(got) || !reflect.DeepEqual(merged[0], custom) || !reflect.DeepEqual(merged[1:], got[1:]) {
		t.Fatalf("explicit config lost precedence: %+v", merged)
	}
}

func TestHarnessPluginDiscoveryAndNativeTargets(t *testing.T) {
	bin := t.TempDir()
	t.Setenv("PATH", bin)
	profiles := Presets()
	catalog := BuiltinHarnessCatalog()
	if len(catalog) != len(profiles) {
		t.Fatal("catalog and preset counts differ")
	}
	for i, h := range discoverProfiles(profiles, false) {
		if h.Available || h.Capabilities != (Capabilities{}) {
			t.Fatalf("missing %s advertised", h.ID)
		}
		path := filepath.Join(bin, profiles[i].Command)
		if runtime.GOOS == "windows" {
			path += ".cmd"
		}
		if err := os.WriteFile(path, nil, 0700); err != nil {
			t.Fatal(err)
		}
	}
	seen := map[string]bool{}
	for i, h := range discoverProfiles(profiles, false) {
		p, info := profiles[i], catalog[i]
		if seen[p.ID] || pluginByID(p.ID) == nil || pluginForCommand(p) != pluginByID(p.ID) {
			t.Fatalf("ambiguous plugin %q", p.ID)
		}
		seen[p.ID] = true
		if !h.Available || !h.Capabilities.Prompt || h.Capabilities != info.Defaults || info.ID != h.ID || info.Protocol != h.Protocol || info.Command != p.Command {
			t.Fatalf("%s discovery disagrees with catalog: %+v %+v", p.ID, h, info)
		}
		if canonicalHarnessKey(p, "") != p.Protocol+":"+p.ID || accountVendor(p) != pluginByID(p.ID).account.vendor {
			t.Fatalf("incorrect catalog or account identity for %s", p.ID)
		}
		full := false
		switch p.ID {
		case "codex", "pi", "antigravity":
			full = true
		case "claude", "opencode", "copilot", "qwen":
			// The additional plugins only offer native Skill sync.
		default:
			if pluginByID(p.ID).resources == nil && (info.SkillSync || info.MCPSync || syncVendor(p) != "") {
				t.Fatalf("unexpected resource integration for %s", p.ID)
			}
			continue
		}
		if !info.SkillSync || info.MCPSync != full || syncVendor(p) != p.ID {
			t.Fatalf("incorrect resources for %s: %+v", p.ID, info)
		}
		if targets := syncTargets(p.ID); !full && (len(targets) != 1 || targets[0].ID != p.ID+"-user-skills" || !reflect.DeepEqual(targets[0].Scopes, []string{"user"})) {
			t.Fatalf("unexpected native targets for %s: %+v", p.ID, targets)
		}
	}
}

func TestHarnessPluginDiscoveryFallbackBoundaries(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("PATH", dir)
	calls := 0
	errProbe := errors.New("package lookup failure")
	probe := harnessDiscovery{fallback: func(string) (string, error) { calls++; return "", errProbe }}
	if _, err := probe.resolve("forkself-uninstalled-test", false); err == nil {
		t.Fatal("disabled auto discovery reported success")
	}
	if _, err := probe.resolve(filepath.Join(dir, "forkself-uninstalled-test"), true); err == nil {
		t.Fatal("missing absolute path reported success")
	}
	if calls != 0 {
		t.Fatal("disabled discovery or explicit path ran package lookup")
	}
	if _, err := probe.resolve("forkself-uninstalled-test", true); !errors.Is(err, errProbe) || calls != 1 {
		t.Fatalf("lost package lookup error: %v, calls %d", err, calls)
	}
}

func TestHarnessPluginPersonalSkillDirectories(t *testing.T) {
	for _, tc := range []struct{ vendor, env, folder string }{
		{"claude", "CLAUDE_CONFIG_DIR", "skills"},
		{"qwen", "QWEN_HOME", "skills"},
		{"copilot", "COPILOT_HOME", "skills"},
		{"opencode", "OPENCODE_CONFIG_DIR", "skills"},
		{"opencode", "XDG_CONFIG_HOME", "opencode/skills"},
	} {
		t.Run(tc.env, func(t *testing.T) {
			s, roots, _ := syncFixture(t)
			t.Setenv("HOME", roots.Home)
			t.Setenv("USERPROFILE", roots.Home)
			t.Setenv("OPENCODE_CONFIG_DIR", "")
			t.Setenv("XDG_CONFIG_HOME", filepath.Join(roots.Home, "other-xdg"))
			custom := filepath.Join(roots.Home, "custom")
			t.Setenv(tc.env, custom)
			if tc.vendor == "qwen" {
				t.Setenv(tc.env, "~/custom")
			}
			s.resolve = nativeResourceRoots
			dir := filepath.Join(custom, tc.folder)
			path, err := builtinSkillPath(tc.vendor)
			if err != nil || path != filepath.Join(dir, "forkself", "SKILL.md") {
				t.Fatalf("wrong builtin skill location %q: %v", path, err)
			}
			p := pluginByID(tc.vendor).preset
			preview := syncPreview("preview", p, nativeBundleMain)
			preview["targetId"], preview["resourceKind"], preview["filename"] = tc.vendor+"-user-skills", "skill", "SKILL.md"
			view := mustSync(t, s, p, preview)
			if !view.SafeToAutoApply || view.PathLabel != "$"+tc.env+"/"+tc.folder+"/native-test/SKILL.md" {
				t.Fatalf("wrong native preview: %+v", view)
			}
			initial := mustSync(t, s, p, syncApply("apply", "preview", p, preview, view.CurrentHash))
			file := filepath.Join(dir, "native-test", "SKILL.md")
			assertSyncFile(t, file, nativeBundleMain)
			mustSync(t, s, p, syncRollback("rollback", "apply", p, initial))
			if _, err := os.Stat(file); !os.IsNotExist(err) {
				t.Fatal("rollback did not remove skill", err)
			}
			t.Setenv(tc.env, "relative")
			if _, err := builtinSkillPath(tc.vendor); err == nil {
				t.Fatal("relative skill directory accepted")
			}
			preview["operationId"] = "relative"
			if _, err := s.Handle(t.Context(), p, preview); err == nil {
				t.Fatal("relative native sync root accepted")
			}
		})
	}
}

func TestHarnessPluginRejectsReservedClaudeSkill(t *testing.T) {
	s, _, _ := syncFixture(t)
	p := pluginByID("claude").preset
	preview := syncPreview("preview", p, "---\nname: synced\ndescription: Test skill\n---\n")
	preview["targetId"], preview["resourceKind"], preview["filename"] = "claude-user-skills", "skill", "SKILL.md"
	if _, err := s.Handle(t.Context(), p, preview); err == nil {
		t.Fatal("allowed managing Claude's synced skills folder")
	}
}

func TestHarnessPluginRefusesLinkedPersonalSkills(t *testing.T) {
	s, roots, _ := syncFixture(t)
	other := t.TempDir()
	link := filepath.Join(roots.Home, "redirect")
	fixtureTransferLink(t, other, link)
	t.Setenv("CLAUDE_CONFIG_DIR", link)
	s.resolve = nativeResourceRoots
	store, err := OpenStore(filepath.Join(roots.Home, "state.json"), "http://localhost")
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	r := &Runtime{store: store}
	if err := r.provisionBuiltinSkill("claude"); err == nil {
		t.Fatal("built-in provisioning followed a symbolic link")
	}
	p := pluginByID("claude").preset
	if _, err := s.Handle(t.Context(), p, bundlePreview(t, p, "linked", nil)); err == nil {
		t.Fatal("bundle preview followed a symbolic link")
	}
	if _, err := os.Stat(filepath.Join(other, "skills")); !os.IsNotExist(err) {
		t.Fatal("linked directory was changed", err)
	}
}

func TestHarnessPluginRejectsUnverifiedResourceWriters(t *testing.T) {
	for _, p := range Presets() {
		id := p.ID
		p.Command = "company-" + id
		if canProvisionBuiltinSkill(p) != (id == "codex" || id == "pi") || syncVendor(p) != "" {
			t.Fatalf("wrong skill policy for wrapper %s", id)
		}
		p = pluginByID(id).preset
		p.ID = "another-" + id
		if canProvisionBuiltinSkill(p) || syncVendor(p) != id {
			t.Fatalf("wrong skill policy for alias %s", id)
		}
	}
	wrapper := HarnessConfig{ID: "antigravity", Name: "Antigravity CLI", Protocol: "acp", Command: "wrapper"}
	if accountVendor(wrapper) != "antigravity" || canonicalHarnessKey(wrapper, "") != "" || canonicalHarnessKey(wrapper, "Antigravity ACP Server") != "acp:antigravity" {
		t.Fatal("account hints and native catalog identity were conflated")
	}
	for _, p := range []HarnessConfig{wrapper, {ID: "pi", Protocol: "acp", Command: "pi"}, {ID: "custom", Protocol: "pi-rpc", Command: "pi.cmd.exe"}, {ID: "claude", Protocol: "acp", Command: "claude"}} {
		if syncVendor(p) != "" {
			t.Fatalf("unexpected resource writer for %+v", p)
		}
	}
	if syncVendor(HarnessConfig{ID: "custom", Protocol: "pi-rpc", Command: "C:\\bin\\PI.CMD"}) != "pi" {
		t.Fatal("verified command alias rejected")
	}
	roots := resourceSyncRoots{Home: t.TempDir()}
	if root, _ := nativeSkillRoot(roots, "unknown"); root != "" || len(syncTargets("unknown")) != 0 {
		t.Fatal("unknown vendor inherited resource layout")
	}
	base, _ := nativeSkillRoot(roots, "antigravity")
	disk := &resourceSyncDisk{Receipts: map[string]resourceSyncReceipt{"op": {
		Bundle: true, Pending: true, Vendor: "unknown", TargetID: "unknown-user-skills", Path: filepath.Join(base, "sample"), Stage: ".forkself-skill-test",
	}}}
	if err := (&ResourceSync{}).recoverBundles(disk, roots); err == nil {
		t.Fatal("recovered an unknown vendor into another tool's skill directory")
	}
}
