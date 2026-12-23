package platform

import (
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"runtime"
)

type nodeUpdateMarker struct {
	Version  string `json:"version"`
	Target   string `json:"target"`
	Previous string `json:"previous"`
	Service  string `json:"service"`
}

type nodeUpdateTrial struct {
	exe    string
	state  string
	marker nodeUpdateMarker
}

func updateServiceID(config, state string) string {
	return fmt.Sprintf("%x", sha256.Sum256([]byte(config+"\x00"+state)))
}

func updateBinaryHash(path string) (string, error) {
	info, err := os.Lstat(path)
	if err != nil {
		return "", err
	}
	if !info.Mode().IsRegular() || info.Size() <= 0 || info.Size() > maxNodeUpdateSize {
		return "", errors.New("invalid Node executable file")
	}
	f, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer f.Close()
	h := sha256.New()
	n, err := io.Copy(h, io.LimitReader(f, maxNodeUpdateSize+1))
	if err != nil {
		return "", err
	}
	if n != info.Size() {
		return "", errors.New("Node executable changed during hashing")
	}
	return fmt.Sprintf("%x", h.Sum(nil)), nil
}

func updateBackupPath(exe string) string {
	if runtime.GOOS == "windows" {
		return exe + ".old"
	}
	return exe + ".bak"
}

// A sidecar is required because configuration and private state may themselves
// fail to load. Its contents never choose any installation or backup path.
func installNodeCandidate(exe, tmp string, update selfUpdatePayload) error {
	current, err := updateBinaryHash(exe)
	if err != nil {
		return err
	}
	marker := nodeUpdateMarker{Version: update.version, Target: update.checksum, Previous: current, Service: updateServiceID(ConfigEnv("FORKSELF_NODE_CONFIG"), ConfigEnv("FORKSELF_NODE_STATE"))}
	raw, err := json.Marshal(marker)
	if err != nil {
		return err
	}
	markerPath := exe + ".update.pending"
	f, err := os.OpenFile(markerPath, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return fmt.Errorf("create pending Node update marker: %w", err)
	}
	if err = protectPrivateFile(markerPath); err == nil {
		_, err = f.Write(raw)
	}
	if err == nil {
		err = f.Sync()
	}
	if err = errors.Join(err, f.Close()); err == nil {
		err = replaceNodeExecutable(exe, tmp)
	}
	if err != nil {
		return errors.Join(err, os.Remove(markerPath))
	}
	return nil
}

func readUpdateMarker(exe string) (nodeUpdateMarker, error) {
	var marker nodeUpdateMarker
	path := exe + ".update.pending"
	info, err := os.Lstat(path)
	if err != nil {
		return marker, err
	}
	if !info.Mode().IsRegular() || info.Size() > 2048 {
		return marker, errors.New("invalid Node update marker")
	}
	if err = checkPrivateFile(path, info); err != nil {
		return marker, err
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return marker, err
	}
	if err = json.Unmarshal(raw, &marker); err != nil {
		return marker, err
	}
	if !validUpdateVersion(marker.Version) || !validFingerprint(marker.Target) || !validFingerprint(marker.Previous) || !validFingerprint(marker.Service) {
		return marker, errors.New("invalid pending Node update metadata")
	}
	return marker, nil
}

func pendingNodeUpdate(exe, version, config, state string) (*nodeUpdateTrial, error) {
	marker, err := readUpdateMarker(exe)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if marker.Service != updateServiceID(config, state) || marker.Version != version {
		return nil, errors.New("pending update does not match this Node service")
	}
	return &nodeUpdateTrial{exe: exe, state: state, marker: marker}, nil
}

// NewServiceRuntime restricts rollback to local initialization errors. An
// unavailable Controller is retried by the normal heartbeat loop.
func NewServiceRuntime(config, state string) (*Runtime, error) {
	exe, err := os.Executable()
	if err == nil {
		exe, err = evalNodeSymlinks(exe)
	}
	var trial *nodeUpdateTrial
	if err == nil {
		trial, err = pendingNodeUpdate(exe, BuildVersion, config, state)
	}
	if err != nil {
		slog.Warn("automatic Node rollback unavailable", "error", err)
	}
	cfg, err := LoadConfig(config)
	var node *Runtime
	if err == nil {
		node, err = NewRuntime(cfg, state)
	}
	if err != nil {
		if trial != nil {
			if recoveryErr := trial.settle(true); recoveryErr != nil {
				return nil, errors.Join(err, fmt.Errorf("Node initialization rollback failed: %w", recoveryErr))
			}
			return nil, fmt.Errorf("previous Node executable restored, restart the service: %w", err)
		}
		return nil, err
	}
	node.updateTrial = trial
	return node, nil
}

func (t *nodeUpdateTrial) settle(rollback bool) error {
	lock, err := lockState(t.exe + ".update.lock")
	if err != nil {
		return err
	}
	defer lock.Close()
	marker, err := readUpdateMarker(t.exe)
	if err != nil {
		return err
	}
	if marker != t.marker {
		return errors.New("pending Node update changed")
	}
	current, err := updateBinaryHash(t.exe)
	if err != nil {
		return err
	}
	if current != marker.Target {
		return errors.New("current Node does not match pending update")
	}
	if rollback {
		// A second launch failing to acquire state must not undo a running service.
		stateLease, err := lockState(t.state + ".lock")
		if err != nil {
			return err
		}
		defer stateLease.Close()
		backup := updateBackupPath(t.exe)
		prior, err := updateBinaryHash(backup)
		if err != nil {
			return err
		}
		if prior != marker.Previous {
			return errors.New("Node rollback binary checksum mismatch")
		}
		if runtime.GOOS == "windows" {
			// Windows cannot overwrite a mapped image. Move it aside first.
			failed := t.exe + ".update.failed"
			if err := removeNodeUpdateFile(failed); err != nil {
				return err
			}
			if err := os.Rename(t.exe, failed); err != nil {
				return err
			}
			if err := os.Rename(backup, t.exe); err != nil {
				return errors.Join(err, os.Rename(failed, t.exe))
			}
		} else if err := os.Rename(backup, t.exe); err != nil {
			return err
		}
	}
	return os.Remove(t.exe + ".update.pending")
}
