//go:build !unix && !windows

package platform

import (
	"errors"
	"os"
)

func workspaceSingleLink(_ *os.File, _ os.FileInfo) (bool, error) {
	return false, errors.ErrUnsupported
}
