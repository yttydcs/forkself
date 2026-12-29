package app

import (
	"os"
	"testing"
)

func TestControllerVariablePrecedence(t *testing.T) {
	const key = "FORKSELF_GITHUB_TOKEN"
	t.Setenv(key, "")
	if err := os.Unsetenv(key); err != nil {
		t.Fatal(err)
	}
	t.Setenv("GITHUB_TOKEN", "generic")
	t.Setenv("AI_BUILDER_GITHUB_TOKEN", "ignored-legacy")
	if ControllerEnv(key) != "generic" {
		t.Fatal("missing generic GITHUB_TOKEN fallback")
	}
	t.Setenv(key, "new")
	if ControllerEnv(key) != "new" {
		t.Fatal("explicit FORKSELF_GITHUB_TOKEN lost")
	}
	t.Setenv(key, "")
	if ControllerEnv(key) != "" {
		t.Fatal("explicit blank must clear fallback values")
	}
}
