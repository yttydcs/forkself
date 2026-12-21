package platform

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"time"

	bolt "go.etcd.io/bbolt"
)

// The snapshot contains configuration and session metadata only. Completed
// mutations leave the working set as soon as their results are acknowledged.
// Both the deduplication key and the original result stay on disk indefinitely.
var (
	nodeMeta     = []byte("node-v1")
	nodeBindings = []byte("bindings")
	nodeMetadata = []byte("metadata")
	nodeCommands = []byte("commands")
	nodeHistory  = []byte("delivered")
	nodeOutbox   = []byte("outbox")
	nodeBuckets  = [][]byte{nodeMeta, nodeCommands, nodeHistory, nodeOutbox, nodeBindings}
)

func validateNodeCommand(id string, record CommandRecord, version int) error {
	if !safeID.MatchString(id) || !validFingerprint(record.Fingerprint) {
		return errors.New("node state has invalid command metadata")
	}
	if record.InspectionAt < 0 || version == 1 && record.InspectionAt != 0 {
		return errors.New("node state has invalid versioned inspection metadata")
	}
	if record.Complete {
		ok, isBool := record.Result["ok"].(bool)
		if !isBool || (!ok && stringValue(record.Result, "error") == "") {
			return errors.New("node state has invalid completed command outcome")
		}
	}
	return nil
}

func openNodeDB(path string, readOnly bool) (*bolt.DB, error) {
	return bolt.Open(path, 0600, &bolt.Options{ReadOnly: readOnly, Timeout: time.Second, OpenFile: func(path string, flags int, mode os.FileMode) (*os.File, error) {
		return os.OpenFile(path, flags&^os.O_CREATE, mode)
	}})
}

// Never let bbolt initialize an existing zero-length file. A read-only open
// checks the committed high-water mark before writable mmap can grow the file.
func (s *Store) openStateFile(info os.FileInfo) ([]byte, error) {
	f, err := os.Open(s.path)
	if err != nil {
		return nil, err
	}
	var first [1]byte
	_, err = io.ReadFull(f, first[:])
	if err = errors.Join(err, f.Close()); err != nil {
		return nil, fmt.Errorf("read node state header: %w", err)
	}
	if first[0] != 0 {
		if info.Size() > 128<<20 {
			return nil, errors.New("legacy JSON node state exceeds 128 MiB")
		}
		return os.ReadFile(s.path)
	}
	db, err := openNodeDB(s.path, true)
	if err != nil {
		return nil, fmt.Errorf("open embedded node state: %w", err)
	}
	s.db = db
	var raw []byte
	err = db.View(func(tx *bolt.Tx) error {
		if tx.Size() > info.Size() {
			return errors.New("embedded node state is truncated")
		}
		for _, name := range nodeBuckets {
			if tx.Bucket(name) == nil {
				return fmt.Errorf("embedded node state is missing bucket %q", name)
			}
		}
		raw = bytes.Clone(tx.Bucket(nodeMeta).Get(nodeMetadata))
		return nil
	})
	return raw, err
}

func (s *Store) loadPending(state *diskState) error {
	return s.db.View(func(tx *bolt.Tx) error {
		history := tx.Bucket(nodeHistory)
		if k, _ := history.Cursor().First(); state.MachineID == "" && k != nil {
			return errors.New("unenrolled node state contains command history")
		}
		if err := tx.Bucket(nodeBindings).ForEach(func(k, v []byte) error {
			var binding NativeBinding
			if err := json.Unmarshal(v, &binding); err != nil || len(state.NativeBindings) >= 20000 {
				return errors.New("invalid or oversized native binding map")
			}
			state.NativeBindings[string(k)] = binding
			return nil
		}); err != nil {
			return err
		}
		if err := tx.Bucket(nodeCommands).ForEach(func(k, v []byte) error {
			var record CommandRecord
			if err := json.Unmarshal(v, &record); err != nil || history.Get(k) != nil {
				return errors.New("invalid or conflicting node command")
			}
			state.Commands[string(k)] = record
			return nil
		}); err != nil {
			return err
		}
		b := tx.Bucket(nodeOutbox)
		var last uint64
		err := b.ForEach(func(k, v []byte) error {
			if len(k) != 8 || len(state.Outbox) >= recoveryOutboxLimit {
				return errors.New("invalid or oversized embedded outbox")
			}
			seq := binary.BigEndian.Uint64(k)
			if seq == 0 || last != 0 && seq != last+1 {
				return errors.New("invalid embedded outbox order")
			}
			last = seq
			var item Outgoing
			if err := json.Unmarshal(v, &item); err != nil {
				return fmt.Errorf("decode embedded outbox: %w", err)
			}
			state.Outbox = append(state.Outbox, item)
			return nil
		})
		if err == nil && last != 0 && last != b.Sequence() {
			return errors.New("incomplete embedded outbox")
		}
		return err
	})
}

// Write and sync the complete replacement beside the original. Never expose a
// partially migrated database at the configured identity path.
func (s *Store) createStateFile() error {
	file, err := os.CreateTemp(filepath.Dir(s.path), ".node-state-*")
	if err != nil {
		return err
	}
	name := file.Name()
	defer os.Remove(name)
	if err := errors.Join(protectPrivateFile(name), file.Close()); err != nil {
		return err
	}
	db, err := openNodeDB(name, false)
	if err != nil {
		return err
	}
	err = db.Update(func(tx *bolt.Tx) error {
		for _, name := range nodeBuckets {
			if _, err := tx.CreateBucket(name); err != nil {
				return err
			}
		}
		for _, key := range slices.Sorted(maps.Keys(s.data.NativeBindings)) {
			if err := putNodeJSON(tx.Bucket(nodeBindings), []byte(key), s.data.NativeBindings[key]); err != nil {
				return err
			}
		}
		pending := make(map[string]bool)
		for _, item := range s.data.Outbox {
			pending[item.Path] = true
		}
		importing := s.data.Commands
		s.data.Commands = make(map[string]CommandRecord)
		for _, id := range slices.Sorted(maps.Keys(importing)) {
			c := importing[id]
			b := tx.Bucket(nodeCommands)
			if c.Complete && c.InspectionAt == 0 && !pending["/machines/"+s.data.MachineID+"/commands/"+id+"/result"] {
				b = tx.Bucket(nodeHistory)
			} else {
				s.data.Commands[id] = c
			}
			if err := putNodeJSON(b, []byte(id), c); err != nil {
				return err
			}
		}
		return s.applyLocked(tx, stateChange{metadata: true, appends: len(s.data.Outbox)})
	})
	if err = errors.Join(err, db.Close()); err != nil {
		return fmt.Errorf("initialize embedded node state: %w", err)
	}
	if err := replaceNodeState(name, s.path); err != nil {
		return fmt.Errorf("install embedded node state: %w", err)
	}
	s.db, err = openNodeDB(s.path, false)
	return err
}

func putNodeJSON(b *bolt.Bucket, key []byte, value any) error {
	raw, err := json.Marshal(value)
	if err != nil {
		return err
	}
	return b.Put(key, raw)
}

func (s *Store) commandLocked(id string) (CommandRecord, bool, error) {
	if c, ok := s.data.Commands[id]; ok {
		return c, true, nil
	}
	var c CommandRecord
	if s.db == nil {
		return c, false, nil
	}
	err := s.db.View(func(tx *bolt.Tx) error {
		raw := tx.Bucket(nodeHistory).Get([]byte(id))
		if raw == nil {
			return nil
		}
		decoder := json.NewDecoder(bytes.NewReader(raw))
		decoder.UseNumber()
		if err := decoder.Decode(&c); err != nil || decoder.Decode(new(any)) != io.EOF || !c.Complete || c.InspectionAt != 0 {
			return errors.New("invalid delivered command history")
		}
		return validateNodeCommand(id, c, 2)
	})
	return c, c.Complete, err
}

// All parts of one state change commit together, including delivery receipts,
// machine settings and the commands that produced them.
type stateChange struct {
	metadata bool
	binding  *NativeBinding
	commands []string
	appends  int
	remove   int
	archive  string
	forget   []string
}

func (s *Store) commitLocked(change stateChange) error {
	if s.writeSnapshot != nil {
		return s.writeSnapshot(s.path, s.data)
	}
	if s.db == nil || s.db.Path() != s.path {
		return errors.New("node state database is closed or the state path changed")
	}
	return s.db.Update(func(tx *bolt.Tx) error {
		return s.applyLocked(tx, change)
	})
}

func (s *Store) applyLocked(tx *bolt.Tx, change stateChange) error {
	if change.metadata {
		meta := s.data
		meta.Commands = map[string]CommandRecord{}
		meta.NativeBindings = map[string]NativeBinding{}
		meta.Outbox = []Outgoing{}
		if err := putNodeJSON(tx.Bucket(nodeMeta), nodeMetadata, meta); err != nil {
			return err
		}
	}
	if b := change.binding; b != nil {
		key := nativeBindingKey(b.ProfileFingerprint, b.NativeID)
		if err := putNodeJSON(tx.Bucket(nodeBindings), []byte(key), b); err != nil {
			return err
		}
	}
	active := tx.Bucket(nodeCommands)
	for _, id := range change.commands {
		if err := putNodeJSON(active, []byte(id), s.data.Commands[id]); err != nil {
			return err
		}
	}
	if change.archive != "" {
		key := []byte(change.archive)
		value := active.Get(key)
		if value == nil || tx.Bucket(nodeHistory).Get(key) != nil {
			return errors.New("missing or conflicting result for delivered command")
		}
		if err := tx.Bucket(nodeHistory).Put(key, bytes.Clone(value)); err != nil {
			return err
		}
		if err := active.Delete(key); err != nil {
			return err
		}
	}
	for _, id := range change.forget {
		if err := active.Delete([]byte(id)); err != nil {
			return err
		}
	}
	out := tx.Bucket(nodeOutbox)
	for range change.remove {
		first, _ := out.Cursor().First()
		if first == nil {
			return errors.New("missing acknowledged outbox prefix")
		}
		if err := out.Delete(first); err != nil {
			return err
		}
	}
	for _, item := range s.data.Outbox[len(s.data.Outbox)-change.appends:] {
		seq, err := out.NextSequence()
		if err != nil {
			return err
		}
		if err := putNodeJSON(out, binary.BigEndian.AppendUint64(nil, seq), item); err != nil {
			return err
		}
	}
	return nil
}
