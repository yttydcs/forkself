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
	t.Setenv("AI_BUILDER_GITHUB_TOKEN", "")
	if ControllerEnv(key) != "generic" {
		t.Fatal("missing token fallback")
	}
	t.Setenv("AI_BUILDER_GITHUB_TOKEN", "legacy")
	if ControllerEnv(key) != "legacy" {
		t.Fatal("missed existing controller configuration")
	}
	t.Setenv(key, "new")
	if ControllerEnv(key) != "new" {
		t.Fatal("legacy value overrode explicit configuration")
	}
	t.Setenv(key, "")
	if ControllerEnv(key) != "" {
		t.Fatal("explicit blank must clear all fallback values")
	}
}
