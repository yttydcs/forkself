package platform

//go:generate go run ../cmd/harnesscatalog

// BuiltinHarnessInfo is public product metadata, not a local availability
// report. No custom launch arguments, user paths or accounts are exported.
type BuiltinHarnessInfo struct {
	ID        string       `json:"id"`
	Name      string       `json:"name"`
	Protocol  string       `json:"protocol"`
	Command   string       `json:"command"`
	SkillSync bool         `json:"skillSync"`
	MCPSync   bool         `json:"mcpSync"`
	Defaults  Capabilities `json:"-"`
}

func BuiltinHarnessCatalog() []BuiltinHarnessInfo {
	result := make([]BuiltinHarnessInfo, 0, len(builtinHarnessPlugins))
	for _, plugin := range builtinHarnessPlugins {
		p := plugin.preset
		driver, ok := lookupHarnessProtocol(p.Protocol)
		if !ok {
			panic("unregistered built-in harness protocol: " + p.Protocol)
		}
		info := BuiltinHarnessInfo{
			ID: p.ID, Name: p.Name, Protocol: p.Protocol, Command: p.Command, Defaults: driver.defaultCapabilities,
		}
		for _, target := range syncTargets(syncVendor(p)) {
			switch target.ID {
			case p.ID + "-user-skills":
				info.SkillSync = true
			case p.ID + "-user-mcp":
				info.MCPSync = true
			}
		}
		result = append(result, info)
	}
	return result
}
