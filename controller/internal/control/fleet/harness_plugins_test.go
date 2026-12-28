package fleet

import (
	"encoding/json"
	"slices"
	"strings"
	"testing"
)

func TestExternalPluginAccountsAreExplicitAndProviderBound(t *testing.T) {
	id := strings.Repeat("a", 48)
	provider := "plugin-" + id + "-" + strings.Repeat("a", 32)
	h := Harness{ID: id, Name: "Claude compatible", Protocol: "acp", Available: true, PluginVersion: "1", AccountProvider: provider}
	m := Machine{NodeReport: NodeReport{InstanceID: "node", OS: "linux", Arch: "amd64", Version: "1", Capacity: 1, AccountSync: true, Roots: []string{}, Harnesses: []Harness{h}}}
	if err := validateReport(m.NodeReport); err != nil {
		t.Fatal(err)
	}
	if AccountSyncProvider(m, id) != provider || AccountVendor(m, id) != "" || m.matchesAccountProvider(id, "claude") {
		t.Fatal("explicit provider unavailable or inherited a built-in account")
	}
	for _, bad := range []string{"codex", "plugin-other-" + strings.Repeat("a", 32), provider + "0", provider[:len(provider)-1], provider[:len(provider)-1] + "A"} {
		m.Harnesses[0].AccountProvider = bad
		if validateReport(m.NodeReport) == nil || AccountSyncProvider(m, id) != "" {
			t.Fatal("invalid plugin provider accepted", bad)
		}
	}
	m.Harnesses[0].AccountProvider = ""
	if validateReport(m.NodeReport) != nil || AccountSyncProvider(m, id) != "" || m.matchesAccountProvider(id, provider) {
		t.Fatal("plugin without explicit account capability should remain usable but isolated")
	}
	m.Harnesses[0] = h
	m.AccountSync = false
	if validateReport(m.NodeReport) == nil || m.matchesAccountProvider(id, provider) {
		t.Fatal("account sync disabled on node")
	}
	m.AccountSync = true
	m.Harnesses[0].PluginVersion = ""
	if validateReport(m.NodeReport) == nil || m.matchesAccountProvider(id, provider) {
		t.Fatal("legacy alias claimed a plugin provider")
	}
}

func TestChangedPluginCatalogs(t *testing.T) {
	before := []Harness{
		{ID: "removed", PluginVersion: "1"}, {ID: "legacy"}, {ID: "updated", PluginVersion: "1"},
		{ID: "account", PluginVersion: "1", AccountProvider: "plugin-account-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"},
		{ID: "unchanged", PluginVersion: "1", Available: true}, {ID: "codex"}, {ID: "replaced", PluginVersion: "1"},
	}
	after := []Harness{
		{ID: "codex", Name: "Codex"}, {ID: "unchanged", PluginVersion: "1"}, {ID: "updated", PluginVersion: "2"},
		{ID: "account", PluginVersion: "1", AccountProvider: "plugin-account-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"},
		{ID: "legacy", PluginVersion: "1"}, {ID: "replaced"}, {ID: "added", PluginVersion: "1"},
	}
	if got := changedPluginCatalogs(before, after); !slices.Equal(got, []string{"account", "added", "legacy", "removed", "replaced", "updated"}) {
		t.Fatalf("changed plugins = %v", got)
	}
}

func TestPluginCommandCatalog(t *testing.T) {
	const valid = `{"kind":"catalog","catalog":{"state":"ready"},"capabilities":{"commands":true,"models":false,"modelSelection":false},"models":[],"tokens":[{"kind":"command","prefix":"/","name":"run"}]}`
	if !isPluginCommandCatalog(json.RawMessage(valid)) {
		t.Fatal("ready command-only catalog was rejected")
	}
	for _, test := range [][2]string{
		{`"models":[]`, `"models":null`}, {`"models":[],`, ""}, {`"models":[]`, `"models":[{}]`},
		{`"commands":true`, `"commands":false`}, {`"models":false,`, ""}, {`"models":false`, `"models":true`},
		{`,"modelSelection":false`, ""}, {`"modelSelection":false`, `"modelSelection":true`},
		{`"ready"`, `"failed"`}, {`"ready"`, `"ready","error":"unavailable"`}, {`"ready"`, `"ready","activity":"failed"`},
		{`"kind":"catalog"`, `"kind":"catalog","defaultModelId":"m"`}, {`"kind":"catalog"`, `"kind":"catalog","errorCode":"error"`},
		{`"kind":"catalog"`, `"kind":"catalog","modelId":"m"`}, {`"command"`, `"skill"`}, {`"/"`, `"$"`}, {`"run"`, `""`},
		{`{"kind":"command","prefix":"/","name":"run"}`, ""},
	} {
		raw := strings.Replace(valid, test[0], test[1], 1)
		if isPluginCommandCatalog(json.RawMessage(raw)) {
			t.Errorf("invalid command-only catalog accepted: %s", raw)
		}
	}
}

func TestHarnessPluginReportAndAccountIsolation(t *testing.T) {
	h := Harness{ID: "review-tool", Name: "Claude Code with Codex", Protocol: "acp", Available: true, PluginVersion: "v1.0-rc_1"}
	report := NodeReport{InstanceID: "node", OS: "linux", Arch: "amd64", Version: "v1", Capacity: 1, Roots: []string{}, Harnesses: []Harness{h}}
	if err := validateReport(report); err != nil {
		t.Fatal(err)
	}
	if AccountVendor(Machine{NodeReport: report}, h.ID) != "" {
		t.Fatal("an external ACP adapter inherited an account by display name")
	}
	raw, err := json.Marshal(report)
	if err != nil || !strings.Contains(string(raw), `"pluginVersion":"v1.0-rc_1"`) {
		t.Fatal("plugin version lost from machine report", err)
	}
	for _, bad := range []struct{ id, version, protocol string }{
		{"codex", "v1", "acp"}, {"claude", "v1", "acp"}, {"Custom", "v1", "acp"},
		{"tool", "v1", "pi-rpc"}, {"tool", "v1", "codex-app-server"},
		{"tool", "-version", "acp"}, {"tool", "bad value", "acp"}, {"tool", "v1/2", "acp"},
		{"tool", strings.Repeat("v", 65), "acp"}, {strings.Repeat("a", 49), "v1", "acp"},
	} {
		report.Harnesses[0].ID, report.Harnesses[0].PluginVersion, report.Harnesses[0].Protocol = bad.id, bad.version, bad.protocol
		if err := validateReport(report); err == nil {
			t.Fatalf("accepted invalid plugin %+v", bad)
		}
	}
	h.ID, h.Name, h.PluginVersion = "work.claude", "Claude Code", ""
	report.Harnesses[0] = h
	if err := validateReport(report); err != nil || AccountVendor(Machine{NodeReport: report}, h.ID) != "claude" {
		t.Fatal("legacy ACP alias was rejected", err)
	}
	if raw, err := json.Marshal(report); err != nil || strings.Contains(string(raw), "pluginVersion") {
		t.Fatal("legacy report changed", err)
	}
}

func TestHarnessPluginNeedsExplicitSyncTarget(t *testing.T) {
	plugin := Harness{ID: "sample", Protocol: "acp", PluginVersion: "1"}
	legacy := Harness{ID: "sample", Protocol: "acp"}
	p := ConfigurationPolicy{MachineIDs: []string{"machine"}, Harnesses: []ConfigurationHarness{{MachineID: "machine", HarnessID: plugin.ID}}}
	for _, scope := range []string{"all", "machines", "harnesses"} {
		p.Scope = scope
		if !p.Matches("machine", legacy) || p.Matches("machine", plugin) != (scope == "harnesses") {
			t.Fatalf("wrong policy match for %s", scope)
		}
		if p.Matches("other", plugin) || p.Matches("machine", Harness{ID: "other", PluginVersion: "1"}) {
			t.Fatalf("scope %q leaked to another plugin or machine", scope)
		}
	}
}

func TestHarnessPluginOnlyAcceptsNativeSkills(t *testing.T) {
	for _, domain := range []SyncDomain{ResourceSync, ConfigurationSync} {
		version := int64(1)
		i := SyncIntent{SyncKey: SyncKey{Domain: domain, HarnessID: "sample"}, Action: "targets"}
		if domain == ConfigurationSync {
			if pluginSyncAllowed(i.policyRequest()) {
				t.Fatal("automatic plugin sync without a policy version")
			}
			i.PolicyVersion = &version
		}
		if !pluginSyncAllowed(i.policyRequest()) {
			t.Fatal("target discovery blocked")
		}
		for _, tc := range []struct {
			kind, filename, target, scope string
			allowed                       bool
		}{
			{"skill", "SKILL.md", "sample-user-skills", "user", true},
			{SkillBundleKind, SkillBundleFilename, "sample-user-skills", "user", true},
			{"skill", "SKILL.md", "sample-user-skills", "workspace", false},
			{"skill", "SKILL.md", "codex-user-skills", "user", false},
			{"json", "mcp.json", "sample-user-mcp", "user", false},
			{"text", "AGENTS.md", "sample-user-instructions", "user", false},
		} {
			raw, err := json.Marshal(ResourceIntent{ResourceKind: tc.kind, Filename: tc.filename, TargetID: tc.target, Scope: tc.scope})
			if err != nil {
				t.Fatal(err)
			}
			i.Desired = raw
			for _, action := range []string{"preview", "apply", "rollback"} {
				i.Action = action
				if pluginSyncAllowed(i.policyRequest()) != tc.allowed {
					t.Fatalf("%s: unexpected decision for %s %+v", domain, i.Action, tc)
				}
			}
		}
	}
	if pluginSyncAllowed(SyncRequest{Key: SyncKey{Domain: AccountSync, HarnessID: "sample"}, Action: "push"}) {
		t.Fatal("stale account operation delivered to an external plugin")
	}
	if pluginSyncAllowed(SyncRequest{Key: SyncKey{Domain: ResourceSync, HarnessID: "sample"}, Action: "targets", Secret: []byte("sensitive")}) {
		t.Fatal("target discovery must not carry resource content")
	}
}

// Before a worker reports its installed tools, the scheduler relies on this
// image-specific preference order and the existing wire IDs.
func TestManagedHarnessDefaultsBeforeDiscovery(t *testing.T) {
	order := []string{"codex", "pi", "claude", "antigravity", "opencode", "copilot", "qwen"}
	got := defaultManagedHarnesses()
	if len(got) != len(order) {
		t.Fatalf("unexpected managed tools: %+v", got)
	}
	for i, id := range order {
		h := got[i]
		if h.ID != id || h.Name != id || !h.Available {
			t.Fatalf("expected %s at position %d, got %+v", id, i, h)
		}
		protocol := "acp"
		caps := Capabilities{Prompt: true, Interrupt: true, Inspect: true, Permissions: true}
		switch id {
		case "codex":
			protocol, caps.Resume = "codex-app-server", true
		case "pi":
			protocol, caps.Resume, caps.Permissions = "pi-rpc", true, false
		}
		if h.Protocol != protocol || h.Capabilities != caps {
			t.Fatalf("changed protocol or initial capabilities for %s: %+v", id, h)
		}
	}
}
