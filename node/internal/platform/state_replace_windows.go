package platform

import (
	"errors"
	"os"
	"time"

	"golang.org/x/sys/windows"
)

func replaceNodeState(name, path string) error {
	// A scanner or reader that omits FILE_SHARE_DELETE can briefly block
	// replacement. Retry the same flushed file, keeping the last state intact.
	for attempt := 0; ; attempt++ {
		err := os.Rename(name, path)
		if err == nil || attempt == 8 || !stateReplaceConflict(err) {
			return err
		}
		time.Sleep(5 * time.Millisecond << attempt)
	}
}

func stateReplaceConflict(err error) bool {
	return errors.Is(err, windows.ERROR_SHARING_VIOLATION) ||
		errors.Is(err, windows.ERROR_LOCK_VIOLATION) ||
		errors.Is(err, windows.ERROR_ACCESS_DENIED)
}
