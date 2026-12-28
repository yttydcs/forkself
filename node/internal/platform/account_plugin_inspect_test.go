package platform

import (
	"encoding/json"
	"slices"
	"testing"
)

func TestBuiltinAccountProbeRegistration(t *testing.T) {
	for _, tc := range []struct {
		vendor, strategy string
		modes            []string
		quota            bool
	}{
		{"codex", "file_replace", []string{"native_file"}, true},
		{"antigravity", "adc_or_file", []string{"native_file", "managed_env"}, true},
		{"pi", "json_provider_merge", []string{"native_file"}, false},
		{"opencode", "json_provider_merge", []string{"native_file"}, false},
		{"copilot", "env_or_file", []string{"managed_env"}, false},
		{"claude", "env_or_file", []string{"native_file", "managed_env"}, false},
		{"qwen", "file_plus_config", []string{"native_file", "managed_env"}, false},
	} {
		t.Run(tc.vendor, func(t *testing.T) {
			p := pluginByID(tc.vendor)
			if p == nil || accountVendor(p.preset) != tc.vendor || accountPathLabel(tc.vendor) == "" {
				t.Fatal("missing account plugin")
			}
			caps := accountCapabilities(tc.vendor)
			if caps.Vendor != tc.vendor || !caps.CanPush || !caps.CanInspect || caps.CanPull || caps.CanInspectQuota != tc.quota || caps.Strategy != tc.strategy || !slices.Equal(caps.PushModes, tc.modes) {
				t.Fatalf("wrong capabilities: %+v", caps)
			}
			caps.PushModes[0] = "changed"
			if !slices.Equal(accountCapabilities(tc.vendor).PushModes, tc.modes) {
				t.Fatal("returned capabilities can change plugin defaults")
			}
		})
	}
	if caps := accountCapabilities(""); caps.CanPush || caps.CanPull || caps.CanInspect || caps.PushBlockedReason == "" {
		t.Fatalf("unknown plugin advertised account support: %+v", caps)
	}
}

func TestAccountProbeRejectsForeignCredentialsAndConfig(t *testing.T) {
	p := AccountPayloadEnvelope{Version: 1, Vendor: "pi", AuthKind: "provider_bundle", Format: "pi_auth_providers_v1", Providers: map[string]json.RawMessage{"sample": json.RawMessage(`{"key":"synthetic"}`)}, ConfigFields: map[string]string{"defaultProvider": "sample"}}
	if err := validateAccountPayload(p, "pi"); err != nil {
		t.Fatal(err)
	}
	p.Vendor = "opencode"
	if err := validateAccountPayload(p, "opencode"); err == nil {
		t.Fatal("accepted foreign credential format")
	}
	p.Format = "opencode_auth_providers_v1"
	if err := validateAccountPayload(p, "opencode"); err == nil {
		t.Fatal("accepted Pi-only configuration in OpenCode")
	}
	p.ConfigFields = nil
	if err := validateAccountPayload(p, "opencode"); err != nil {
		t.Fatal(err)
	}
	p.AuthKind = "oauth_session"
	if err := validateAccountPayload(p, "opencode"); err == nil {
		t.Fatal("accepted wrong authentication kind")
	}
	p = AccountPayloadEnvelope{Version: 1, Vendor: "claude", AuthKind: "api_key", Format: "claude_api_key_v1", Token: "bad\nkey"}
	if err := validateAccountPayload(p, "claude"); err == nil {
		t.Fatal("accepted multiline key")
	}
}
