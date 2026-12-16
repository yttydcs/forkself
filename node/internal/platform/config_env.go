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
