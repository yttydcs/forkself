package platform

import (
	"strings"
	"testing"
)

func TestHarnessProtocolConstructsAndBindsNativeAdapters(t *testing.T) {
	r := &Runtime{client: NewClient("https://controller.invalid", nil)}
	s := &ownedSession{}
	emit := func(string, string, map[string]any) error { return nil }
	for _, tc := range []struct {
		protocol string
		vendor   string
		caps     Capabilities
	}{
		{"acp", "", Capabilities{Prompt: true, Interrupt: true, Permissions: true, Inspect: true}},
		{"codex-app-server", "codex", Capabilities{Prompt: true, Interrupt: true, Permissions: true, Resume: true, Inspect: true}},
		{"pi-rpc", "pi", Capabilities{Prompt: true, Interrupt: true, Resume: true, Inspect: true}},
	} {
		t.Run(tc.protocol, func(t *testing.T) {
			profile := HarnessConfig{ID: "custom", Protocol: tc.protocol}
			p, ok := lookupHarnessProtocol(profile.Protocol)
			if !ok || p.vendor != tc.vendor || p.defaultCapabilities != tc.caps || p.inspect == nil {
				t.Fatalf("incomplete protocol: %+v", p)
			}
			if _, err := p.newAdapter(r, "session", s, profile, "", nil); err == nil {
				t.Fatal("missing event sink accepted")
			}
			adapter, err := p.newAdapter(r, "session", s, profile, "", emit)
			if err != nil {
				t.Fatal(err)
			}
			switch tc.protocol {
			case "acp":
				acp, ok := adapter.(*ACP)
				if !ok || acp.onCatalogUpdate == nil {
					t.Fatalf("missing ACP catalog binding on %T", adapter)
				}
				acp.onCatalogUpdate() // No observation before the session is ready.
			case "codex-app-server":
				codex, ok := adapter.(*Codex)
				if !ok || codex.nativeQuestions == nil || codex.nativeQuestions != r.client.nativeQuestions || p.inspectAccount == nil {
					t.Fatalf("missing Codex question or account binding on %T", adapter)
				}
			case "pi-rpc":
				if _, ok := adapter.(*Pi); !ok {
					t.Fatalf("expected Pi, got %T", adapter)
				}
			}
			if tc.protocol != "codex-app-server" {
				result, err := inspectNative(t.Context(), profile, "", InspectionRequest{Kind: "account"})
				if err != nil || len(result.Warnings) != 1 {
					t.Fatalf("unsupported account inspection: %+v %v", result, err)
				}
			}
		})
	}
}

func TestHarnessProtocolResumePreservesNativeOwnership(t *testing.T) {
	cwd, err := canonicalDirectory(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	store := batchStore(t, "https://controller.invalid")
	r := Runtime{ctx: nativeContext(t), store: store, cfg: Config{Roots: []string{cwd}}}
	for _, protocol := range []string{"acp", "codex-app-server", "pi-rpc"} {
		profile := v2Profile(t, protocol, "v2-peer-acp")
		hash := profileFingerprint(profile)
		if err := store.SaveNativeBinding(hash, "bound", cwd, "project"); err != nil {
			t.Fatal(err)
		}
		if err := r.verifyResume(profile, hash, cwd, "project", "bound"); err != nil {
			t.Fatalf("%s rejected owned native session: %v", protocol, err)
		}
		if err := r.verifyResume(profile, hash, cwd, "other", "bound"); err == nil || !strings.Contains(err.Error(), "another project") {
			t.Fatalf("%s did not check project binding: %v", protocol, err)
		}
		if err := r.verifyResume(profile, hash, t.TempDir(), "project", "bound"); err == nil {
			t.Fatalf("%s accepted another working directory", protocol)
		}
	}
	pi := HarnessConfig{Protocol: "pi-rpc"}
	if err := r.verifyResume(pi, profileFingerprint(pi), cwd, "", "unbound"); err == nil {
		t.Fatal("Pi allowed a native session without a local binding")
	}
	acp := v2Profile(t, "acp", "v2-peer-acp")
	if err := r.verifyResume(acp, profileFingerprint(acp), cwd, "project", "acp-native"); err != nil {
		t.Fatalf("ACP rejected verified native history: %v", err)
	}
	if err := r.verifyResume(acp, profileFingerprint(acp), cwd, "project", "foreign"); err == nil {
		t.Fatal("ACP allowed an out-of-scope native session")
	}
}

func TestHarnessProtocolPiPreviewRequiresLocalBinding(t *testing.T) {
	cwd, err := canonicalDirectory(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	pi := v2Profile(t, "pi-rpc", "v2-peer-pi")
	store := batchStore(t, "https://controller.invalid")
	r := Runtime{ctx: nativeContext(t), store: store, cfg: Config{Roots: []string{cwd}, Harnesses: []HarnessConfig{pi}}}
	c := Command{ID: "inspect", Payload: map[string]any{"kind": "native_session", "harnessId": pi.ID, "cwd": cwd, "nativeSessionId": "native-pi"}}
	if _, err := r.inspection(c); err == nil || !strings.Contains(err.Error(), "only sessions previously owned") {
		t.Fatalf("Pi preview must reject an unbound native ID: %v", err)
	}
	if err := store.SaveNativeBinding(profileFingerprint(pi), "native-pi", t.TempDir(), ""); err != nil {
		t.Fatal(err)
	}
	if _, err := r.inspection(c); err == nil || !strings.Contains(err.Error(), "outside this project scope") {
		t.Fatalf("Pi preview must reject a foreign native directory: %v", err)
	}
}

func TestHarnessProtocolRejectsUnknownProtocol(t *testing.T) {
	profile := HarnessConfig{Protocol: "unknown"}
	if _, ok := lookupHarnessProtocol(profile.Protocol); ok {
		t.Fatal("unexpected protocol accepted")
	}
	if _, err := inspectNative(t.Context(), profile, "", InspectionRequest{Kind: "native_sessions"}); err == nil {
		t.Fatal("unknown protocol accepted for inspection")
	}
}
