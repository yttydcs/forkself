//go:build unix

package platform

import (
	"os"
	"syscall"
)

func workspaceSingleLink(_ *os.File, info os.FileInfo) (bool, error) {
	stat, ok := info.Sys().(*syscall.Stat_t)
	return ok && stat.Nlink == 1, nil
}
