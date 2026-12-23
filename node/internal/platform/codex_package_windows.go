package platform

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"syscall"
	"unsafe"
)

var (
	packageKernel    = syscall.NewLazyDLL("kernel32.dll")
	packagesByFamily = packageKernel.NewProc("GetPackagesByPackageFamily")
	packagePath      = packageKernel.NewProc("GetPackagePathByFullName")
)

// Ask Windows for this user's registered package. The directory changes with
// each Store update and WindowsApps may not be enumerable by the Node.
func packagedCodex() (string, error) {
	if packagesByFamily.Find() != nil || packagePath.Find() != nil {
		return "", exec.ErrNotFound
	}
	family, err := syscall.UTF16PtrFromString("OpenAI.Codex_2p2nqsd0c76g0")
	if err != nil {
		return "", err
	}
	var count, size uint32
	code, _, _ := packagesByFamily.Call(uintptr(unsafe.Pointer(family)), uintptr(unsafe.Pointer(&count)), 0, uintptr(unsafe.Pointer(&size)), 0)
	if code == 0 && count == 0 {
		return "", exec.ErrNotFound
	}
	if code != uintptr(syscall.ERROR_INSUFFICIENT_BUFFER) {
		return "", fmt.Errorf("query Codex package: %w", syscall.Errno(code))
	}
	if count == 0 || count > 64 || size == 0 || size > 32768 {
		return "", errors.New("invalid Codex package list size")
	}
	names, buffer := make([]*uint16, count), make([]uint16, size)
	code, _, _ = packagesByFamily.Call(uintptr(unsafe.Pointer(family)), uintptr(unsafe.Pointer(&count)), uintptr(unsafe.Pointer(&names[0])), uintptr(unsafe.Pointer(&size)), uintptr(unsafe.Pointer(&buffer[0])))
	if code != 0 {
		return "", fmt.Errorf("list Codex packages: %w", syscall.Errno(code))
	}
	defer runtime.KeepAlive(buffer)
	var lookupErr error
	for _, name := range names[:count] {
		path := make([]uint16, 32768)
		n := uint32(len(path))
		code, _, _ = packagePath.Call(uintptr(unsafe.Pointer(name)), uintptr(unsafe.Pointer(&n)), uintptr(unsafe.Pointer(&path[0])))
		if code != 0 {
			lookupErr = fmt.Errorf("locate Codex package: %w", syscall.Errno(code))
			continue
		}
		exe, err := codexPackageExecutable(syscall.UTF16ToString(path))
		if err == nil {
			return exe, nil
		}
		if !errors.Is(err, os.ErrNotExist) {
			lookupErr = err
		}
	}
	if lookupErr != nil {
		return "", lookupErr
	}
	return "", exec.ErrNotFound
}

func codexPackageExecutable(root string) (string, error) {
	if !filepath.IsAbs(root) {
		return "", errors.New("invalid Codex package root")
	}
	return exec.LookPath(filepath.Join(root, "app", "resources", "codex.exe"))
}
