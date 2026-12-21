//go:build !windows

package platform

import (
	"os"
	"syscall"
)

// A file replaced with a FIFO between Lstat and Open must not stall the turn.
const autoDeliveryReadFlags = syscall.O_NONBLOCK | syscall.O_NOFOLLOW

func autoDeliveryLocalVolume(volume string) bool { return volume == "/" }
func autoDeliveryHidden(os.FileInfo) bool        { return false }
