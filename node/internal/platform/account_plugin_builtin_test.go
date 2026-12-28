package platform

import (
	"encoding/json"
	"os"
	"strings"
	"testing"
)

func TestBuiltinAccountImportStagesProviderAndSettings(t *testing.T) {
	f := newAccountSyncFixture(t)
	profile := HarnessConfig{ID: "pi"}
	paths, err := f.engine.resolve(profile)
	if err != nil {
		t.Fatal(err)
	}
	const auth = `{"local":{"key":"unchanged"}}`
	const settings = `{"theme":"dark"}`
	writeAccountFixture(t, paths.Auth, auth)
	writeAccountFixture(t, paths.Settings, settings)
	transfer := accountTransfer{ctx: t.Context(), s: f.engine, profile: profile, paths: paths, selected: []string{"chosen"}}
	payload := AccountPayloadEnvelope{
		Version: 1, Vendor: "pi", Format: "pi_auth_providers_v1", AuthKind: "provider_bundle",
		Providers: map[string]json.RawMessage{
			"chosen": json.RawMessage(`{"key":"fixture"}`),
			"other":  json.RawMessage(`{"key":"excluded"}`),
		},
		ConfigFields: map[string]string{"defaultProvider": "chosen", "defaultModel": "model-1"},
	}
	plan := newAccountWritePlan(profile, f.engine, "native_file")
	if err := importPiAccount(transfer, payload, plan); err != nil {
		t.Fatal(err)
	}
	merged, err := accountJSONObject(plan.changes[paths.Auth])
	if err != nil || len(merged) != 2 || merged["local"] == nil || merged["chosen"] == nil {
		t.Fatal("provider plan ignored the selection or local entries")
	}
	staged, err := accountJSONObject(plan.changes[paths.Settings])
	if err != nil || accountString(staged, "theme") != "dark" || accountString(staged, "defaultProvider") != "chosen" || accountString(staged, "defaultModel") != "model-1" {
		t.Fatal("settings plan is incomplete")
	}
	if string(readAccountFixture(t, paths.Auth)) != auth || string(readAccountFixture(t, paths.Settings)) != settings {
		t.Fatal("adapter wrote native files before transaction commit")
	}
	assertAccountAbsent(t, f.engine.envPath(profile.ID))
}

func TestBuiltinAccountClearStagesKeyringAndPreservesUnreadableStandalone(t *testing.T) {
	f := newAccountSyncFixture(t)
	f.keyring.available = true
	if err := f.keyring.Set(antigravityKeyringService, antigravityKeyringUser, "fixture"); err != nil {
		t.Fatal(err)
	}
	profile := HarnessConfig{ID: "antigravity"}
	paths, err := f.engine.resolve(profile)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(paths.StandaloneAuth, 0700); err != nil {
		t.Fatal(err)
	}
	transfer := accountTransfer{ctx: t.Context(), s: f.engine, profile: profile, paths: paths}
	plan := newAccountWritePlan(profile, f.engine, "")
	if err := clearAntigravityAccount(transfer, plan); err != nil {
		t.Fatal(err)
	}
	target := accountKeyringTarget{Service: antigravityKeyringService, User: antigravityKeyringUser}
	if value, ok := plan.keyringChanges[target]; !ok || value != nil {
		t.Fatal("keyring deletion was not staged")
	}
	if value, ok, err := f.keyring.Get(target.Service, target.User); err != nil || !ok || value != "fixture" {
		t.Fatal("adapter changed the keyring before commit")
	}
	if _, ok := plan.changes[paths.StandaloneAuth]; ok || !strings.Contains(strings.Join(plan.warnings, " "), "standalone") {
		t.Fatal("unreadable standalone data was not preserved with a warning")
	}
	if _, ok := plan.changes[paths.HostADC]; ok {
		t.Fatal("attempted to clear unmanaged host credentials")
	}
}
