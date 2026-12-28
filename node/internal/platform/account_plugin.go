package platform

import (
	"context"
	"slices"
	"strings"
)

// Plugins describe the native credential store. Only AccountSync writes the
// prepared changes, verifies the read-back and owns backup and rollback.
type accountPlugin struct {
	vendor           string
	probe            accountProbe
	exportAccount    func(accountTransfer) (AccountPayloadEnvelope, string, error)
	importAccount    func(accountTransfer, AccountPayloadEnvelope, *accountWritePlan) error
	clear            func(accountTransfer, *accountWritePlan) error
	nativeIdentity   func(*AccountPayloadEnvelope, []byte) error
	observedIdentity func(*AccountPayloadEnvelope)
	writesConfig     bool
	keyring          *accountKeyringTarget
	quota            func(*AccountSync, context.Context, HarnessConfig, []string, string) (antigravityQuotaResult, error)
}

func lookupAccountProbe(vendor string) *accountProbe {
	if p := pluginByID(vendor); p != nil && p.account != nil {
		return &p.account.probe
	}
	if externalAccountVendor.MatchString(vendor) {
		return &externalAccountProbe
	}
	return nil
}

func accountVendor(profile HarnessConfig) string {
	if plugin := accountPluginFor(profile); plugin != nil {
		return plugin.vendor
	}
	return ""
}

// Existing custom profiles can use a wrapper or display name as an account
// hint. This is deliberately separate from matching a resource writer.
func accountPluginFor(profile HarnessConfig) *accountPlugin {
	if profile.external != nil {
		return profile.external.account
	}
	if protocol, ok := lookupHarnessProtocol(profile.Protocol); ok && protocol.vendor != "" {
		if p := pluginByID(protocol.vendor); p != nil {
			return p.account
		}
	}
	command := commandName(profile.Command)
	for _, plugin := range builtinHarnessPlugins {
		if plugin.preset.Command == command || slices.Contains(plugin.accountAliases, command) {
			return plugin.account
		}
	}
	if plugin := pluginByID(strings.ToLower(profile.ID)); plugin != nil {
		return plugin.account
	}
	name := strings.ToLower(strings.TrimSpace(profile.Name))
	for _, plugin := range builtinHarnessPlugins {
		if plugin.account == nil {
			continue
		}
		vendor := plugin.account.vendor
		if vendor == "pi" {
			if name == "pi" || strings.HasPrefix(name, "pi ") {
				return plugin.account
			}
			continue
		}
		if strings.Contains(name, vendor) {
			return plugin.account
		}
	}
	return nil
}

// A local plugin may reuse the ID of a removed custom profile. Never hand
// that profile's managed environment to the replacement.
func (s *AccountSync) transferEnv(profile HarnessConfig) (map[string]string, error) {
	if profile.external != nil {
		return nil, nil
	}
	return s.managedEnv(profile.ID)
}
