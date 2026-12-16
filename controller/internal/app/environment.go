package app

import (
	"os"
	"strings"
)

// ControllerEnv looks up the current setting before any legacy spelling.
// An explicit empty value must clear old credentials, not reactivate them.
func ControllerEnv(name string) string {
	if value, ok := os.LookupEnv(name); ok {
		return value
	}
	suffix, ok := strings.CutPrefix(name, "FORKSELF_")
	if !ok {
		return ""
	}
	legacy := os.Getenv("AI_BUILDER_" + suffix)
	if name == "FORKSELF_GITHUB_TOKEN" && strings.TrimSpace(legacy) == "" {
		return os.Getenv("GITHUB_TOKEN")
	}
	return legacy
}
