package platform

import (
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
)

// Plugins are trusted, compiled-in tool definitions. HarnessConfig remains
// the owner's launch contract (including its existing session fingerprint).
// Protocols can be shared. Native account and resource integrations are opt-in.
type harnessPlugin struct {
	preset         HarnessConfig
	discovery      harnessDiscovery
	acpNames       []string
	account        *accountPlugin
	accountAliases []string
	resources      *harnessResources
	archive        *nativeArchiveLayout
}

// Order also determines automatic discovery precedence after explicit profiles.
var builtinHarnessPlugins []harnessPlugin

// Account callbacks can look up the registry during verification. Register
// them after package variables have been initialized.
func init() {
	builtinHarnessPlugins = []harnessPlugin{
		{
			preset:    HarnessConfig{ID: "codex", Name: "Codex", Protocol: "codex-app-server", Command: "codex", Args: []string{"app-server", "--listen", "stdio://"}},
			discovery: harnessDiscovery{fallback: discoverPackagedCodex},
			account: &accountPlugin{
				vendor: "codex", probe: codexAccountProbe,
				exportAccount: exportCodexAccount, importAccount: importCodexAccount,
				clear: clearFileAccount, nativeIdentity: codexNativeIdentity,
				quota: (*AccountSync).codexQuotaForPush,
			},
			resources: &codexResources,
			archive:   &nativeArchiveLayout{"CODEX_HOME", ".codex", "sessions"},
		},
		{
			preset:    HarnessConfig{ID: "antigravity", Name: "Antigravity CLI", Protocol: "acp", Command: "agy", Args: []string{"acp"}, StartupTimeoutSeconds: 90},
			discovery: harnessDiscovery{windowsLocalBin: "agy/bin"},
			acpNames:  []string{"antigravity acp server"},
			account: &accountPlugin{
				vendor: "antigravity", probe: antigravityAccountProbe,
				exportAccount: exportAntigravityAccount, importAccount: importAntigravityAccount,
				clear: clearAntigravityAccount, nativeIdentity: antigravityNativeIdentity, observedIdentity: antigravityObservedIdentity,
				quota:   (*AccountSync).antigravityQuotaForPush,
				keyring: &accountKeyringTarget{Service: antigravityKeyringService, User: antigravityKeyringUser},
			},
			resources: &antigravityResources,
		},
		{
			preset:    HarnessConfig{ID: "claude", Name: "Claude ACP", Protocol: "acp", Command: "claude-agent-acp", Args: []string{}},
			discovery: harnessDiscovery{diagnoseMissing: diagnoseMissingClaudeACP},
			acpNames:  []string{"claude agent acp", "claude-agent-acp"},
			account: &accountPlugin{
				vendor: "claude", probe: claudeAccountProbe,
				exportAccount: exportClaudeAccount, importAccount: importClaudeAccount,
				clear: clearFileAccount,
			},
			accountAliases: []string{"claude"},
			resources:      &claudeResources,
			archive:        &nativeArchiveLayout{"CLAUDE_CONFIG_DIR", ".claude", "projects"},
		},
		{
			preset:   HarnessConfig{ID: "opencode", Name: "OpenCode", Protocol: "acp", Command: "opencode", Args: []string{"acp"}},
			acpNames: []string{"opencode"},
			account: &accountPlugin{
				vendor: "opencode", probe: openCodeAccountProbe,
				exportAccount: exportOpenCodeAccount, importAccount: importOpenCodeAccount,
				clear: clearProviderAccount,
			},
			resources: &openCodeResources,
		},
		{
			preset: HarnessConfig{ID: "copilot", Name: "Copilot CLI", Protocol: "acp", Command: "copilot", Args: []string{"--acp", "--stdio"}},
			account: &accountPlugin{
				vendor: "copilot", probe: copilotAccountProbe,
				exportAccount: exportCopilotAccount, importAccount: importCopilotAccount,
				clear: clearCopilotAccount,
			},
			resources: &copilotResources,
		},
		{
			preset:   HarnessConfig{ID: "qwen", Name: "Qwen Code", Protocol: "acp", Command: "qwen", Args: []string{"--acp"}},
			acpNames: []string{"qwen-code"},
			account: &accountPlugin{
				vendor: "qwen", probe: qwenAccountProbe,
				exportAccount: exportQwenAccount, importAccount: importQwenAccount,
				clear: clearFileAccount, nativeIdentity: qwenNativeIdentity,
			},
			resources: &qwenResources,
		},
		{
			preset: HarnessConfig{ID: "pi", Name: "Pi", Protocol: "pi-rpc", Command: "pi", Args: []string{"--mode", "rpc"}, StartupTimeoutSeconds: 120},
			account: &accountPlugin{
				vendor: "pi", probe: piAccountProbe,
				exportAccount: exportPiAccount, importAccount: importPiAccount,
				clear: clearProviderAccount, nativeIdentity: piNativeIdentity, writesConfig: true,
			},
			resources: &piResources,
			archive:   &nativeArchiveLayout{"PI_CODING_AGENT_DIR", ".pi/agent", "sessions"},
		},
	}
}

func discoverPackagedCodex(command string) (string, error) {
	if strings.EqualFold(command, "codex") || strings.EqualFold(command, "codex.exe") {
		return packagedCodex()
	}
	return "", exec.ErrNotFound
}

func diagnoseMissingClaudeACP(automatic bool) string {
	if _, err := resolveExecutable("claude", automatic); err == nil {
		return "Claude CLI was found, but its public ACP adapter is missing; install/configure claude-agent-acp locally."
	}
	return ""
}

func Presets() []HarnessConfig {
	result := make([]HarnessConfig, len(builtinHarnessPlugins))
	for i, plugin := range builtinHarnessPlugins {
		result[i] = plugin.preset
		result[i].Args = slices.Clone(plugin.preset.Args)
	}
	return result
}

func pluginByID(id string) *harnessPlugin {
	for i := range builtinHarnessPlugins {
		if builtinHarnessPlugins[i].preset.ID == id {
			return &builtinHarnessPlugins[i]
		}
	}
	return nil
}

func commandName(command string) string {
	base := strings.ToLower(filepath.Base(strings.ReplaceAll(command, "\\", "/")))
	for _, ext := range []string{".exe", ".cmd", ".bat"} {
		if strings.HasSuffix(base, ext) {
			return strings.TrimSuffix(base, ext)
		}
	}
	return base
}

// A friendly name or configured ID alone must not enable native file writes.
func pluginForCommand(profile HarnessConfig) *harnessPlugin {
	if profile.external != nil {
		return nil
	}
	command := commandName(profile.Command)
	for i := range builtinHarnessPlugins {
		plugin := &builtinHarnessPlugins[i]
		if profile.Protocol == plugin.preset.Protocol && command == plugin.preset.Command {
			return plugin
		}
	}
	return nil
}
