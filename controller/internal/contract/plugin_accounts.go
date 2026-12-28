package contract

import "regexp"

var pluginAccountProvider = regexp.MustCompile(`^plugin-([a-z][a-z0-9_-]{0,47})-[0-9a-f]{32}$`)

// PluginAccountHarness identifies the adapter namespace. Trust still requires
// an exact match with the provider reported by the target machine.
func PluginAccountHarness(provider string) string {
	if parts := pluginAccountProvider.FindStringSubmatch(provider); parts != nil {
		return parts[1]
	}
	return ""
}
