package platform

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestReplaceNodeStateWindows(t *testing.T) {
	for _, mode := range []string{"temporary lock", "persistent lock", "missing source"} {
		t.Run(mode, func(t *testing.T) {
			dir := t.TempDir()
			target, temp := filepath.Join(dir, "state.json"), filepath.Join(dir, ".node-state-test")
			if err := os.WriteFile(target, []byte("old"), 0600); err != nil {
				t.Fatal(err)
			}
			check := func(path, want string) {
				t.Helper()
				got, err := os.ReadFile(path)
				if err != nil || string(got) != want {
					t.Fatalf("read %s: got %q, %v, want %q", path, got, err, want)
				}
			}
			if mode == "missing source" {
				err := replaceNodeState(temp, target)
				if !errors.Is(err, os.ErrNotExist) || stateReplaceConflict(err) {
					t.Fatalf("missing state source should fail immediately: %v", err)
				}
				check(target, "old")
				return
			}
			if err := os.WriteFile(temp, []byte("new"), 0600); err != nil {
				t.Fatal(err)
			}
			// An ordinary Windows reader prevents replacement until it closes.
			reader, err := os.Open(target)
			if err != nil {
				t.Fatal(err)
			}
			defer reader.Close()
			if err := os.Rename(temp, target); !stateReplaceConflict(err) {
				t.Fatalf("expected a real sharing conflict, got %v", err)
			}
			if mode == "persistent lock" {
				if err := replaceNodeState(temp, target); !stateReplaceConflict(err) {
					t.Fatalf("persistent lock should return the rename error: %v", err)
				}
				check(target, "old")
				check(temp, "new")
				return
			}
			released := make(chan error, 1)
			go func() {
				time.Sleep(80 * time.Millisecond)
				released <- reader.Close()
			}()
			err = replaceNodeState(temp, target)
			if closeErr := <-released; closeErr != nil {
				t.Fatal(closeErr)
			}
			if err != nil {
				t.Fatal(err)
			}
			check(target, "new")
			if _, err := os.Stat(temp); !errors.Is(err, os.ErrNotExist) {
				t.Fatalf("expected rename to consume the temporary file: %v", err)
			}
		})
	}
}
