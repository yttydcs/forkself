package platform

import (
	"path/filepath"
	"testing"
)

func TestStoreRejectedWriteIsNotVisible(t *testing.T) {
	makeStore := func(t *testing.T) *Store {
		t.Helper()
		s, err := OpenStore(filepath.Join(t.TempDir(), "state.json"), "https://controller.test")
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() {
			if err := s.Close(); err != nil {
				t.Error(err)
			}
		})
		if err = s.Enroll("machine-test", "fixture-token"); err != nil {
			t.Fatal(err)
		}
		return s
	}
	// Changing the target path prevents a commit even when the tests run as root.
	failWrite := func(t *testing.T, s *Store, f func() error) {
		t.Helper()
		path := s.path
		s.path = t.TempDir()
		err := f()
		s.path = path
		if err == nil {
			t.Fatal("expected snapshot failure")
		}
	}
	c := Command{ID: "turn1", MachineID: "machine-test", SessionID: "s1", Type: "message"}
	t.Run("failed session metadata update", func(t *testing.T) {
		s := makeStore(t)
		if err := s.SetActive("s1", true); err != nil {
			t.Fatal(err)
		}
		failWrite(t, s, func() error { return s.SetActive("s1", false) })
		failWrite(t, s, func() error { return s.SetActive("other", true) })
		failWrite(t, s, func() error { return s.Enroll("wrong", "other") })
		failWrite(t, s, func() error { return s.SaveCapabilities("p", "hash", Capabilities{Resume: true}) })
		if !s.data.ActiveSessions["s1"] || s.data.ActiveSessions["other"] || s.data.MachineID != "machine-test" || len(s.data.Profiles) != 0 {
			t.Fatal("rejected metadata could leak into the next snapshot")
		}
	})
	t.Run("redelivery after failed admission", func(t *testing.T) {
		s := makeStore(t)
		failWrite(t, s, func() error {
			fresh, err := s.Begin(c, "fingerprint")
			if fresh {
				t.Error("admitted command before committing snapshot")
			}
			return err
		})
		fresh, err := s.Begin(c, "fingerprint")
		if !fresh || err != nil {
			t.Fatal("redelivery silently skipped a command that never ran", err)
		}
	})
	t.Run("rejected event", func(t *testing.T) {
		s := makeStore(t)
		failWrite(t, s, func() error { return s.Queue("/events", map[string]any{"text": "rejected"}) })
		if _, ok := s.First(); ok {
			t.Fatal("uncommitted event escaped into delivery")
		}
	})
	t.Run("completion and replay", func(t *testing.T) {
		s := makeStore(t)
		if _, err := s.Begin(c, "fingerprint"); err != nil {
			t.Fatal(err)
		}
		result := map[string]any{"ok": true}
		failWrite(t, s, func() error { return s.Complete(c, result) })
		if _, ok := s.First(); ok || s.data.Commands[c.ID].Complete {
			t.Fatal("uncommitted command result visible")
		}
		if err := s.Complete(c, result); err != nil {
			t.Fatal(err)
		}
		if err := s.Acknowledge(); err != nil {
			t.Fatal(err)
		}
		failWrite(t, s, func() error {
			fresh, err := s.Begin(c, "fingerprint")
			if fresh {
				t.Error("unexpected execution")
			}
			return err
		})
		if _, ok := s.First(); ok {
			t.Fatal("uncommitted replay visible")
		}
	})
	t.Run("full outbox", func(t *testing.T) {
		s := makeStore(t)
		if _, err := s.Begin(c, "fingerprint"); err != nil {
			t.Fatal(err)
		}
		s.data.Outbox = make([]Outgoing, outboxLimit)
		if err := s.Complete(c, map[string]any{"ok": true}); err == nil || s.data.Commands[c.ID].Complete {
			t.Fatal("full outbox falsely recorded completion")
		}
	})
	t.Run("failed acknowledgement", func(t *testing.T) {
		s := makeStore(t)
		if err := s.Queue("/events", map[string]any{"text": "pending"}); err != nil {
			t.Fatal(err)
		}
		failWrite(t, s, s.Acknowledge)
		if _, ok := s.First(); !ok {
			t.Fatal("lost unacknowledged event")
		}
	})
}
