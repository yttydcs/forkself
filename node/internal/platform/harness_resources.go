package platform

import "path/filepath"

// These layouts are trusted plugin code, never paths supplied by a sync request.
// Built-in Skill provisioning, normal sync and crash recovery share the same resolver.
type harnessResources struct {
	configRoot    func(resourceSyncRoots) (string, string)
	skillRoot     func(resourceSyncRoots) (string, string)
	reservedSkill string
	settings      *nativeSettings
	mcpFile       string
}

// These adapters only expose personal skills. Their other configuration
// files have different formats and must not inherit a generic AGENTS.md.
var claudeResources = harnessResources{
	skillRoot: func(roots resourceSyncRoots) (string, string) {
		return roots.skillsUnder("CLAUDE_CONFIG_DIR", ".claude")
	},
	reservedSkill: "synced", // Claude manages this directory for cloud downloads.
}

var copilotResources = harnessResources{
	skillRoot: func(roots resourceSyncRoots) (string, string) {
		return roots.skillsUnder("COPILOT_HOME", ".copilot")
	},
}

var qwenResources = harnessResources{
	skillRoot: func(roots resourceSyncRoots) (string, string) {
		return roots.skillsUnder("QWEN_HOME", ".qwen")
	},
}

var openCodeResources = harnessResources{
	skillRoot: func(roots resourceSyncRoots) (string, string) {
		if roots.env("OPENCODE_CONFIG_DIR") == "" {
			if base := roots.env("XDG_CONFIG_HOME"); base != "" {
				return filepath.Join(base, "opencode", "skills"), "$XDG_CONFIG_HOME/opencode/skills"
			}
		}
		return roots.skillsUnder("OPENCODE_CONFIG_DIR", ".config/opencode")
	},
}

func (roots resourceSyncRoots) skillsUnder(key, fallback string) (string, string) {
	base, label := roots.env(key), "$"+key
	if base == "" {
		base, label = filepath.Join(roots.Home, fallback), "~/"+fallback
	} else if key == "QWEN_HOME" {
		base = syncExpandHome(base, roots.Home)
	}
	return filepath.Join(base, "skills"), label + "/skills"
}

type nativeSettings struct {
	id, label, kind, filename string
	validate                  func([]byte) error
	root                      func(resourceSyncRoots) (string, string)
}

var codexResources = harnessResources{
	configRoot: func(roots resourceSyncRoots) (string, string) {
		return roots.Codex, "$CODEX_HOME"
	},
	skillRoot: func(roots resourceSyncRoots) (string, string) {
		return filepath.Join(roots.Home, ".agents", "skills"), "~/.agents/skills"
	},
	settings: &nativeSettings{
		id: "codex-user-settings", label: "User preferences (config.toml)",
		kind: "text", filename: "config.toml", validate: syncCodexSettings,
	},
	mcpFile: "config.toml",
}

var piResources = harnessResources{
	configRoot: func(roots resourceSyncRoots) (string, string) {
		return roots.Pi, "$PI_CODING_AGENT_DIR"
	},
	skillRoot: func(roots resourceSyncRoots) (string, string) {
		return filepath.Join(roots.Pi, "skills"), "$PI_CODING_AGENT_DIR/skills"
	},
	settings: &nativeSettings{
		id: "pi-user-ui-settings", label: "User interface preferences (settings.json)",
		kind: "json", filename: "settings.json", validate: syncPiSettings,
	},
	mcpFile: "mcp.json",
}

var antigravityResources = harnessResources{
	configRoot: func(roots resourceSyncRoots) (string, string) {
		return filepath.Join(roots.Home, ".gemini", "config"), "~/.gemini/config"
	},
	skillRoot: func(roots resourceSyncRoots) (string, string) {
		return filepath.Join(roots.Home, ".gemini", "config", "skills"), "~/.gemini/config/skills"
	},
	settings: &nativeSettings{
		id: "antigravity-user-ui-settings", label: "User UI preferences (settings.json)",
		kind: "json", filename: "settings.json", validate: syncAntigravitySettings,
		root: func(roots resourceSyncRoots) (string, string) {
			return filepath.Join(roots.Home, ".gemini", "antigravity-cli"), "~/.gemini/antigravity-cli"
		},
	},
	mcpFile: "mcp_config.json",
}

func resourcesFor(vendor string) *harnessResources {
	if plugin := pluginByID(vendor); plugin != nil {
		return plugin.resources
	}
	return nil
}

// External skill directories come exclusively from the validated local
// manifest. Keep them out of the built-in catalog and automatic installation.
func (s *ResourceSync) resources(vendor string) *harnessResources {
	if s.scope != nil {
		if vendor != s.scope.vendor {
			return nil
		}
		return &harnessResources{skillRoot: func(resourceSyncRoots) (string, string) {
			return s.scope.root, s.scope.label
		}}
	}
	return resourcesFor(vendor)
}

// Built-in Skill updates historically follow the preset ID, including Codex
// and Pi wrappers. A shared protocol also needs a matching command. Do not
// reuse this test for user-supplied resources, which always require both.
func canProvisionBuiltinSkill(profile HarnessConfig) bool {
	if profile.external != nil {
		return false
	}
	plugin := pluginByID(profile.ID)
	if plugin == nil || plugin.resources == nil || plugin.resources.skillRoot == nil || plugin.preset.Protocol != profile.Protocol {
		return false
	}
	driver, ok := lookupHarnessProtocol(profile.Protocol)
	return ok && (driver.vendor == profile.ID || pluginForCommand(profile) == plugin)
}

func nativeSkillRoot(roots resourceSyncRoots, vendor string) (string, string) {
	if resources := resourcesFor(vendor); resources != nil && resources.skillRoot != nil {
		return resources.skillRoot(roots)
	}
	return "", ""
}
