package platform

import (
	"context"
	"crypto/sha256"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func stagedTrial(t *testing.T, target []byte) *nodeUpdateTrial {
	t.Helper()
	dir := t.TempDir()
	state := filepath.Join(dir, "state")
	cfg := filepath.Join(dir, "config")
	t.Setenv("FORKSELF_NODE_CONFIG", cfg)
	t.Setenv("FORKSELF_NODE_STATE", state)
	exe := filepath.Join(dir, "node.exe")
	tmp := exe + ".update.tmp"
	for file, body := range map[string][]byte{exe: []byte("old"), tmp: target} {
		if err := os.WriteFile(file, body, 0700); err != nil {
			t.Fatal(err)
		}
	}
	update := selfUpdatePayload{version: "dev-trial", checksum: fmt.Sprintf("%x", sha256.Sum256(target))}
	if err := installNodeCandidate(exe, tmp, update); err != nil {
		t.Fatal(err)
	}
	trial, err := pendingNodeUpdate(exe, update.version, cfg, state)
	if err != nil || trial == nil {
		t.Fatal("installed version did not retain trial metadata", err)
	}
	return trial
}

func TestUpdateTrialServiceInitFailure(t *testing.T) {
	if os.Getenv("FORKSELF_TEST_OTA_CHILD") == "1" {
		BuildVersion = "dev-trial"
		_, err := NewServiceRuntime(ConfigEnv("FORKSELF_NODE_CONFIG"), ConfigEnv("FORKSELF_NODE_STATE"))
		if err == nil || !strings.Contains(err.Error(), "previous Node executable restored") {
			t.Fatalf("missing config should roll back this executable: %v", err)
		}
		return
	}
	current, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	body, err := os.ReadFile(current)
	if err != nil {
		t.Fatal(err)
	}
	trial := stagedTrial(t, body)
	ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
	defer cancel()
	child := exec.CommandContext(ctx, trial.exe, "-test.run=^TestUpdateTrialServiceInitFailure$")
	child.Env = append(os.Environ(), "FORKSELF_TEST_OTA_CHILD=1")
	if out, err := child.CombinedOutput(); err != nil {
		t.Fatalf("new Node failed test: %v %s", err, out)
	}
	previous, err := os.ReadFile(trial.exe)
	if err != nil || string(previous) != "old" {
		t.Fatal("previous binary not restored", err)
	}
	if _, err := os.Stat(trial.exe + ".update.pending"); !os.IsNotExist(err) {
		t.Fatal("stale pending marker", err)
	}
}

func TestUpdateTrialRejectsUnsafeRollback(t *testing.T) {
	for _, name := range []string{"missing marker", "corrupt marker", "wrong executable", "wrong backup", "running owner", "other config", "different version"} {
		t.Run(name, func(t *testing.T) {
			trial := stagedTrial(t, []byte("current"))
			path := trial.exe + ".update.pending"
			want := "current"
			var err error
			switch name {
			case "missing marker":
				if err := os.Remove(path); err != nil {
					t.Fatal(err)
				}
				unmarked, err := pendingNodeUpdate(trial.exe, trial.marker.Version, ConfigEnv("FORKSELF_NODE_CONFIG"), trial.state)
				if unmarked != nil || err != nil {
					t.Fatal("unmarked service must not roll back", err)
				}
			case "corrupt marker":
				err = os.WriteFile(path, []byte("{"), 0600)
			case "wrong executable":
				want = "different"
				err = os.WriteFile(trial.exe, []byte(want), 0700)
			case "wrong backup":
				err = os.WriteFile(updateBackupPath(trial.exe), []byte("different"), 0700)
			case "running owner":
				lock, err := lockState(trial.state + ".lock")
				if err != nil {
					t.Fatal(err)
				}
				defer lock.Close()
			case "other config", "different version":
				cfg, version := ConfigEnv("FORKSELF_NODE_CONFIG"), trial.marker.Version
				if name == "other config" {
					cfg += ".other"
				} else {
					version += "-other"
				}
				other, err := pendingNodeUpdate(trial.exe, version, cfg, trial.state)
				if err == nil || other != nil {
					t.Fatal("authorized unrelated launch")
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if err := trial.settle(true); err == nil {
				t.Fatal("unsafe rollback")
			}
			actual, err := os.ReadFile(trial.exe)
			if err != nil || string(actual) != want {
				t.Fatal("changed unrelated executable", err)
			}
		})
	}
}

func TestUpdateTrialFirstHealthyHeartbeatConfirms(t *testing.T) {
	trial := stagedTrial(t, []byte("candidate"))
	r, _ := reclaimRuntime(t, 1)
	var calls atomic.Int32
	ctx, cancel := context.WithTimeout(t.Context(), 6*time.Second)
	defer cancel()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		switch calls.Add(1) {
		case 1:
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		case 2:
			if _, err := os.Stat(trial.exe + ".update.pending"); err != nil {
				t.Error("temporary disconnect settled update", err)
			}
		default:
			cancel()
		}
		fmt.Fprint(w, `{"ok":true}`)
	}))
	defer server.Close()
	r.client = NewClient(server.URL, r.store)
	r.updateTrial = trial
	r.cfg.HeartbeatIntervalMS = 10
	r.heartbeatLoop(ctx)
	if calls.Load() < 3 || r.updateTrial != nil {
		t.Fatal("healthy heartbeat did not confirm installation")
	}
	if _, err := os.Stat(trial.exe + ".update.pending"); !os.IsNotExist(err) {
		t.Fatal("trial still pending", err)
	}
	if old, err := os.ReadFile(updateBackupPath(trial.exe)); err != nil || string(old) != "old" {
		t.Fatal("backup removed", err)
	}
	if err := trial.settle(true); err == nil {
		t.Fatal("confirmed version rolled back")
	}
}
