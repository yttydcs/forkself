package platform

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestAccountPluginLocalApprovalAndFreshCommands(t *testing.T) {
	root := t.TempDir()
	t.Setenv("HOME", root)
	t.Setenv("USERPROFILE", root)
	cfg := Config{Name: "test", ControllerURL: "https://controller.invalid", Roots: []string{root}, Capacity: 2, DisableAutoDiscovery: true}
	conf, state, manifest := filepath.Join(root, "cfg.json"), filepath.Join(t.TempDir(), "node.json"), filepath.Join(root, "manifest.json")
	writeHarnessFile(t, conf, cfg)
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	m := harnessManifest{ID: "example", Name: "Codex", SchemaVersion: 1, Protocol: "acp", Command: exe, Version: "1", Account: &externalAccountSpec{Mode: "json", File: "~/.example/auth.json"}}
	writeHarnessFile(t, manifest, m)
	var out bytes.Buffer
	if err := RunHarnessPlugin([]string{"check", manifest}, conf, state, &out); err != nil || !strings.Contains(out.String(), "approved=false") || !strings.Contains(out.String(), m.Account.File) {
		t.Fatalf("check: %v %s", err, out.String())
	}
	install := func(approved bool) error {
		args := []string{"install", manifest}
		if approved {
			args = append(args, "--allow-account")
		}
		return RunHarnessPlugin(args, conf, state, io.Discard)
	}
	if err := install(false); err == nil || !strings.Contains(err.Error(), "--allow-account") {
		t.Fatalf("installed without approval: %v", err)
	}
	if err := install(true); err != nil {
		t.Fatal(err)
	}
	r, err := NewRuntime(cfg, state)
	if err != nil {
		t.Fatal(err)
	}
	defer r.store.Close()
	r.ctx = context.Background()
	r.client.harnessPlugins.Store(true)
	report := func() Harness {
		hs := r.machinePayload()["harnesses"].([]Harness)
		if len(hs) != 1 {
			t.Fatalf("plugin missing from report: %+v", hs)
		}
		return hs[0]
	}
	if report().AccountProvider != "" {
		t.Fatal("legacy controller received plugin account fields")
	}
	r.client.pluginAccounts.Store(true)
	vendor := report().AccountProvider
	if !externalAccountVendor.MatchString(vendor) {
		t.Fatalf("invalid provider %q", vendor)
	}
	cmd := Command{Payload: map[string]any{"action": "inspect", "operationId": "inspect1", "harnessId": m.ID}}
	for _, other := range []string{"", "codex", vendor + "0"} {
		cmd.Payload["accountProvider"] = other
		if _, err := r.accountSync(cmd); err == nil {
			t.Fatalf("accepted provider %q", other)
		}
	}
	cmd.Payload["accountProvider"] = vendor
	if result, err := r.accountSync(cmd); err != nil || result.State == nil || result.State.Status != "signed_out" || result.State.Capabilities.CanPull || !result.State.Capabilities.CanPush {
		t.Fatalf("signed out: %v %+v", err, result.State)
	}
	t.Run("transfer over Node payload API", func(t *testing.T) { checkPluginAccountTransfer(t, r, root, vendor) })
	m.Version = "2"
	m.Args = []string{"acp"}
	writeHarnessFile(t, manifest, m)
	if err = install(true); err != nil {
		t.Fatal(err)
	}
	if _, err := r.accountSync(cmd); err == nil {
		t.Fatal("accepted a stale command between install and next refresh")
	}
	if err := r.reloadHarnessPlugins(false); err != nil {
		t.Fatal(err)
	}
	if report().AccountProvider == vendor {
		t.Fatal("changed launch contract retained the same account provider")
	}
	if _, err := r.accountSync(cmd); err == nil {
		t.Fatal("new plugin accepted old operation")
	}
	if err := RunHarnessPlugin([]string{"rollback", m.ID}, conf, state, io.Discard); err == nil {
		t.Fatal("rolled back without confirming access")
	}
	if err := RunHarnessPlugin([]string{"rollback", m.ID, "--allow-account"}, conf, state, io.Discard); err != nil {
		t.Fatal(err)
	}
	if err := r.reloadHarnessPlugins(false); err != nil || report().AccountProvider != vendor {
		t.Fatalf("rollback: %v", err)
	}
}

func TestAccountPluginJSONRoundTrip(t *testing.T) {
	ctx := context.Background()
	m := harnessManifest{ID: "example", Name: "Example", SchemaVersion: 1, Protocol: "acp", Command: "example-acp", Version: "1", Account: &externalAccountSpec{Mode: "json", File: "~/.config/example/credentials.json"}}
	makeProfile := func() HarnessConfig {
		p, err := (installedHarness{Manifest: m, AccountApproved: true}).profile(t.TempDir())
		if err != nil {
			t.Fatal(err)
		}
		return p
	}
	device := func() (*AccountSync, string) {
		dir := t.TempDir()
		t.Setenv("HOME", dir)
		t.Setenv("USERPROFILE", dir)
		s, err := NewAccountSync(filepath.Join(dir, "state"))
		if err != nil {
			t.Fatal(err)
		}
		path := filepath.Join(dir, ".config", "example", "credentials.json")
		if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
			t.Fatal(err)
		}
		return s, path
	}
	first := makeProfile()
	origin, path := device()
	for _, bad := range []string{`{}`, `[1]`, `{"key":1,"key":2}`, `{"key":"sensitive"`, `{"x":1}{}`} {
		if err := os.WriteFile(path, []byte(bad), 0600); err != nil {
			t.Fatal(err)
		}
		if _, err := origin.Capture(ctx, first, nil); err == nil || strings.Contains(err.Error(), "sensitive") {
			t.Fatal("invalid local data accepted or leaked")
		}
	}
	writeHarnessFile(t, path, map[string]string{"key": "fixture-only"})
	p, err := origin.Capture(ctx, first, nil)
	if err != nil {
		t.Fatal(err)
	}
	m.Version = "2"
	second := makeProfile()
	target, newPath := device()
	writeHarnessFile(t, newPath, map[string]string{"key": "previous"})
	if _, err := target.Apply(ctx, second, p, []string{"x"}, ""); err == nil {
		t.Fatal("unexpected selected provider accepted")
	}
	for _, mutate := range []func(*AccountPayloadEnvelope){
		func(p *AccountPayloadEnvelope) { p.Vendor = "codex" },
		func(p *AccountPayloadEnvelope) { p.Format = "codex_auth_json_v1" },
		func(p *AccountPayloadEnvelope) { p.Token = "extra" },
		func(p *AccountPayloadEnvelope) { p.RawJSON = json.RawMessage(`{"a":1,"a":2}`) },
		func(p *AccountPayloadEnvelope) { p.ConfigFields = map[string]string{"path": "elsewhere"} },
	} {
		bad := p
		mutate(&bad)
		if _, err := target.Apply(ctx, second, bad, nil, ""); err == nil {
			t.Fatal("foreign or malformed payload accepted")
		}
	}
	result, err := target.Apply(ctx, second, p, nil, "")
	if err != nil || result.State == nil || result.State.StorageMode != "file" || result.State.AuthKind != "service_credentials" || !result.State.Capabilities.CanPull || result.PushMode != "native_file" {
		t.Fatalf("apply: %v %+v", err, result.State)
	}
	if raw, err := json.Marshal(result); err != nil || bytes.Contains(raw, []byte("fixture-only")) {
		t.Fatal("credential exposed in metadata")
	}
	if got, err := target.Capture(ctx, second, nil); err != nil || !bytes.Equal(got.RawJSON, p.RawJSON) {
		t.Fatalf("capture: %v", err)
	}
	cleared, err := target.Clear(ctx, second, nil, "")
	if err != nil || !cleared.Cleared || cleared.State.Status != "signed_out" {
		t.Fatalf("clear: %v", err)
	}
	if _, err := os.Stat(newPath); !os.IsNotExist(err) {
		t.Fatal("credential file not cleared")
	}
	m.Command = "new-example"
	if _, err := target.Rollback(ctx, makeProfile(), cleared.BackupID, ""); err == nil {
		t.Fatal("new plugin restored old plugin account")
	}
	if _, err := target.Rollback(ctx, second, result.BackupID, ""); err != nil {
		t.Fatal(err)
	}
	if raw, err := os.ReadFile(newPath); err != nil || !bytes.Contains(raw, []byte("previous")) {
		t.Fatal("rollback did not restore old native credentials")
	}
}

func TestAccountPluginRejectsUnsafeManifest(t *testing.T) {
	for _, tc := range [][3]string{
		{"example", "adapter", "~/.example/auth.json"},
		{"example", "json", "~/.codex/auth.json"},
		{"example", "json", "~/.example/../.codex/auth.json"},
		{"example", "json", "~/.example/config.json"},
		{"example", "shell", "~/.example/auth.json"},
		{"agents", "json", "~/.agents/auth.json"},
		{"aws", "json", "~/.aws/credentials.json"},
		{"codex", "json", "~/.codex/auth.json"},
	} {
		m := harnessManifest{ID: tc[0], Name: "Example", SchemaVersion: 1, Protocol: "acp", Command: "example-acp", Version: "1", Account: &externalAccountSpec{Mode: tc[1], File: tc[2]}}
		if m.validate() == nil {
			t.Errorf("accepted %q", tc)
		}
	}
}

func checkPluginAccountTransfer(t *testing.T, r *Runtime, root, vendor string) {
	t.Helper()
	const fixture = `{"key":"fixture-plugin-secret"}`
	payload := AccountPayloadEnvelope{Version: 1, Vendor: vendor, Format: "plugin_account_json_v1", AuthKind: "service_credentials", RawJSON: json.RawMessage(fixture)}
	expected, err := payload.PayloadHash()
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if req.Header.Get("Authorization") != "Bearer node-fixture" {
			t.Error("missing Node authorization")
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		switch req.Method + " " + req.URL.Path {
		case "POST /api/v1/machines/example-machine/account-sync/pull/payload":
			var body struct {
				Payload AccountPayloadEnvelope
				State   MachineAccountState
			}
			if err := json.NewDecoder(req.Body).Decode(&body); err != nil || body.State.LocalPayloadHash != expected || body.State.Vendor != vendor || body.Payload.Vendor != vendor || string(body.Payload.RawJSON) != fixture {
				t.Error("unexpected account upload")
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "payloadHash": expected, "accountId": "example-account", "accountVersion": 1})
		case "GET /api/v1/machines/example-machine/account-sync/push/payload":
			_ = json.NewEncoder(w).Encode(map[string]any{"payload": payload, "accountId": "example-account", "accountVersion": 1})
		default:
			t.Error("unexpected payload request")
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer server.Close()
	if err := r.store.Enroll("example-machine", "node-fixture"); err != nil {
		t.Fatal(err)
	}
	client := r.client
	r.client = NewClient(server.URL, r.store)
	defer func() { r.client = client }()
	r.client.harnessPlugins.Store(true)
	r.client.pluginAccounts.Store(true)
	path := filepath.Join(root, ".example", "auth.json")
	writeAccountFixture(t, path, fixture)
	for _, action := range []string{"pull", "clear", "push"} {
		result, err := r.accountSync(Command{Payload: map[string]any{"operationId": action, "harnessId": "example", "accountProvider": vendor, "action": action}})
		if err != nil || result.State == nil || !result.Supported || result.State.Capabilities.Vendor != vendor {
			t.Fatalf("%s: %v", action, err)
		}
		if raw, err := json.Marshal(result); err != nil || bytes.Contains(raw, []byte("fixture-plugin-secret")) {
			t.Fatal("failed to protect credential during sync")
		}
		if action == "clear" {
			if !result.Cleared || result.State.Status != "signed_out" {
				t.Fatal("credential not cleared")
			}
		} else if result.AccountID != "example-account" || result.AccountVersion != 1 || result.State.LocalPayloadHash != expected {
			t.Fatalf("wrong binding after %s", action)
		}
	}
	if string(readAccountFixture(t, path)) != fixture {
		t.Fatal("restored data differs from upload")
	}
}
