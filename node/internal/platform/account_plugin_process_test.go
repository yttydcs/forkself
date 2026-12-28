package platform

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// Use a standalone binary so the test exercises the real fixed argument list,
// private installation and process ownership on both Unix and Windows.
func testAccountAdapterProfile(t *testing.T) HarnessConfig {
	t.Helper()
	dir := t.TempDir()
	source := filepath.Join(dir, "main.go")
	const body = `package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"time"
)

func main() {
	if len(os.Args) != 2 || os.Args[1] != "--forkself-account-v1" {
		os.Exit(2)
	}
	for _, key := range []string{"PATH", "FORKSELF_SESSION_TOKEN", "ACCOUNT_FIXTURE_KEY", "HOME", "USERPROFILE"} {
		if os.Getenv(key) != "" { os.Exit(3) }
	}
	installed, err := os.Stat(os.Args[0])
	local, localErr := os.Stat(filepath.Base(os.Args[0]))
	if err != nil || localErr != nil || !os.SameFile(installed, local) { os.Exit(4) }
	raw, err := io.ReadAll(os.Stdin)
	if err != nil { os.Exit(5) }
	fmt.Fprint(os.Stderr, "private-diagnostic")
	switch string(raw) {
	case "timeout":
		time.Sleep(30*time.Second)
	case "fail":
		fmt.Fprint(os.Stdout, "private-stdout")
		os.Exit(6)
	case "overflow":
		os.Stdout.Write(bytes.Repeat([]byte("x"), (128 << 10)+4097))
		time.Sleep(30*time.Second)
	default:
		var req struct {
			Version int
			Action string
			Account, Local map[string]string
		}
		if json.Unmarshal(raw, &req) == nil && req.Action != "" {
			if req.Version != 1 { os.Exit(7) }
			res := map[string]any{"version":1}
			switch req.Action {
			case "export":
				if req.Local["native"] == "" {
					res["absent"] = true
				} else {
					res["account"] = map[string]string{"portable":req.Local["native"]}
				}
			case "import":
				value := req.Account["portable"]
				switch value {
				case "private-invalid":
					res["private-unexpected-field"] = "private-secret"
				case "private-mismatch":
					value = "private-wrong"
				}
				res["local"] = map[string]string{"native":value, "theme":req.Local["theme"]}
			case "clear":
				res["remove"] = true
			default:
				os.Exit(8)
			}
			if err := json.NewEncoder(os.Stdout).Encode(res); err != nil { os.Exit(9) }
			return
		}
		os.Stdout.Write(raw)
	}
}`
	if err := os.WriteFile(source, []byte(body), 0600); err != nil {
		t.Fatal(err)
	}
	src := filepath.Join(dir, "fixture.exe")
	if output, err := exec.Command("go", "build", "-o", src, source).CombinedOutput(); err != nil {
		t.Fatalf("build account fixture: %v: %s", err, output)
	}
	digest, err := updateBinaryHash(src)
	if err != nil {
		t.Fatal(err)
	}
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	pkg := installedHarness{
		Manifest: harnessManifest{
			SchemaVersion: 1, ID: "example", Protocol: "acp", Name: "Example", Version: "1",
			Adapter: "fixture.exe", Args: []string{"--do-not-forward"},
			Account: &externalAccountSpec{Mode: "adapter", File: "~/.example/auth.json"},
		},
		AccountApproved: true, Digest: digest,
	}
	profile, err := pkg.profile(dir)
	if err != nil {
		t.Fatal(err)
	}
	profile.runtimeEnv = map[string]string{"FORKSELF_SESSION_TOKEN": "synthetic"}
	if err := installHarnessAdapter(src, profile); err != nil {
		t.Fatal(err)
	}
	return profile
}

func TestAccountAdapterRoundTripAndRollback(t *testing.T) {
	profile := testAccountAdapterProfile(t)
	syncer, err := NewAccountSync(filepath.Join(t.TempDir(), "state.json"))
	if err != nil {
		t.Fatal(err)
	}
	ctx := t.Context()
	path := filepath.Join(os.Getenv("HOME"), ".example", "auth.json")
	paths, err := syncer.resolve(profile)
	if err != nil || paths.Auth != path {
		t.Fatal("account adapter did not resolve the declared fixture path", err)
	}
	writeAccountFixture(t, path, `{"native":"private-original","theme":"dark"}`)
	payload, err := syncer.Capture(ctx, profile, nil)
	if err != nil {
		t.Fatal(err)
	}
	obj, err := accountJSONObject(payload.RawJSON)
	if err != nil || len(obj) != 1 || accountString(obj, "portable") != "private-original" {
		t.Fatal("export did not isolate the portable credentials")
	}
	payload.RawJSON = json.RawMessage(`{"portable":"private-changed"}`)
	result, err := syncer.Apply(ctx, profile, payload, nil, "")
	if err != nil || !result.Applied || result.State == nil || result.State.Status != "authenticated" {
		t.Fatal("import failed", err)
	}
	original := readAccountFixture(t, path)
	obj, err = accountJSONObject(original)
	if err != nil || accountString(obj, "native") != "private-changed" || accountString(obj, "theme") != "dark" || obj["portable"] != nil {
		t.Fatal("import failed to convert the credential or preserve the local preference")
	}
	statePath := syncer.payloadStatePath(profile.ID)
	state := readAccountFixture(t, statePath)
	for _, tc := range []struct {
		raw          string
		expectBackup bool
	}{
		{`{"portable":"private-invalid"}`, false},
		{`{"portable":"private-mismatch"}`, true},
	} {
		payload.RawJSON = json.RawMessage(tc.raw)
		result, err = syncer.Apply(ctx, profile, payload, nil, "")
		if err == nil || result.Applied || (result.BackupID != "") != tc.expectBackup {
			t.Fatal("invalid reply or read-back mismatch was not rejected at the expected stage")
		}
		if !bytes.Equal(original, readAccountFixture(t, path)) || !bytes.Equal(state, readAccountFixture(t, statePath)) {
			t.Fatal("failed import changed the native credentials or account state")
		}
		raw, marshalErr := json.Marshal(result)
		if marshalErr != nil || bytes.Contains(raw, []byte("private-")) || strings.Contains(err.Error(), "private-") {
			t.Fatal("failure disclosed adapter or credential data")
		}
	}
	result, err = syncer.Clear(ctx, profile, nil, "")
	if err != nil || !result.Cleared || result.State == nil || result.State.Status != "signed_out" {
		t.Fatal("clear did not verify the signed-out state", err)
	}
	assertAccountAbsent(t, path)
	assertAccountAbsent(t, statePath)
}

func TestRunAccountAdapter(t *testing.T) {
	profile := testAccountAdapterProfile(t)
	t.Setenv("ACCOUNT_FIXTURE_KEY", "synthetic")
	t.Setenv("PATH", "private-user-path")
	ctx := t.Context()
	request := []byte(`{"version":1,"fixture":true}`)
	got, err := runAccountAdapter(ctx, profile, request)
	if err != nil || !bytes.Equal(got, request) {
		t.Fatal("isolated adapter handshake failed", err)
	}
	boundary := bytes.Repeat([]byte("v"), accountAdapterResponseLimit)
	got, err = runAccountAdapter(ctx, profile, boundary)
	if err != nil || !bytes.Equal(got, boundary) {
		t.Fatal("valid response at the limit rejected", err)
	}

	for _, external := range []*externalHarness{nil, {}} {
		command := profile
		command.external = external
		if _, err := runAccountAdapter(ctx, command, request); err == nil {
			t.Fatal("accepted an unpinned executable")
		}
	}
	if _, err := runAccountAdapter(ctx, profile, make([]byte, accountAdapterRequestLimit+1)); err == nil || !strings.Contains(err.Error(), "request") {
		t.Fatal("request limit was not enforced before launch")
	}
	got, err = runAccountAdapter(ctx, profile, []byte("fail"))
	if len(got) != 0 || err == nil || strings.Contains(err.Error(), "private-") {
		t.Fatal("failed adapter leaked diagnostics or partial output")
	}
	got, err = runAccountAdapter(ctx, profile, []byte("overflow"))
	if len(got) != 0 || !errors.Is(err, errAccountAdapterOverflow) {
		t.Fatal("oversize response did not stop the adapter", err)
	}
	short, stop := context.WithTimeout(ctx, 250*time.Millisecond)
	defer stop()
	if _, err = runAccountAdapter(short, profile, []byte("timeout")); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatal("ignored caller deadline", err)
	}
	cancelled, cancel := context.WithCancel(ctx)
	cancel()
	if _, err = runAccountAdapter(cancelled, profile, request); !errors.Is(err, context.Canceled) {
		t.Fatal("ignored cancellation", err)
	}
	if err := os.WriteFile(profile.Command, []byte("tampered"), 0700); err != nil {
		t.Fatal(err)
	}
	if _, err := runAccountAdapter(ctx, profile, request); err == nil || !strings.Contains(err.Error(), "verification") {
		t.Fatal("adapter digest not checked before launch", err)
	}
}
