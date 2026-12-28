package platform

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
)

func harnessPluginDir(statePath string) string { return statePath + ".harness-plugins" }

// RunHarnessPlugin is a device-local administration command. Never expose it
// through the runtime relay or allow a manifest to select a storage location.
func RunHarnessPlugin(args []string, configPath, statePath string, out io.Writer) error {
	usage := errors.New("usage: forkself-node plugin check <manifest.json> / install <manifest.json> [--allow-account] / list / rollback <id> [--allow-account] / remove <id>")
	allowAccount := len(args) == 3 && (args[0] == "install" || args[0] == "rollback") && args[2] == "--allow-account"
	if allowAccount {
		args = args[:2]
	}
	if len(args) == 0 || (args[0] == "list" && len(args) != 1) || (args[0] != "list" && len(args) != 2) {
		return usage
	}
	action := args[0]
	var incoming installedHarness
	var path, id string
	switch action {
	case "check", "install":
		var err error
		path, err = filepath.Abs(args[1])
		if err != nil {
			return err
		}
		incoming, err = readHarnessManifest(path)
		if err != nil {
			return fmt.Errorf("read Harness plugin: %w", err)
		}
		id = incoming.Manifest.ID
		if action == "check" {
			return describeHarnessPlugin(out, incoming)
		}
	case "rollback", "remove":
		id = args[1]
	case "list":
	default:
		return usage
	}
	if missingRuntimeCredential() {
		return errors.New("manage Harness plugins locally outside a ForkSelf session or script")
	}
	if configPath == "" || !filepath.IsAbs(statePath) {
		return errors.New("use the Node's FORKSELF_NODE_CONFIG and absolute FORKSELF_NODE_STATE paths")
	}
	cfg, err := LoadConfig(configPath)
	if err != nil {
		return err
	}
	dir := harnessPluginDir(statePath)
	if action != "list" {
		lockPath := filepath.Join(dir, ".lock")
		if err = syncCheckPath(lockPath); err != nil {
			return err
		}
		if err = os.MkdirAll(dir, 0700); err != nil {
			return err
		}
		if err = protectPrivateDirectory(dir); err != nil {
			return err
		}
		lock, err := lockState(lockPath)
		if err != nil {
			return fmt.Errorf("lock Harness plugin index: %w", err)
		}
		defer lock.Close()
	}
	entries, _, err := readHarnessInstallations(dir)
	if err != nil {
		return err
	}
	if action == "list" {
		for _, e := range entries {
			if err := describeHarnessPlugin(out, e.Current); err != nil {
				return err
			}
		}
		return nil
	}
	idx := slices.IndexFunc(entries, func(e harnessInstallation) bool { return e.Current.Manifest.ID == id })
	if idx < 0 && action != "install" {
		return errors.New("no such local Harness plugin")
	}
	switch action {
	case "install":
		if incoming.Manifest.Account != nil && !allowAccount {
			return fmt.Errorf("account access to %s requires --allow-account, including any credentials already in that file", incoming.Manifest.Account.File)
		}
		if incoming.Manifest.Account == nil && allowAccount {
			return errors.New("plugin has no account capability, omit --allow-account")
		}
		incoming.AccountApproved = allowAccount
		if idx < 0 {
			entries = append(entries, harnessInstallation{Current: incoming})
			idx = len(entries) - 1
		} else if previous := entries[idx].Current; previous.Manifest.Version != incoming.Manifest.Version {
			entries[idx] = harnessInstallation{Current: incoming, Previous: &previous}
		} else if !reflect.DeepEqual(previous, incoming) {
			return errors.New("plugin contents changed; specify a new version")
		}
	case "rollback":
		if entries[idx].Previous == nil {
			return errors.New("no previous plugin version")
		}
		if entries[idx].Previous.Manifest.Account != nil && !allowAccount {
			return errors.New("rollback to a plugin with account access requires --allow-account")
		}
		previous := entries[idx].Current
		entries[idx] = harnessInstallation{Current: *entries[idx].Previous, Previous: &previous}
	case "remove":
		entries = slices.Delete(entries, idx, idx+1)
	}
	profiles, err := installedProfiles(dir, cfg.Harnesses, entries)
	if err != nil {
		return err
	}
	raw, err := json.Marshal(entries)
	if err != nil {
		return err
	}
	if len(raw) > resourceSyncMaxBytes {
		return errors.New("Harness plugin index exceeds 64 KiB")
	}
	if action == "install" {
		err = installHarnessAdapter(filepath.Join(filepath.Dir(path), incoming.Manifest.Adapter), profiles[idx])
	} else if action == "rollback" {
		err = verifyHarnessAdapter(profiles[idx])
	}
	if err != nil {
		return err
	}
	if err = syncAtomic(filepath.Join(dir, "index.json"), raw); err != nil {
		return err
	}
	if action == "remove" {
		_, err = fmt.Fprintln(out, "removed", id)
		return err
	}
	return describeHarnessPlugin(out, entries[idx].Current)
}

func describeHarnessPlugin(out io.Writer, p installedHarness) error {
	kind := "command"
	if p.Manifest.Adapter != "" {
		kind = "adapter sha256=" + p.Digest
	}
	if a := p.Manifest.Account; a != nil {
		kind += fmt.Sprintf(" account=%s file=%s provider=%s approved=%t", a.Mode, a.File, p.accountPlugin().vendor, p.AccountApproved)
	}
	_, err := fmt.Fprintln(out, p.Manifest.ID, p.Manifest.Version, kind, strings.TrimSpace(p.Manifest.Name))
	return err
}
