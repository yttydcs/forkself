package platform

import (
	"os"
	"strings"
)

// ConfigEnv reads the old key only when the new one is absent. An explicit
// empty value must not restore an old token, path or update setting.
func ConfigEnv(key string) string {
	value, ok := os.LookupEnv(key)
	if !ok {
		if suffix, branded := strings.CutPrefix(key, "FORKSELF_"); branded {
			return os.Getenv("AI_BUILDER_" + suffix)
		}
	}
	return value
}

func reservedPlatformEnv(key string) bool {
	key = strings.ToUpper(key)
	return strings.HasPrefix(key, "FORKSELF_") || strings.HasPrefix(key, "AI_BUILDER_") || strings.HasPrefix(key, "AIB_")
}

// The two names are aliases for the same scoped value during migration.
// Never copy the Node's environment wholesale into a child process.
func setRuntimeEnv(env map[string]string, suffix, value string) {
	env["FORKSELF_"+suffix] = value
	env["AIB_"+suffix] = value
}

// Pick the runtime as a unit. A missing value in a new session must never
// reuse a token, endpoint or workspace inherited from a legacy session.
func runtimeEnvValue(suffix string) string {
	if value, ok := os.LookupEnv("FORKSELF_"+suffix); ok {
		return value
	}
	for _, field := range []string{"RUNTIME_ENDPOINT", "RUNTIME_RELAY_KEY", "SESSION_TOKEN", "SESSION_ID", "SCRIPT_RUN_ID", "RUN_ID"} {
		if _, ok := os.LookupEnv("FORKSELF_"+field); ok {
			return ""
		}
	}
	return os.Getenv("AIB_" + suffix)
}

// A partially configured runtime cannot safely fall back to a personal login,
// even when an empty new key masks a credential from an older Node.
func missingRuntimeCredential() bool {
	for _, field := range []string{"SESSION_ID", "RUN_ID", "SCRIPT_RUN_ID", "SESSION_TOKEN", "RUNTIME_RELAY_KEY"} {
		if _, provided := os.LookupEnv("FORKSELF_"+field); provided || os.Getenv("AIB_"+field) != "" {
			return true
		}
	}
	return false
}
