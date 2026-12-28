package platform

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

// Each plugin declares its portable formats independently of how credentials
// are installed. A payload from the vault is validated before plugin dispatch.
type accountCredentialFormat struct {
	kinds      []string
	shape      string
	validToken func(string) bool
}

type accountProbe struct {
	pathLabel       string
	strategy        string
	pushModes       []string
	canInspectQuota bool
	paths           func(*AccountSync, string) (accountSyncPaths, error)
	inspect         func(accountProbeRequest, *MachineAccountState) error
	formats         map[string]accountCredentialFormat
	validConfig     func(name, value string) bool
}

type accountProbeRequest struct {
	ctx               context.Context
	sync              *AccountSync
	profile           HarnessConfig
	cwd               string
	remoteQuota       bool
	paths             accountSyncPaths
	env               map[string]string
	payload           AccountPayloadEnvelope
	mode              string
	resolveExecutable func(HarnessConfig, bool) (string, error)
}

func (s *AccountSync) accountDir(home, key string, defaults ...string) string {
	if value := s.getenv(key); value != "" {
		return syncExpandHome(value, home)
	}
	return filepath.Join(append([]string{home}, defaults...)...)
}

func (s *AccountSync) nativePaths(profile HarnessConfig) (accountSyncPaths, error) {
	plugin := accountPluginFor(profile)
	if plugin == nil || plugin.probe.paths == nil {
		return accountSyncPaths{}, errors.New("this Harness has no native account paths")
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return accountSyncPaths{}, errors.New("cannot resolve native account home")
	}
	return plugin.probe.paths(s, home)
}

func accountPathLabel(vendor string) string {
	if probe := lookupAccountProbe(vendor); probe != nil {
		return probe.pathLabel
	}
	return ""
}

func accountCapabilities(vendor string) AccountSyncCapabilities {
	return lookupAccountProbe(vendor).capabilities(vendor)
}

func (p *accountProbe) capabilities(vendor string) AccountSyncCapabilities {
	if p == nil {
		return AccountSyncCapabilities{Vendor: vendor, Strategy: "none", PushModes: []string{}, PushBlockedReason: "This custom Harness has no account sync driver."}
	}
	caps := AccountSyncCapabilities{Vendor: vendor, CanInspect: true, CanPush: len(p.pushModes) > 0,
		Strategy: p.strategy, PushModes: slices.Clone(p.pushModes), CanInspectQuota: p.canInspectQuota}
	return caps
}

func (s *AccountSync) inspectAccount(ctx context.Context, profile HarnessConfig, cwd string, remoteQuota bool) (MachineAccountState, error) {
	state := MachineAccountState{Status: "signed_out", AuthKind: "metadata_only", StorageMode: "none", QuotaStatus: "not_applicable", Quotas: []NativeAccountQuota{}, CheckedAt: s.now().UTC().Format(time.RFC3339Nano)}
	plugin := accountPluginFor(profile)
	if plugin == nil {
		state.Status = "unavailable"
		state.Capabilities = accountCapabilities("")
		return state, nil
	}
	state.Vendor = plugin.vendor
	state.Capabilities = plugin.probe.capabilities(plugin.vendor)
	state.PathLabel = plugin.probe.pathLabel
	if state.PathLabel == "" {
		state.PathLabel = accountPathLabel(plugin.vendor)
	}
	paths, err := s.resolve(profile)
	if err != nil {
		return state, err
	}
	env, err := s.transferEnv(profile)
	if err != nil {
		return state, err
	}
	payload, mode, err := s.capture(ctx, profile, paths, env, nil)
	if err != nil && !errors.Is(err, errAccountNotPortable) {
		return state, err
	}
	if err == nil {
		state.LocalPayloadHash, err = s.observedPayloadHash(profile, payload)
		if err != nil {
			return state, err
		}
		state.Status, state.AuthKind, state.StorageMode, state.Capabilities.CanPull = "authenticated", payload.AuthKind, mode, true
	}
	if plugin.probe.inspect != nil {
		req := accountProbeRequest{ctx: ctx, sync: s, profile: profile, cwd: cwd, remoteQuota: remoteQuota, paths: paths, env: env, payload: payload, mode: mode, resolveExecutable: resolveHarnessExecutable}
		if err = plugin.probe.inspect(req, &state); err != nil {
			return state, err
		}
	}
	if !state.Capabilities.CanPull && state.Capabilities.PullBlockedReason == "" {
		state.Capabilities.PullBlockedReason = "No portable local credentials are available."
	}
	return state, nil
}

func validateAccountPayload(p AccountPayloadEnvelope, vendor string) error {
	if p.Version != 1 || vendor == "" || p.Vendor != vendor {
		return errors.New("account payload version or vendor does not match this Harness")
	}
	if _, err := canonicalAccountPayload(p); err != nil {
		return err
	}
	probe := lookupAccountProbe(vendor)
	if probe == nil {
		return errors.New("unsupported account payload format or authentication kind")
	}
	format, ok := probe.formats[p.Format]
	if !ok || !slices.Contains(format.kinds, p.AuthKind) {
		return errors.New("unsupported account payload format or authentication kind")
	}
	switch format.shape {
	case "token":
		valid := !strings.ContainsAny(p.Token, "\r\n")
		if format.validToken != nil {
			valid = format.validToken(p.Token)
		}
		if strings.TrimSpace(p.Token) == "" || strings.ContainsRune(p.Token, 0) || !valid || len(p.RawJSON) != 0 || len(p.Providers) != 0 {
			return errors.New("account token must be a nonempty single-line value without extra credential fields")
		}
	case "providers":
		if len(p.Providers) == 0 || len(p.RawJSON) != 0 || p.Token != "" {
			return errors.New("provider bundle must contain provider entries only")
		}
		for id, raw := range p.Providers {
			if !validConfigIdentity(id) || len(id) > 128 {
				return errors.New("invalid account provider identity")
			}
			command, _ := accountReferences(raw)
			if command {
				return errors.New("executable !command account credentials cannot be synchronized")
			}
		}
	case "json":
		if obj, err := accountJSONObject(p.RawJSON); err != nil || len(obj) == 0 || p.Token != "" || len(p.Providers) != 0 {
			return errors.New("account payload must contain a nonempty credential JSON object only")
		}
	default:
		return errors.New("unsupported account credential shape")
	}
	for name, value := range p.ConfigFields {
		if probe.validConfig == nil || !probe.validConfig(name, value) {
			return errors.New("unsupported account configuration field")
		}
	}
	return nil
}
