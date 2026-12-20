//go:build !windows

package platform

import "os"

func replaceNodeState(name, path string) error {
	return os.Rename(name, path)
}
