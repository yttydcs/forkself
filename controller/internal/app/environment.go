package app

import "os"

// ControllerEnv reads ForkSelf configuration variables.
// An explicit empty FORKSELF_GITHUB_TOKEN clears the generic GITHUB_TOKEN fallback.
func ControllerEnv(name string) string {
	if value, ok := os.LookupEnv(name); ok {
		return value
	}
	if name == "FORKSELF_GITHUB_TOKEN" {
		return os.Getenv("GITHUB_TOKEN")
	}
	return ""
}
