//go:build !windows

package platform

import "os/exec"

func packagedCodex() (string, error) { return "", exec.ErrNotFound }
