package resources

import (
	"encoding/json"
	"testing"
	"time"
)

func TestPluginAccountPayloadOnlyFromDevice(t *testing.T) {
	const provider = "plugin-sample-0123456789abcdef0123456789abcdef"
	p := AccountPayloadEnvelope{Version: 1, Vendor: provider, Format: "plugin_account_json_v1", AuthKind: "service_credentials", RawJSON: json.RawMessage(`{"z": 1, "a": 12345678901234567890}`)}
	hash, err := NormalizeAccountPayload(&p)
	if err != nil || hash == "" || string(p.RawJSON) != `{"a":12345678901234567890,"z":1}` {
		t.Fatalf("normalization lost opaque fields: %s, %v", p.RawJSON, err)
	}
	for _, change := range []func(*AccountPayloadEnvelope){
		func(v *AccountPayloadEnvelope) { v.Version = 2 },
		func(v *AccountPayloadEnvelope) { v.AuthKind = "api_key" },
		func(v *AccountPayloadEnvelope) { v.Vendor = "codex" },
		func(v *AccountPayloadEnvelope) { v.Vendor = "plugin-sample" },
		func(v *AccountPayloadEnvelope) { v.Format = "antigravity_adc_v1" },
		func(v *AccountPayloadEnvelope) { v.Token = "unexpected" },
		func(v *AccountPayloadEnvelope) { v.Providers = map[string]json.RawMessage{} },
		func(v *AccountPayloadEnvelope) { v.ConfigFields = map[string]string{} },
		func(v *AccountPayloadEnvelope) { v.RawJSON = json.RawMessage(`{  }`) },
		func(v *AccountPayloadEnvelope) { v.RawJSON = json.RawMessage(`[]`) },
		func(v *AccountPayloadEnvelope) { v.RawJSON = json.RawMessage(`null`) },
	} {
		bad := p
		change(&bad)
		if _, err := NormalizeAccountPayload(&bad); err == nil {
			t.Fatal("accepted invalid plugin payload", bad.Format, bad.AuthKind)
		}
	}
	meta := SubscriptionAccount{Provider: provider}
	if validSubscriptionAccount(&meta) || SetAccountPayloadMetadata(&meta, &p) == nil || SupportedAccountProvider(provider) {
		t.Fatal("external credentials must not be manually created or eligible for pools")
	}
	now := time.Now()
	meta.SourceKind, meta.SourceHarnessID, meta.SourceMachineID, meta.PulledAt = "pulled", "sample", "source-node", &now
	applyAccountPayloadMetadata(&meta, &p, hash)
	if !validSubscriptionAccount(&meta) || meta.SyncStrategy != "file_replace" {
		t.Fatal("device capture rejected")
	}
	meta.SourceHarnessID = "codex"
	if validSubscriptionAccount(&meta) {
		t.Fatal("capture source did not match provider")
	}
}
