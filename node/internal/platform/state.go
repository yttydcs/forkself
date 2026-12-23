package platform

import (
	"bytes"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	bolt "go.etcd.io/bbolt"
)

type Outgoing struct {
	Path string          `json:"path"`
	Body json.RawMessage `json:"body"`
}
type CommandRecord struct {
	Fingerprint     string         `json:"fingerprint"`
	Complete        bool           `json:"complete"`
	Result          map[string]any `json:"result,omitempty"`
	InspectionAt    int64          `json:"inspectionAt,omitempty"`
	inspectionBytes int
}
type SavedCapabilities struct {
	Fingerprint  string       `json:"fingerprint"`
	Capabilities Capabilities `json:"capabilities"`
}

type NativeBinding struct {
	NativeID           string `json:"nativeId"`
	Cwd                string `json:"cwd"`
	ProfileFingerprint string `json:"profileFingerprint"`
	ProjectID          string `json:"projectId,omitempty"`
}
type diskState struct {
	BuiltinSkillHashes map[string]string            `json:"builtinSkillHashes,omitempty"`
	MachineSettings    *MachineSettingsResult       `json:"machineSettings,omitempty"`
	Version            int                          `json:"version"`
	ControllerURL      string                       `json:"controllerUrl"`
	MachineID          string                       `json:"machineId"`
	NodeToken          string                       `json:"nodeToken"`
	ConfirmedInstance  string                       `json:"confirmedInstance,omitempty"`
	Commands           map[string]CommandRecord     `json:"commands"`
	Outbox             []Outgoing                   `json:"outbox"`
	ActiveSessions     map[string]bool              `json:"activeSessionIds"`
	Profiles           map[string]SavedCapabilities `json:"negotiatedProfiles"`
	NativeBindings     map[string]NativeBinding     `json:"nativeBindings"`
}
type Store struct {
	mu            sync.Mutex
	path          string
	data          diskState
	lease         io.Closer
	db            *bolt.DB
	writeSnapshot func(string, diskState) error
}

func randomID() string {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		panic("system random source unavailable")
	}
	return hex.EncodeToString(b[:])
}

// Legacy JSON omitted the command type and marked script runs as evictable
// inspections. Recover their identity from the Controller's command ID.
func legacyScriptCommand(id string) bool {
	for _, suffix := range []string{"_start", "_cancel"} {
		if run, ok := strings.CutSuffix(id, suffix); ok && aibScriptID(run, "srun_") {
			return true
		}
	}
	return false
}

func OpenStore(path, controller string) (*Store, error) {
	if !filepath.IsAbs(path) {
		return nil, errors.New("FORKSELF_NODE_STATE must be an absolute private state path")
	}
	s := &Store{path: path, data: diskState{Version: 2, ControllerURL: controller, Commands: map[string]CommandRecord{}, Outbox: []Outgoing{}, ActiveSessions: map[string]bool{}, Profiles: map[string]SavedCapabilities{}, NativeBindings: map[string]NativeBinding{}}}
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return nil, err
	}
	lease, err := lockState(path + ".lock")
	if err != nil {
		return nil, fmt.Errorf("node state is already owned or cannot be locked: %w", err)
	}
	s.lease = lease
	success := false
	defer func() {
		if !success {
			_ = s.Close()
		}
	}()
	info, err := os.Lstat(path)
	if err == nil {
		if !info.Mode().IsRegular() || info.Mode()&os.ModeSymlink != 0 {
			return nil, errors.New("node state must be a regular file, not a symlink")
		}
		if err := checkPrivateFile(path, info); err != nil {
			return nil, err
		}
		raw, err := s.openStateFile(info)
		if err != nil {
			return nil, err
		}
		var loaded diskState
		var required map[string]json.RawMessage
		if json.Unmarshal(raw, &required) != nil {
			return nil, errors.New("node state is not a valid JSON object")
		}
		for _, key := range []string{"version", "controllerUrl", "machineId", "nodeToken", "commands", "outbox", "activeSessionIds", "negotiatedProfiles"} {
			value, ok := required[key]
			if !ok || bytes.Equal(bytes.TrimSpace(value), []byte("null")) {
				return nil, errors.New("node state is missing required versioned metadata")
			}
		}
		decoder := json.NewDecoder(bytes.NewReader(raw))
		if err := decoder.Decode(&loaded); err != nil {
			return nil, errors.New("node state is corrupt; preserve it and restore a verified backup")
		}
		if err := decoder.Decode(new(any)); err != io.EOF {
			return nil, errors.New("node state must contain one JSON object")
		}
		if (loaded.Version != 1 && loaded.Version != 2) || loaded.ControllerURL != controller || loaded.Commands == nil || loaded.Outbox == nil {
			return nil, errors.New("node state has an incompatible version or belongs to another controller")
		}
		if settings := loaded.MachineSettings; settings != nil && (loaded.Version != 2 || settings.Capacity < 1 || settings.Capacity > 256 || settings.SettingsVersion < 1 || settings.SettingsVersion > maximumSettingsVersion) {
			return nil, errors.New("node state has invalid machine settings")
		}
		if loaded.ActiveSessions == nil || loaded.Profiles == nil {
			return nil, errors.New("node state has invalid recovery metadata")
		}
		if loaded.Version == 2 && loaded.NativeBindings == nil || loaded.Version == 1 && loaded.NativeBindings != nil {
			return nil, errors.New("node state has invalid versioned native binding metadata")
		}
		if loaded.Version == 1 {
			if _, exists := required["nativeBindings"]; exists {
				return nil, errors.New("v1 node state contains v2 native ownership fields")
			}
		}
		if s.db != nil {
			if loaded.Version != 2 || len(loaded.Commands) != 0 || len(loaded.Outbox) != 0 || len(loaded.NativeBindings) != 0 {
				return nil, errors.New("invalid embedded node state metadata")
			}
			if err := s.loadPending(&loaded); err != nil {
				return nil, err
			}
		}
		if len(loaded.NativeBindings) > 20000 {
			return nil, errors.New("node native binding capacity exceeded")
		}
		for key, binding := range loaded.NativeBindings {
			if !validNativeBinding(binding) || key != nativeBindingKey(binding.ProfileFingerprint, binding.NativeID) {
				return nil, errors.New("node state contains invalid native ownership metadata")
			}
		}
		if (loaded.MachineID == "") != (loaded.NodeToken == "") {
			return nil, errors.New("node state contains partial enrollment credentials")
		}
		if loaded.ConfirmedInstance != "" && (loaded.MachineID == "" || !safeID.MatchString(loaded.ConfirmedInstance)) {
			return nil, errors.New("invalid confirmed Node instance")
		}
		if loaded.MachineID != "" && !safeID.MatchString(loaded.MachineID) {
			return nil, errors.New("node state has an invalid machine identity")
		}
		if loaded.MachineID == "" && (len(loaded.Commands) > 0 || len(loaded.Outbox) > 0 || len(loaded.ActiveSessions) > 0) {
			return nil, errors.New("unenrolled node state contains owned commands or events")
		}
		if len(loaded.Outbox) > recoveryOutboxLimit {
			return nil, errors.New("node state outbox exceeds supported capacity")
		}
		for id, record := range loaded.Commands {
			if err := validateNodeCommand(id, record, loaded.Version); err != nil {
				return nil, err
			}
			if s.db == nil && record.InspectionAt > 0 && legacyScriptCommand(id) {
				record.InspectionAt = 0
				loaded.Commands[id] = record
			} else if record.InspectionAt > 0 && record.Complete {
				raw, err := json.Marshal(record.Result)
				if err != nil {
					return nil, fmt.Errorf("measure cached inspection: %w", err)
				}
				record.inspectionBytes = len(raw)
				loaded.Commands[id] = record
			}
		}
		for id, active := range loaded.ActiveSessions {
			if !safeID.MatchString(id) || !active {
				return nil, errors.New("node state has invalid active session metadata")
			}
		}
		for id, profile := range loaded.Profiles {
			if !safeID.MatchString(id) || !validFingerprint(profile.Fingerprint) || !profile.Capabilities.Prompt {
				return nil, errors.New("node state has invalid negotiated profile metadata")
			}
		}
		for _, item := range loaded.Outbox {
			if !strings.HasPrefix(item.Path, "/machines/"+loaded.MachineID+"/") || strings.ContainsAny(item.Path, "?#\\") || strings.Contains(item.Path, "..") || len(item.Body) == 0 || len(item.Body) > 1<<20 || !json.Valid(item.Body) {
				return nil, errors.New("node state contains invalid or foreign outbox data")
			}
		}
		if s.db == nil {
			if err := backupNodeJSON(path, raw, loaded.Version); err != nil {
				return nil, fmt.Errorf("preserve node v%d before migration: %w", loaded.Version, err)
			}
		}
		if loaded.Version == 1 {
			loaded.Version = 2
			loaded.NativeBindings = map[string]NativeBinding{}
		}
		s.data = loaded
	} else if !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}
	recovery := stateChange{metadata: true}
	before := len(s.data.Outbox)
	// Preserve the existing FIFO, then report interrupted sessions before
	// unknown command outcomes so recovery cannot look like a normal failure.
	for id := range s.data.ActiveSessions {
		if !safeID.MatchString(id) {
			return nil, errors.New("node state has an invalid owned session identity")
		}
		event := Event{EventID: randomID(), Type: "status", Data: map[string]any{"status": "interrupted", "reason": "node_restarted"}}
		if err := s.appendWithLimitLocked(recoveryOutboxLimit, "/machines/"+s.data.MachineID+"/sessions/"+id+"/events", map[string]any{"events": []Event{event}}); err != nil {
			return nil, err
		}
	}
	for id, record := range s.data.Commands {
		if !record.Complete {
			recovery.commands = append(recovery.commands, id)
			record.Complete = true
			record.Result = map[string]any{"ok": false, "error": "Node restarted during command; outcome is unknown. Native history may be resumed in a new session when supported."}
			if err := s.appendWithLimitLocked(recoveryOutboxLimit, "/machines/"+s.data.MachineID+"/commands/"+id+"/result", record.Result); err != nil {
				return nil, err
			}
			if record.InspectionAt > 0 {
				record.inspectionBytes = len(s.data.Outbox[len(s.data.Outbox)-1].Body)
			}
			s.data.Commands[id] = record
		}
	}
	recovery.appends = len(s.data.Outbox) - before
	s.data.ActiveSessions = map[string]bool{}
	recovery.forget = s.expiredInspectionsLocked(s.data.Outbox)
	for _, id := range recovery.forget {
		delete(s.data.Commands, id)
	}
	if s.db == nil {
		err = s.createStateFile()
	} else {
		if err := s.db.Close(); err != nil {
			return nil, err
		}
		s.db, err = openNodeDB(s.path, false)
		if err == nil && (recovery.appends > 0 || len(recovery.forget) > 0) {
			err = s.commitLocked(recovery)
		}
	}
	if err != nil {
		return nil, err
	}
	success = true
	return s, nil
}
func validFingerprint(value string) bool {
	if len(value) != 64 {
		return false
	}
	_, err := hex.DecodeString(value)
	return err == nil
}

func nativeBindingKey(fingerprint, nativeID string) string {
	digest := sha256.Sum256([]byte(fingerprint + "\x00" + nativeID))
	return hex.EncodeToString(digest[:])
}

func (s *Store) NativeBinding(fingerprint, nativeID string) (NativeBinding, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	value, ok := s.data.NativeBindings[nativeBindingKey(fingerprint, nativeID)]
	return value, ok
}

func (s *Store) SaveNativeBinding(fingerprint, nativeID, cwd, projectID string) error {
	binding := NativeBinding{NativeID: nativeID, Cwd: cwd, ProfileFingerprint: fingerprint, ProjectID: projectID}
	if !validNativeBinding(binding) {
		return errors.New("Harness returned invalid native ownership metadata")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	key := nativeBindingKey(fingerprint, nativeID)
	if old, ok := s.data.NativeBindings[key]; ok && old.ProjectID != "" && old.ProjectID != projectID {
		return errors.New("native session is already bound to another project")
	}
	if _, exists := s.data.NativeBindings[key]; !exists && len(s.data.NativeBindings) >= 20000 {
		return errors.New("native session ownership capacity exceeded")
	}
	if err := s.commitLocked(stateChange{binding: &binding}); err != nil {
		return err
	}
	s.data.NativeBindings[key] = binding
	return nil
}

func validNativeBinding(binding NativeBinding) bool {
	return validFingerprint(binding.ProfileFingerprint) && binding.NativeID != "" && len(binding.NativeID) <= 4096 && utf8.ValidString(binding.NativeID) && !strings.ContainsRune(binding.NativeID, 0) && filepath.IsAbs(binding.Cwd) && len(binding.Cwd) <= 32768 && utf8.ValidString(binding.Cwd) && !strings.ContainsRune(binding.Cwd, 0) && (binding.ProjectID == "" || safeID.MatchString(binding.ProjectID))
}

func backupNodeJSON(path string, raw []byte, version int) error {
	digest := sha256.Sum256(raw)
	backup := fmt.Sprintf("%s.v%d.%x.bak", path, version, digest)
	file, err := os.OpenFile(backup, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if errors.Is(err, os.ErrExist) {
		info, err := os.Lstat(backup)
		if err != nil || !info.Mode().IsRegular() || info.Mode()&os.ModeSymlink != 0 {
			return errors.New("state backup path is not a private regular file")
		}
		if err := checkPrivateFile(backup, info); err != nil {
			return err
		}
		previous, err := os.ReadFile(backup)
		if err != nil || !bytes.Equal(previous, raw) {
			return errors.New("existing state backup does not match the source state; verify the original and move the incomplete backup aside before retrying")
		}
		return nil
	}
	if err != nil {
		return err
	}
	if err = protectPrivateFile(backup); err == nil {
		_, err = file.Write(raw)
	}
	if err == nil {
		err = file.Sync()
	}
	return errors.Join(err, file.Close())
}

// Roll back only the affected entry. Copying the entire command ledger
// under the store lock on each write would penalize every session.
func storeEntryLocked[T any](s *Store, entries map[string]T, id string, value T, keep bool) error {
	before, existed := entries[id]
	if keep {
		entries[id] = value
	} else {
		delete(entries, id)
	}
	if err := s.saveLocked(); err != nil {
		if existed {
			entries[id] = before
		} else {
			delete(entries, id)
		}
		return err
	}
	return nil
}

func (s *Store) SetActive(id string, active bool) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	return storeEntryLocked(s, s.data.ActiveSessions, id, true, active)
}
func (s *Store) SaveCapabilities(id, hash string, caps Capabilities) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	return storeEntryLocked(s, s.data.Profiles, id, SavedCapabilities{hash, caps}, true)
}
func (s *Store) KnownCapabilities(id, hash string) (Capabilities, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	saved, ok := s.data.Profiles[id]
	return saved.Capabilities, ok && saved.Fingerprint == hash
}
func (s *Store) Close() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	var err error
	if s.db != nil {
		err = s.db.Close()
		s.db = nil
	}
	if s.lease != nil {
		err = errors.Join(err, s.lease.Close())
		s.lease = nil
	}
	return err
}

func (s *Store) saveLocked() error {
	return s.commitLocked(stateChange{metadata: true})
}

func (s *Store) Credentials() (string, string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.data.MachineID, s.data.NodeToken
}
func (s *Store) confirmedInstance() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.data.ConfirmedInstance
}

func (s *Store) confirmInstance(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.data.ConfirmedInstance == id {
		return nil
	}
	previous := s.data.ConfirmedInstance
	s.data.ConfirmedInstance = id
	if err := s.saveLocked(); err != nil {
		s.data.ConfirmedInstance = previous
		return err
	}
	return nil
}

func (s *Store) Enroll(id, token string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	oldID, oldToken := s.data.MachineID, s.data.NodeToken
	s.data.MachineID = id
	s.data.NodeToken = token
	if err := s.saveLocked(); err != nil {
		s.data.MachineID, s.data.NodeToken = oldID, oldToken
		return err
	}
	return nil
}

const (
	outboxLimit = 10000
	// Startup may also settle pending commands and interrupted sessions.
	recoveryOutboxLimit = 2 * outboxLimit
)

func (s *Store) outboxFull() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.data.Outbox) >= outboxLimit
}

func (s *Store) appendLocked(path string, body any) error {
	return s.appendWithLimitLocked(outboxLimit, path, body)
}

func (s *Store) appendWithLimitLocked(limit int, path string, body any) error {
	if len(s.data.Outbox) >= limit {
		return errors.New("durable outbox is full; restore controller connectivity")
	}
	raw, err := json.Marshal(body)
	if err != nil {
		return err
	}
	if len(raw) > 1<<20 {
		return errors.New("outgoing event/result exceeds controller 1 MiB limit")
	}
	s.data.Outbox = append(s.data.Outbox, Outgoing{path, raw})
	return nil
}
func (s *Store) Queue(path string, body any) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.queueLocked(path, body)
}

func (s *Store) queueLocked(path string, body any) error {
	previous := s.data.Outbox
	if err := s.appendLocked(path, body); err != nil {
		return err
	}
	if err := s.commitLocked(stateChange{appends: 1}); err != nil {
		s.data.Outbox[len(previous)] = Outgoing{}
		s.data.Outbox = previous
		return err
	}
	return nil
}
func (s *Store) First() (Outgoing, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(s.data.Outbox) == 0 {
		return Outgoing{}, false
	}
	return s.data.Outbox[0], true
}

type outboxDelivery struct {
	path   string
	body   json.RawMessage
	prefix []Outgoing
}

// Only the existing contiguous durable head is batched. Control results and
// another session remain FIFO barriers; no event waits in memory to fill a batch.
func (s *Store) nextDelivery() (outboxDelivery, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(s.data.Outbox) == 0 {
		return outboxDelivery{}, false
	}
	copyItem := func(item Outgoing) Outgoing {
		return Outgoing{item.Path, append(json.RawMessage(nil), item.Body...)}
	}
	head := s.data.Outbox[0]
	delivery := outboxDelivery{path: head.Path, body: append(json.RawMessage(nil), head.Body...), prefix: []Outgoing{copyItem(head)}}
	parts, ok := deliveryEvents(head, s.data.MachineID)
	if !ok || len(head.Body) > 1<<20 || legacyCatalogOnly(head) {
		return delivery, true
	}
	const prefix = `{"events":[`
	const suffix = `]}`
	size := len(prefix) + len(suffix) + len(parts) - 1
	for _, part := range parts {
		size += len(part)
	}
	for _, item := range s.data.Outbox[1:] {
		if item.Path != head.Path || legacyCatalogOnly(item) {
			break
		}
		more, valid := deliveryEvents(item, s.data.MachineID)
		if !valid || len(parts)+len(more) > 128 {
			break
		}
		added := len(more)
		for _, part := range more {
			added += len(part)
		}
		if size+added > 1<<20 {
			break
		}
		size += added
		parts = append(parts, more...)
		delivery.prefix = append(delivery.prefix, copyItem(item))
	}
	if len(delivery.prefix) > 1 {
		body := bytes.NewBuffer(make([]byte, 0, size))
		body.WriteString(prefix)
		for i, part := range parts {
			if i > 0 {
				body.WriteByte(',')
			}
			body.Write(part)
		}
		body.WriteString(suffix)
		delivery.body = body.Bytes()
	}
	return delivery, true
}

func deliveryEvents(item Outgoing, machineID string) ([]json.RawMessage, bool) {
	path := strings.Split(item.Path, "/")
	if len(path) != 6 || path[1] != "machines" || path[2] != machineID || path[3] != "sessions" || !safeID.MatchString(path[4]) || path[5] != "events" {
		return nil, false
	}
	// Reject unknown or repeated envelope keys from batching, but retain the
	// original single-item request. Raw native data must not round-trip via float64.
	d := json.NewDecoder(bytes.NewReader(item.Body))
	if token, err := d.Token(); err != nil || token != json.Delim('{') {
		return nil, false
	}
	if token, err := d.Token(); err != nil || token != "events" {
		return nil, false
	}
	var events []json.RawMessage
	if err := d.Decode(&events); err != nil || len(events) == 0 || len(events) > 128 || d.More() {
		return nil, false
	}
	if token, err := d.Token(); err != nil || token != json.Delim('}') || d.Decode(new(any)) != io.EOF {
		return nil, false
	}
	for _, event := range events {
		if raw := bytes.TrimSpace(event); len(raw) == 0 || raw[0] != '{' {
			return nil, false
		}
	}
	return events, true
}

func (s *Store) commandResultDelivered(command Command) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	record, _, err := s.commandLocked(command.ID)
	if err != nil {
		slog.Error("could not check delivered command result", "err", err)
		return false
	}
	if !record.Complete {
		return false
	}
	path := "/machines/" + command.MachineID + "/commands/" + command.ID + "/result"
	for _, item := range s.data.Outbox {
		if item.Path == path {
			return false
		}
	}
	return true
}

func (s *Store) hasPendingDelivery(path string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, item := range s.data.Outbox {
		if item.Path == path {
			return true
		}
	}
	return false
}

func (s *Store) acknowledgeDelivery(delivery outboxDelivery) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.acknowledgeLocked(delivery)
}

func (s *Store) acknowledgeLocked(delivery outboxDelivery) error {
	if len(delivery.prefix) == 0 || len(s.data.Outbox) < len(delivery.prefix) {
		return errors.New("durable outbox prefix changed before acknowledgement; entries retained")
	}
	for i, expected := range delivery.prefix {
		actual := s.data.Outbox[i]
		if actual.Path != expected.Path || !bytes.Equal(actual.Body, expected.Body) {
			return errors.New("durable outbox prefix changed before acknowledgement; entries retained")
		}
	}
	change := stateChange{remove: len(delivery.prefix)}
	next := s.data.Outbox[change.remove:]
	parts := strings.Split(delivery.path, "/")
	if change.remove == 1 && len(parts) == 6 && parts[3] == "commands" && parts[5] == "result" {
		id := parts[4]
		if cmd, exists := s.data.Commands[id]; exists && cmd.Complete {
			if cmd.InspectionAt > 0 {
				change.forget = s.expiredInspectionsLocked(next)
			} else {
				change.archive = id
			}
		}
	}
	if err := s.commitLocked(change); err != nil {
		return err
	}
	clear(s.data.Outbox[:change.remove])
	s.data.Outbox = next
	for _, id := range change.forget {
		delete(s.data.Commands, id)
	}
	if change.archive != "" && s.db != nil {
		delete(s.data.Commands, change.archive)
	}
	return nil
}

func (s *Store) Acknowledge() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(s.data.Outbox) == 0 {
		return errors.New("outbox acknowledgement without pending item")
	}
	return s.acknowledgeLocked(outboxDelivery{path: s.data.Outbox[0].Path, prefix: s.data.Outbox[:1]})
}

const inspectionCacheBytes = 16 << 20

// Read-only inspections may be repeated after cache expiry. Mutating command
// deduplication and results still awaiting delivery must never be evicted.
func (s *Store) expiredInspectionsLocked(outbox []Outgoing) []string {
	pending := make(map[string]bool, len(outbox))
	for _, item := range outbox {
		pending[item.Path] = true
	}
	type candidate struct {
		id string
		at int64
	}
	completed := []candidate{}
	cachedBytes := 0
	for id, record := range s.data.Commands {
		if record.InspectionAt > 0 && record.Complete && !pending["/machines/"+s.data.MachineID+"/commands/"+id+"/result"] {
			completed = append(completed, candidate{id, record.InspectionAt})
			cachedBytes += record.inspectionBytes
		}
	}
	if len(completed) <= 256 && cachedBytes <= inspectionCacheBytes {
		return nil
	}
	sort.Slice(completed, func(i, j int) bool {
		if completed[i].at == completed[j].at {
			return completed[i].id < completed[j].id
		}
		return completed[i].at < completed[j].at
	})
	var expired []string
	for _, value := range completed {
		if len(completed)-len(expired) <= 256 && cachedBytes <= inspectionCacheBytes {
			break
		}
		cachedBytes -= s.data.Commands[value.id].inspectionBytes
		expired = append(expired, value.id)
	}
	return expired
}
func (s *Store) Begin(c Command, fingerprint string) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	old, exists, err := s.commandLocked(c.ID)
	if err != nil {
		return false, err
	}
	if exists {
		if old.Fingerprint != fingerprint {
			return false, errors.New("redelivered command ID has a different body")
		}
		if old.Complete {
			path := "/machines/" + c.MachineID + "/commands/" + c.ID + "/result"
			for _, item := range s.data.Outbox {
				if item.Path == path {
					return false, nil
				}
			}
			return false, s.queueLocked(path, old.Result)
		}
		return false, nil
	}
	record := CommandRecord{Fingerprint: fingerprint}
	if c.Type == "workspace_files" || c.Type == "fetch_attachment" || c.Type == "workspace_diff" || c.Type == "workspace_probe" || c.Type == "git_diff" || c.Type == "inspect" || c.Type == "inspect_cancel" || c.Type == "harness_sync" && (stringValue(c.Payload, "action") == "targets" || stringValue(c.Payload, "action") == "preview") {
		record.InspectionAt = time.Now().UnixNano()
	}
	s.data.Commands[c.ID] = record
	if err := s.commitLocked(stateChange{commands: []string{c.ID}}); err != nil {
		delete(s.data.Commands, c.ID)
		return false, err
	}
	return true, nil
}
func (s *Store) Complete(c Command, result map[string]any) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.completeLocked(c, result, false)
}

func (s *Store) completeLocked(c Command, result map[string]any, settings bool) error {
	record, ok := s.data.Commands[c.ID]
	if !ok || record.Complete {
		return errors.New("unregistered command completion")
	}
	previous := record
	outbox := s.data.Outbox
	if err := s.appendLocked("/machines/"+c.MachineID+"/commands/"+c.ID+"/result", result); err != nil {
		return err
	}
	record.Complete, record.Result = true, result
	if record.InspectionAt > 0 {
		record.inspectionBytes = len(s.data.Outbox[len(outbox)].Body)
	}
	s.data.Commands[c.ID] = record
	if err := s.commitLocked(stateChange{commands: []string{c.ID}, appends: 1, metadata: settings}); err != nil {
		s.data.Commands[c.ID] = previous
		s.data.Outbox[len(outbox)] = Outgoing{}
		s.data.Outbox = outbox
		return err
	}
	return nil
}
