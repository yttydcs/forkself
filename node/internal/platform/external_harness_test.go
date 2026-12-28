package platform

import (
	"bytes"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func writeHarnessFile(t *testing.T, path string, value any) {
	t.Helper()
	raw, err := json.Marshal(value)
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(path, raw, 0600); err != nil {
		t.Fatal(err)
	}
}

func TestExternalHarnessInMemoryHistoryAndCommandCatalog(t *testing.T) {
	peer := v2Profile(t, "acp", "v2-peer-acp")
	m := harnessManifest{SchemaVersion: 1, ID: "memory", Protocol: "acp", Name: "Memory", Version: "1", Command: peer.Command, Args: peer.Args, DisableResume: true}
	cwd := t.TempDir()
	profile, err := (installedHarness{Manifest: m}).profile(cwd)
	if err != nil {
		t.Fatal(err)
	}
	ctx := nativeContext(t)
	a, err := NewACP(profile, cwd, newNativeSink().emit)
	if err != nil {
		t.Fatal(err)
	}
	defer a.Close()
	if _, _, err = a.Open(ctx, "previous"); err == nil {
		t.Fatal("in-memory history cannot resume")
	}
	if _, caps, err := a.Open(ctx, ""); err != nil || caps.Resume {
		t.Fatalf("resume should be disabled: %+v %v", caps, err)
	}
	result, err := a.(catalogAdapter).Catalog(ctx)
	if err != nil || result.Capabilities.NativeHistory {
		t.Fatal("unexpected history support", err)
	}
	r := &Runtime{}
	oldSnapshot := r.catalogSnapshot(profile)
	m.Args = []string{"-test.run=^TestACPDelayedCommandsPeer$", "--", "acp-commands-only"}
	m.Version = "2"
	p, err := (installedHarness{Manifest: m}).profile(cwd)
	if err != nil || oldSnapshot.matchesPlugin(p) {
		t.Fatal("catalog identity was reused", err)
	}
	key := catalogKey(p, cwd, "p", "stale-model")
	other := catalogKey(p, cwd, "other", "stale-model")
	r.saveCatalog(key, result)
	r.saveCatalog(other, result)
	request := InspectionRequest{Kind: "catalog", HarnessID: p.ID, ProjectID: "p", ForceRefresh: true}
	result, err = r.catalogInspection(ctx, p, cwd, request)
	if err != nil || result.Catalog == nil || result.Catalog.State != "ready" || result.Models == nil || len(result.Models) != 0 || len(result.Tokens) != 1 || result.Tokens[0].Name != "help" {
		t.Fatalf("commands-only probe: %+v %v", result, err)
	}
	if _, ok := r.cachedCatalog(key); ok {
		t.Fatal("stale model survived command-only refresh")
	}
	if _, ok := r.cachedCatalog(other); !ok {
		t.Fatal("cleared a different project's cache")
	}
	if pluginCommandCatalog(peer, result, "") || pluginCommandCatalog(p, result, "specific") {
		t.Fatal("command-only success extended to a different protocol contract")
	}
	result.Tokens = nil
	if pluginCommandCatalog(p, result, "") {
		t.Fatal("accepted an empty catalog")
	}
}

func TestExternalHarnessRegistryFailureLeavesBuiltinAvailable(t *testing.T) {
	dir := t.TempDir()
	state := filepath.Join(dir, "state.json")
	p := v2Profile(t, "acp", "v2-peer-acp")
	r := &Runtime{cfg: Config{Harnesses: []HarnessConfig{p}}, store: &Store{path: state}, discovered: map[string]Harness{}, probe: Discover}
	registry := filepath.Join(harnessPluginDir(state), "index.json")
	entries := []harnessInstallation{{Current: installedHarness{Manifest: harnessManifest{SchemaVersion: 1, ID: "sample", Protocol: "acp", Name: "Example", Command: p.Command, Version: "1"}}}}
	raw, err := json.Marshal(entries)
	if err != nil {
		t.Fatal(err)
	}
	if err = syncAtomic(registry, raw); err != nil {
		t.Fatal(err)
	}
	if err = r.reloadHarnessPlugins(false); err != nil || len(r.harnesses()) != 2 {
		t.Fatal("load", err)
	}
	if err = syncAtomic(registry, []byte("{")); err != nil {
		t.Fatal(err)
	}
	if err = r.reloadHarnessPlugins(false); err == nil || len(r.harnesses()) != 1 || r.harnesses()[0].ID != p.ID {
		t.Fatal("bad index disrupted native configuration or kept stale profiles")
	}
	if err = syncAtomic(registry, raw); err != nil {
		t.Fatal(err)
	}
	if err = r.reloadHarnessPlugins(false); err != nil || len(r.harnesses()) != 2 {
		t.Fatal("recovery", err)
	}
	t.Setenv("FORKSELF_SESSION_ID", "test")
	if err = RunHarnessPlugin([]string{"remove", "sample"}, "config", state, &bytes.Buffer{}); err == nil || !strings.Contains(err.Error(), "outside") {
		t.Fatal("managed session reached local plugin administration", err)
	}
}

func TestExternalHarnessReloadRollbackAndIsolation(t *testing.T) {
	root := t.TempDir()
	cfg := Config{Name: "test", ControllerURL: "https://controller.invalid", Roots: []string{root}, Capacity: 3, DisableAutoDiscovery: true}
	configPath, state, manifest := filepath.Join(root, "config.json"), filepath.Join(t.TempDir(), "state.json"), filepath.Join(root, "manifest.json")
	writeHarnessFile(t, configPath, cfg)
	r, err := NewRuntime(cfg, state)
	if err != nil {
		t.Fatal(err)
	}
	defer r.store.Close()
	run := func(args ...string) string {
		t.Helper()
		var buf bytes.Buffer
		if err := RunHarnessPlugin(args, configPath, state, &buf); err != nil {
			t.Fatal(err)
		}
		return buf.String()
	}
	peer := v2Profile(t, "acp", "v2-peer-acp")
	data, err := os.ReadFile(peer.Command)
	if err != nil {
		t.Fatal(err)
	}
	adapter := "sample-adapter.exe"
	if err = os.WriteFile(filepath.Join(root, adapter), data, 0700); err != nil {
		t.Fatal(err)
	}
	m := harnessManifest{SchemaVersion: 1, ID: "local-acp", Name: "Codex", Protocol: "acp", Version: "1.0", Adapter: adapter, Args: peer.Args}
	writeHarnessFile(t, manifest, m)
	run("check", manifest)
	if run("list") != "" {
		t.Fatal("check mutated local registry")
	}
	run("install", manifest)
	run("install", manifest)
	if err = r.reloadHarnessPlugins(false); err != nil {
		t.Fatal(err)
	}
	first, err := r.profile(m.ID)
	if err != nil {
		t.Fatal(err)
	}
	if first.Command == peer.Command || pluginForCommand(first) != nil || accountVendor(first) != "" || syncVendor(first) != "" || canProvisionBuiltinSkill(first) {
		t.Fatal("external profile inherited a native identity")
	}
	if len(r.machinePayload()["harnesses"].([]Harness)) != 0 {
		t.Fatal("unexpected external entry for an older Controller")
	}
	r.client.harnessPlugins.Store(true)
	hs := r.machinePayload()["harnesses"].([]Harness)
	if len(hs) != 1 || hs[0].PluginVersion != "1.0" || !hs[0].Available {
		t.Fatalf("incorrect discovery %+v", hs)
	}
	ctx := nativeContext(t)
	driver, _ := lookupHarnessProtocol(first.Protocol)
	a, err := driver.newAdapter(r, "sample-session", &ownedSession{}, first, root, newNativeSink().emit)
	if err != nil {
		t.Fatal(err)
	}
	defer a.Close()
	if _, _, err = a.Open(ctx, ""); err != nil {
		t.Fatal(err)
	}
	c, err := a.(catalogAdapter).Catalog(ctx)
	if err != nil || len(c.Models) != 2 {
		t.Fatalf("expected two native models: %v", err)
	}
	m.Adapter = ""
	m.Command = peer.Command
	writeHarnessFile(t, manifest, m)
	if err := RunHarnessPlugin([]string{"install", manifest}, configPath, state, &bytes.Buffer{}); err == nil {
		t.Fatal("changed package reused version")
	}
	m.Version = "2"
	writeHarnessFile(t, manifest, m)
	run("install", manifest)
	if err = r.reloadHarnessPlugins(false); err != nil {
		t.Fatal(err)
	}
	second, err := r.profile(m.ID)
	if err != nil || second.external.version != "2" || second.Command == first.Command || negotiationKey(first) == negotiationKey(second) {
		t.Fatalf("failed to upgrade %v", err)
	}
	run("rollback", m.ID)
	if err = r.reloadHarnessPlugins(false); err != nil {
		t.Fatal(err)
	}
	restored, err := r.profile(m.ID)
	if err != nil || restored.Command != first.Command || profileFingerprint(restored) != profileFingerprint(first) {
		t.Fatal("rollback did not restore original executable identity")
	}
	run("remove", m.ID)
	if err = r.reloadHarnessPlugins(false); err != nil {
		t.Fatal(err)
	}
	if _, err = r.profile(m.ID); err == nil || run("list") != "" {
		t.Fatal("removed plugin still available")
	}
	future, err := a.(*ACP).StartMessage(ctx, "/test", "peer-reasoning", nil)
	if err != nil {
		t.Fatal(err)
	}
	if err = <-future; err != nil {
		t.Fatal(err)
	}
	if err = a.Close(); err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(first.Command, []byte("changed"), 0600); err != nil {
		t.Fatal(err)
	}
	if err = verifyHarnessAdapter(first); err == nil {
		t.Fatal("modified executable accepted")
	}
}

func TestExternalHarnessStartupDiagnostics(t *testing.T) {
	p := HarnessConfig{external: &externalHarness{}}
	for _, tc := range []struct {
		cause         error
		code, summary string
	}{
		{errors.New("Gemini API key is missing or not configured."), "auth_required", "execution device"},
		{errors.New("Authentication required"), "auth_required", "execution device"},
		{&acpStartupError{phase: "ACP initialization failed (startup=1ms)", cause: errors.New("hidden native context")}, "startup_failed", "handshake"},
	} {
		result := catalogFailure(InspectionResult{}, false, "", "", tc.cause, p)
		if result.Catalog.ErrorCode != tc.code || !strings.Contains(result.Catalog.Error, tc.summary) || strings.Contains(result.Catalog.Error, "hidden native context") {
			t.Fatalf("diagnostic: %+v", result.Catalog)
		}
	}
}

func TestExternalHarnessManifestBoundaries(t *testing.T) {
	m := harnessManifest{SchemaVersion: 1, ID: "example", Protocol: "acp", Version: "1", Name: "Example", Command: "codex"}
	for _, change := range []func(*harnessManifest){
		func(m *harnessManifest) { m.ID = "codex" },
		func(m *harnessManifest) { m.Protocol = "pi-rpc" },
		func(m *harnessManifest) { m.SkillDir = "~/.agents/skills" },
		func(m *harnessManifest) { m.SkillDir = "~/.codex/skills" },
		func(m *harnessManifest) { m.ID = "agents"; m.SkillDir = "~/.agents/skills" },
		func(m *harnessManifest) { m.Adapter = "same.exe" },
		func(m *harnessManifest) { m.Command = ""; m.Adapter = "../path.exe" },
		func(m *harnessManifest) { m.Command = "./relative" },
		func(m *harnessManifest) { m.Command = "//remote/agent" },
		func(m *harnessManifest) { m.Args = []string{"line\nbreak"} },
		func(m *harnessManifest) { m.StartupTimeoutSeconds = -1 },
	} {
		invalid := m
		change(&invalid)
		if invalid.validate() == nil {
			t.Errorf("invalid plugin accepted: %+v", invalid)
		}
	}
	if err := decodeHarnessJSON([]byte(`{"command":"one","command":"two"}`), &harnessManifest{}); err == nil {
		t.Fatal("duplicate JSON key")
	}
	if err := decodeHarnessJSON([]byte(`{"env":{"KEY":"value"}}`), &harnessManifest{}); err == nil {
		t.Fatal("unsupported fields")
	}
	entries := []harnessInstallation{{Current: installedHarness{Manifest: m}}}
	if _, err := installedProfiles(t.TempDir(), []HarnessConfig{{ID: "Example"}}, entries); err == nil {
		t.Fatal("overrode local profile")
	}
	p, err := entries[0].Current.profile(t.TempDir())
	if err != nil || accountVendor(p) != "" || pluginForCommand(p) != nil || !strings.Contains(canonicalHarnessKey(p, "Codex"), p.ID) {
		t.Fatal("command name claimed builtin identity")
	}
}
