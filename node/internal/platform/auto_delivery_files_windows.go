package platform

import (
	"os"
	"syscall"

	"golang.org/x/sys/windows"
)

const autoDeliveryReadFlags = 0

func autoDeliveryLocalVolume(volume string) bool {
	if len(volume) != 3 || volume[1:] != ":\\" {
		return false
	}
	dir, err := windows.UTF16PtrFromString(volume)
	if err != nil {
		return false
	}
	switch windows.GetDriveType(dir) {
	case windows.DRIVE_FIXED, windows.DRIVE_REMOVABLE, windows.DRIVE_RAMDISK:
		return true
	}
	return false
}

func autoDeliveryHidden(info os.FileInfo) bool {
	data, ok := info.Sys().(*syscall.Win32FileAttributeData)
	return !ok || data.FileAttributes&(windows.FILE_ATTRIBUTE_HIDDEN|windows.FILE_ATTRIBUTE_SYSTEM|windows.FILE_ATTRIBUTE_REPARSE_POINT|windows.FILE_ATTRIBUTE_OFFLINE) != 0
}
