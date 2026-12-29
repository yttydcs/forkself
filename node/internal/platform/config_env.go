package platform

import (
	"os"
	"strings"
)

func ConfigEnv(key string) string {
	return os.Getenv(key)
}

func reservedPlatformEnv(key string) bool {
	key = strings.ToUpper(key)
	return strings.HasPrefix(key, "FORKSELF_") || strings.HasPrefix(key, "AI_BUILDER_") || strings.HasPrefix(key, "AIB_")
}

// Never copy the Node's environment wholesale into a child process.
func setRuntimeEnv(env map[string]string, suffix, value string) {
	env["FORKSELF_"+suffix] = value
}

func runtimeEnvValue(suffix string) string {
	return os.Getenv("FORKSELF_" + suffix)
}

// A partially configured runtime cannot safely fall back to a personal login.
func missingRuntimeCredential() bool {
	for _, field := range []string{"SESSION_ID", "RUN_ID", "SCRIPT_RUN_ID", "SESSION_TOKEN", "RUNTIME_RELAY_KEY"} {
		if _, provided := os.LookupEnv("FORKSELF_" + field); provided {
			return true
		}
	}
	return false
}
