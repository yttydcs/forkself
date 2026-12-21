package platform

import (
	"encoding/json"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"

	bolt "go.etcd.io/bbolt"
)

// Isolate the cost of a long-lived Node. A fast receiver drains every result,
// so the only accumulated state is the history needed to prevent re-execution.
func TestStoreHistoryCost(t *testing.T) {
	raw := os.Getenv("FORKSELF_TEST_STORE_HISTORY")
	if raw == "" {
		t.Skip("set FORKSELF_TEST_STORE_HISTORY=1 for the disk history test")
	}
	if raw != "1" {
		t.Fatal("expected FORKSELF_TEST_STORE_HISTORY=1")
	}
	for _, n := range []int{0, 1000, 10000, 100000} {
		t.Run(fmt.Sprint(n), func(t *testing.T) {
			measureStoreHistory(t, n)
		})
	}
}

func measureStoreHistory(t *testing.T, n int) {
	t.Helper()
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	path := filepath.Join(t.TempDir(), "state.json")
	open := func() *Store {
		s, err := OpenStore(path, "https://controller.test")
		check(err)
		t.Cleanup(func() {
			if err := s.Close(); err != nil {
				t.Error(err)
			}
		})
		return s
	}
	command := func(i int) Command {
		return Command{ID: fmt.Sprintf("%040x", i+1), Type: "message", SessionID: "sess", MachineID: "fixture", Payload: map[string]any{"text": "test"}}
	}
	fingerprint := func(i int) string { return fmt.Sprintf("%064x", i+1) }
	legacy := diskState{Version: 2, ControllerURL: "https://controller.test", MachineID: "fixture", NodeToken: "fixture", Commands: map[string]CommandRecord{}, Outbox: []Outgoing{}, ActiveSessions: map[string]bool{}, Profiles: map[string]SavedCapabilities{}, NativeBindings: map[string]NativeBinding{}}
	for i := range n {
		legacy.Commands[command(i).ID] = CommandRecord{Fingerprint: fingerprint(i), Complete: true, Result: map[string]any{"ok": true}}
	}
	raw, err := json.Marshal(legacy)
	check(err)
	check(os.WriteFile(path, raw, 0600))
	check(protectPrivateFile(path))
	started := time.Now()
	s := open()
	migration := time.Since(started)
	before, err := os.Stat(path)
	check(err)
	startStats := s.db.Stats()
	var elapsed time.Duration
	const turns = 10
	for i := n; i < n+turns; i++ {
		c := command(i)
		start := time.Now()
		fresh, err := s.Begin(c, fingerprint(i))
		check(err)
		if !fresh {
			t.Fatal("unseen message already executed")
		}
		check(s.Complete(c, map[string]any{"ok": true}))
		d, ok := s.nextDelivery()
		if !ok || d.path != "/machines/fixture/commands/"+c.ID+"/result" {
			t.Fatal("unexpected command result")
		}
		check(s.acknowledgeDelivery(d))
		elapsed += time.Since(start)
		if !s.commandResultDelivered(c) || len(s.data.Outbox) != 0 {
			t.Fatal("undelivered command result")
		}
	}
	endStats := s.db.Stats()
	stats := endStats.Sub(&startStats)
	// bbolt allocates and writes dirty pages plus a separate meta page at
	// each commit. Filesystem allocation, sync and controller I/O are excluded.
	written := stats.TxStats.GetPageAlloc() + int64(3*turns*s.db.Info().PageSize)
	after, err := os.Stat(path)
	check(err)
	check(s.Close())
	start := time.Now()
	s = open()
	t.Logf("history=%d legacy_bytes=%d db_bytes=%d migration=%v page_bytes_per_command=%d writes_per_command=%.1f file_growth_bytes=%d time_per_command=%v reopen=%v",
		n, len(raw), before.Size(), migration, written/turns, float64(stats.TxStats.GetWrite())/turns, after.Size()-before.Size(), elapsed/turns, time.Since(start))
	check(s.db.View(func(tx *bolt.Tx) error {
		if tx.Bucket(nodeHistory).Stats().KeyN != n+turns || len(s.data.Commands) != 0 || len(s.data.Outbox) != 0 {
			return fmt.Errorf("expected %d acknowledged commands, no pending results", n+turns)
		}
		return nil
	}))
	fresh, err := s.Begin(command(0), fingerprint(0))
	check(err)
	d, ok := s.nextDelivery()
	if fresh || !ok || string(d.body) != `{"ok":true}` {
		t.Fatal("oldest command must return its saved result after restart")
	}
	check(s.acknowledgeDelivery(d))
}

func seedNodeCommands(t *testing.T, s *Store) {
	t.Helper()
	if err := s.commitLocked(stateChange{commands: slices.Sorted(maps.Keys(s.data.Commands))}); err != nil {
		t.Fatal(err)
	}
}
