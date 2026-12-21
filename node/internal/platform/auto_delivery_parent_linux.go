package platform

import (
	"errors"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"golang.org/x/sys/unix"
)

func autoDeliveryParent(base, rel string) (*os.Root, error) {
	parent, err := walkAutoDeliveryParent(base, rel)
	if !errors.Is(err, os.ErrPermission) {
		return parent, err
	}

	// A service may have search permission but no directory read permission
	// above its workspace. Pin each ancestor without listing it or following links.
	if !filepath.IsAbs(base) || !filepath.IsLocal(rel) || filepath.Clean(rel) != rel {
		return nil, errAutoDeliveryPath
	}
	const flags = unix.O_PATH | unix.O_DIRECTORY | unix.O_NOFOLLOW | unix.O_CLOEXEC
	fd, err := unix.Open("/", flags, 0)
	if err != nil {
		return nil, err
	}
	for part := range strings.SplitSeq(strings.TrimPrefix(filepath.Join(base, rel), "/"), "/") {
		next, err := unix.Openat(fd, part, flags, 0)
		unix.Close(fd)
		if err != nil {
			return nil, err
		}
		fd = next
	}
	defer unix.Close(fd)
	// Reopen the pinned directory, never a second lookup of the original path.
	return os.OpenRoot("/proc/self/fd/" + strconv.Itoa(fd))
}
