package platform

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	bolt "go.etcd.io/bbolt"
)

const storeTestURL = "https://controller.test"

func requireNodeStore(t *testing.T, path string) *Store {
	t.Helper()
	s, err := OpenStore(path, storeTestURL)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := s.Close(); err != nil {
			t.Error(err)
		}
	})
	return s
}

func TestStoreInterruptedAck(t *testing.T) {
	fingerprint := strings.Repeat("c", 64)
	command := Command{ID: "script-test", MachineID: "machine", Type: "script_start"}
	// Crash after moving the command and deleting the outbox entry, but
	// before the transaction commits. The last committed state must win.
	if os.Args[len(os.Args)-1] == "--crash-before-node-ack" {
		path, err := filepath.Abs("private-test-store")
		if err != nil {
			t.Fatal(err)
		}
		s := requireNodeStore(t, path)
		if err := s.Enroll("machine", "fixture"); err != nil {
			t.Fatal(err)
		}
		if fresh, err := s.Begin(command, fingerprint); !fresh || err != nil {
			t.Fatal(fresh, err)
		}
		if err := s.Complete(command, map[string]any{"ok": true, "data": "original"}); err != nil {
			t.Fatal(err)
		}
		err = s.db.Update(func(tx *bolt.Tx) error {
			if err := s.applyLocked(tx, stateChange{archive: command.ID, remove: 1}); err != nil {
				return err
			}
			os.Exit(71)
			return nil
		})
		t.Fatalf("expected synthetic crash, got %v", err)
	}
	dir := t.TempDir()
	cmd := exec.CommandContext(t.Context(), os.Args[0], "-test.run=^TestStoreInterruptedAck$", "--", "--crash-before-node-ack")
	cmd.Dir = dir
	var exit *exec.ExitError
	if output, err := cmd.CombinedOutput(); !errors.As(err, &exit) || exit.ExitCode() != 71 {
		t.Fatalf("crash fixture: %v %s", err, output)
	}
	path := filepath.Join(dir, "private-test-store")
	s := requireNodeStore(t, path)
	if len(s.data.Outbox) != 1 || s.data.Commands[command.ID].InspectionAt != 0 || !s.data.Commands[command.ID].Complete {
		t.Fatal("uncommitted ACK lost the original result")
	}
	if fresh, err := s.Begin(command, fingerprint); fresh || err != nil || len(s.data.Outbox) != 1 {
		t.Fatal("pending command was duplicated", err)
	}
	if err := s.Acknowledge(); err != nil {
		t.Fatal(err)
	}
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	reopened := requireNodeStore(t, path)
	if _, exists := reopened.data.Commands[command.ID]; exists || len(reopened.data.Outbox) != 0 {
		t.Fatal("acknowledged command still in working set")
	}
	if fresh, err := reopened.Begin(command, strings.Repeat("a", 64)); fresh || err == nil {
		t.Fatal("accepted changed payload")
	}
	if fresh, err := reopened.Begin(command, fingerprint); fresh || err != nil {
		t.Fatal("acknowledged command executed again", err)
	}
	item, ok := reopened.First()
	if !ok || !bytes.Contains(item.Body, []byte("original")) {
		t.Fatal("saved command response lost")
	}
}

func TestStoreLegacyMigration(t *testing.T) {
	path := filepath.Join(t.TempDir(), "node.json")
	fingerprint := strings.Repeat("a", 64)
	legacy := diskState{Version: 2, ControllerURL: storeTestURL, MachineID: "machine", NodeToken: "fixture",
		Commands: map[string]CommandRecord{
			"done":    {Fingerprint: fingerprint, Complete: true, Result: map[string]any{"ok": true}},
			"unsent":  {Fingerprint: fingerprint, Complete: true, Result: map[string]any{"ok": true}},
			"started": {Fingerprint: fingerprint},
		},
		Outbox:         []Outgoing{{Path: "/machines/machine/commands/unsent/result", Body: []byte(`{"ok":true}`)}},
		ActiveSessions: map[string]bool{"s": true}, Profiles: map[string]SavedCapabilities{}, NativeBindings: map[string]NativeBinding{},
	}
	raw, err := json.Marshal(legacy)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, raw, 0600); err != nil {
		t.Fatal(err)
	}
	if err := protectPrivateFile(path); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		s := requireNodeStore(t, path)
		if len(s.data.Commands) != 2 || len(s.data.Outbox) != 3 || len(s.data.ActiveSessions) != 0 ||
			s.data.Outbox[0].Path != legacy.Outbox[0].Path || !bytes.Contains(s.data.Outbox[1].Body, []byte("node_restarted")) ||
			!bytes.Contains(s.data.Outbox[2].Body, []byte("unknown")) {
			t.Fatal("recovery did not preserve FIFO or repeated a terminal event")
		}
		if _, err := s.Begin(Command{ID: "done", MachineID: "machine"}, "conflict"); err == nil {
			t.Fatal("lost old deduplication key")
		}
		if err := s.Close(); err != nil {
			t.Fatal(err)
		}
	}
	backups, err := filepath.Glob(path + ".v2.*.bak")
	if err != nil || len(backups) != 1 {
		t.Fatal("missing verified legacy backup", err)
	}
	original, err := os.ReadFile(backups[0])
	if err != nil || !bytes.Equal(original, raw) {
		t.Fatal("legacy backup changed", err)
	}
	for _, file := range []string{path, backups[0]} {
		info, err := os.Stat(file)
		if err != nil {
			t.Fatal(err)
		}
		if err := checkPrivateFile(file, info); err != nil {
			t.Fatal(err)
		}
	}
}

func TestStoreRejectsDamagedDatabase(t *testing.T) {
	dir := t.TempDir()
	s := requireNodeStore(t, filepath.Join(dir, "state"))
	if err := s.Enroll("machine", "fixture"); err != nil {
		t.Fatal(err)
	}
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile(s.path)
	if err != nil {
		t.Fatal(err)
	}
	for name, data := range map[string][]byte{"empty": nil, "truncated": raw[:len(raw)/2], "corrupt": make([]byte, len(raw))} {
		t.Run(name, func(t *testing.T) {
			path := filepath.Join(dir, name)
			if err := os.WriteFile(path, data, 0600); err != nil {
				t.Fatal(err)
			}
			if err := protectPrivateFile(path); err != nil {
				t.Fatal(err)
			}
			if db, err := OpenStore(path, storeTestURL); err == nil {
				_ = db.Close()
				t.Fatal("damaged database accepted")
			}
			after, err := os.ReadFile(path)
			if err != nil || !bytes.Equal(data, after) {
				t.Fatal("damaged database was modified", err)
			}
		})
	}
}

func TestStoreHistoryBeyondSnapshotLimit(t *testing.T) {
	if os.Getenv("FORKSELF_TEST_STORE_HISTORY") != "1" {
		t.Skip("set FORKSELF_TEST_STORE_HISTORY=1 for large database test")
	}
	path := filepath.Join(t.TempDir(), "state")
	s := requireNodeStore(t, path)
	if err := s.Enroll("machine", "fixture"); err != nil {
		t.Fatal(err)
	}
	fingerprint := strings.Repeat("a", 64)
	result := strings.Repeat("x", 960<<10)
	for i := range 140 {
		c := Command{ID: fmt.Sprint("task", i), MachineID: "machine", Type: "message"}
		if fresh, err := s.Begin(c, fingerprint); !fresh || err != nil {
			t.Fatal(fresh, err)
		}
		if err := s.Complete(c, map[string]any{"ok": true, "value": result}); err != nil {
			t.Fatal(err)
		}
		if err := s.Acknowledge(); err != nil {
			t.Fatal(err)
		}
	}
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(path)
	if err != nil || info.Size() <= 128<<20 {
		t.Fatal("did not exceed old snapshot limit", err)
	}
	t.Logf("delivered payload bytes=%d db_bytes=%d", len(result)*140, info.Size())
	s = requireNodeStore(t, path)
	if len(s.data.Commands) != 0 || len(s.data.Outbox) != 0 {
		t.Fatal("delivered history returned to active memory")
	}
	if fresh, err := s.Begin(Command{ID: "task0", MachineID: "machine"}, fingerprint); fresh || err != nil {
		t.Fatal("oldest command executed again", err)
	}
	first, ok := s.First()
	if !ok || !bytes.Contains(first.Body, []byte(result)) {
		t.Fatal("original result lost")
	}
}

func TestStoreLegacyScriptDedupSurvivesInspectionEviction(t *testing.T) {
	path := filepath.Join(t.TempDir(), "node.json")
	fp := strings.Repeat("b", 64)
	run := "srun_" + strings.Repeat("a", 32)
	legacy := diskState{Version: 2, ControllerURL: storeTestURL, MachineID: "machine", NodeToken: "fixture",
		Commands: map[string]CommandRecord{}, Outbox: []Outgoing{}, ActiveSessions: map[string]bool{},
		Profiles: map[string]SavedCapabilities{}, NativeBindings: map[string]NativeBinding{},
	}
	// Old JSON marked scripts as inspections. Fill the cache, then acknowledge
	// four pending inspections so that only the two real scripts survive eviction.
	for i, id := range []string{run + "_start", run + "_cancel", "inspect_start", run + "_probe"} {
		legacy.Commands[id] = CommandRecord{Fingerprint: fp, Complete: true, Result: map[string]any{"ok": true}, InspectionAt: int64(i + 1)}
	}
	for i := range 256 {
		id := fmt.Sprintf("inspect-%03d", i)
		legacy.Commands[id] = CommandRecord{Fingerprint: fp, Complete: true, Result: map[string]any{"ok": true}, InspectionAt: int64(i + 5)}
		if i >= 252 {
			legacy.Outbox = append(legacy.Outbox, Outgoing{Path: "/machines/machine/commands/" + id + "/result", Body: []byte(`{"ok":true}`)})
		}
	}
	raw, err := json.Marshal(legacy)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, raw, 0600); err != nil {
		t.Fatal(err)
	}
	if err := protectPrivateFile(path); err != nil {
		t.Fatal(err)
	}
	s := requireNodeStore(t, path)
	for range legacy.Outbox {
		if err := s.Acknowledge(); err != nil {
			t.Fatal(err)
		}
	}
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	s = requireNodeStore(t, path)
	for _, action := range []string{"start", "cancel"} {
		cmd := Command{ID: run + "_" + action, Type: "script_" + action, MachineID: "machine"}
		if fresh, err := s.Begin(cmd, fp); err != nil || fresh {
			t.Fatalf("migrated %s command lost its deduplication record: fresh=%t err=%v", cmd.Type, fresh, err)
		}
	}
	for _, id := range []string{"inspect_start", run + "_probe"} {
		if _, exists, err := s.commandLocked(id); err != nil || exists {
			t.Fatalf("ordinary inspection %q did not expire: exists=%t err=%v", id, exists, err)
		}
	}
}

func TestStoreScriptDedupSurvivesInspectionEviction(t *testing.T) {
	s := batchStore(t, storeTestURL)
	fp := strings.Repeat("b", 64)
	for _, kind := range []string{"script_start", "script_cancel"} {
		cmd := Command{ID: kind, Type: kind, MachineID: "machine-batch"}
		if fresh, err := s.Begin(cmd, fp); err != nil || !fresh {
			t.Fatal(err)
		}
		if err := s.Complete(cmd, map[string]any{"ok": true}); err != nil {
			t.Fatal(err)
		}
		if err := s.Acknowledge(); err != nil {
			t.Fatal(err)
		}
	}
	for i := range 257 {
		s.data.Commands[fmt.Sprintf("inspect-%03d", i)] = CommandRecord{Fingerprint: fp, Complete: true, Result: map[string]any{"ok": true}, InspectionAt: int64(i + 1)}
	}
	seedNodeCommands(t, s)
	if err := s.Queue("/machines/machine-batch/commands/inspect-000/result", map[string]any{"ok": true}); err != nil {
		t.Fatal(err)
	}
	if err := s.Acknowledge(); err != nil {
		t.Fatal(err)
	}
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	s = requireNodeStore(t, s.path)
	if len(s.data.Commands) != 256 {
		t.Fatal("inspection working set is not bounded")
	}
	for _, kind := range []string{"script_start", "script_cancel"} {
		cmd := Command{ID: kind, Type: kind, MachineID: "machine-batch"}
		if fresh, err := s.Begin(cmd, fp); err != nil || fresh {
			t.Fatal("script was evicted", err)
		}
	}
}

func TestStoreInspectionByteBudget(t *testing.T) {
	s := batchStore(t, storeTestURL)
	fp := strings.Repeat("d", 64)
	payload := strings.Repeat("x", 950<<10)
	for i := range 18 {
		c := Command{ID: fmt.Sprintf("probe-%02d", i), Type: "workspace_diff", MachineID: "machine-batch"}
		if fresh, err := s.Begin(c, fp); err != nil || !fresh {
			t.Fatal(fresh, err)
		}
		if err := s.Complete(c, map[string]any{"ok": true, "value": payload}); err != nil {
			t.Fatal(err)
		}
		if i == 17 {
			if err := s.Close(); err != nil {
				t.Fatal(err)
			}
			s = requireNodeStore(t, s.path)
			if len(s.data.Commands) != 18 || len(s.data.Outbox) != 1 {
				t.Fatal("pending delivery incorrectly counted against the cache")
			}
		}
		if err := s.Acknowledge(); err != nil {
			t.Fatal(err)
		}
	}
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	s = requireNodeStore(t, s.path)
	if len(s.data.Commands) != 17 || s.data.Commands["probe-00"].Complete || !s.data.Commands["probe-17"].Complete {
		t.Fatal("expected only the oldest delivered inspection to expire")
	}
}

func TestStoreMissingHistoryIsNotInitialized(t *testing.T) {
	s := batchStore(t, storeTestURL)
	if err := s.db.Update(func(tx *bolt.Tx) error { return tx.DeleteBucket(nodeHistory) }); err != nil {
		t.Fatal(err)
	}
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	if reopened, err := OpenStore(s.path, storeTestURL); err == nil {
		_ = reopened.Close()
		t.Fatal("lost deduplication history was silently initialized")
	}
}
