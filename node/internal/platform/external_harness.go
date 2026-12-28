package platform

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"
)

// Only the device owner can register trusted code. The Controller can choose
// an advertised ID, never its executable, arguments or native directories.
type harnessManifest struct {
	Account               *externalAccountSpec `json:"account,omitempty"`
	SchemaVersion         int                  `json:"schemaVersion"`
	ID                    string               `json:"id"`
	Version               string               `json:"version"`
	Name                  string               `json:"name"`
	Protocol              string               `json:"protocol"`
	Command               string               `json:"command,omitempty"`
	Adapter               string               `json:"adapter,omitempty"`
	Args                  []string             `json:"args,omitempty"`
	StartupTimeoutSeconds int                  `json:"startupTimeoutSeconds,omitempty"`
	DisableResume         bool                 `json:"disableResume,omitempty"`
	SkillDir              string               `json:"skillDir,omitempty"`
}

type externalHarness struct {
	account                                *accountPlugin
	version, digest, skillDir, fingerprint string
	disableResume                          bool
}

type installedHarness struct {
	AccountApproved bool            `json:"accountApproved,omitempty"`
	Manifest        harnessManifest `json:"manifest"`
	Digest          string          `json:"sha256,omitempty"`
}
type harnessInstallation struct {
	Current  installedHarness  `json:"current"`
	Previous *installedHarness `json:"previous,omitempty"`
}

var externalHarnessID = regexp.MustCompile(`^[a-z][a-z0-9_-]{0,47}$`)
var harnessExecutableName = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.+-]{0,127}$`)

func decodeHarnessJSON(raw []byte, value any) error {
	if !utf8.Valid(raw) || syncUniqueJSON(raw) != nil {
		return errors.New("expected one UTF-8 JSON object without duplicate keys")
	}
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	return decoder.Decode(value)
}

func (m harnessManifest) validate() error {
	if m.SchemaVersion != 1 || m.Protocol != "acp" {
		return errors.New("expected schemaVersion 1 and protocol acp")
	}
	if !externalHarnessID.MatchString(m.ID) || pluginByID(m.ID) != nil || !filepath.IsLocal(m.ID) {
		return errors.New("plugin id must be a non-reserved lowercase identifier of up to 48 characters")
	}
	if !safeID.MatchString(m.Version) || len(m.Version) > 64 || strings.TrimSpace(m.Name) == "" || len(m.Name) > 128 || strings.ContainsFunc(m.Name, unicode.IsControl) {
		return errors.New("invalid plugin version or display name")
	}
	if (m.Command == "") == (m.Adapter == "") {
		return errors.New("choose exactly one installed command or packaged adapter")
	}
	if m.Command != "" && !filepath.IsAbs(m.Command) && (!harnessExecutableName.MatchString(m.Command) || !filepath.IsLocal(m.Command)) {
		return errors.New("command must be an executable name or an absolute local path")
	}
	if strings.ContainsFunc(m.Command, unicode.IsControl) || strings.HasPrefix(m.Command, `\\`) || strings.HasPrefix(m.Command, "//") {
		return errors.New("invalid local command path")
	}
	if m.Adapter != "" && (!harnessExecutableName.MatchString(m.Adapter) || !filepath.IsLocal(m.Adapter) ||
		runtime.GOOS == "windows" && !strings.EqualFold(filepath.Ext(m.Adapter), ".exe")) {
		return errors.New("adapter must be a single executable filename beside the manifest (.exe on Windows)")
	}
	if len(m.Args) > 64 {
		return errors.New("plugin requires too many arguments")
	}
	for _, arg := range m.Args {
		if len(arg) > 4096 || strings.ContainsAny(arg, "\r\n\x00") {
			return errors.New("invalid plugin argument")
		}
	}
	if m.Account != nil {
		if err := m.Account.validate(m); err != nil {
			return err
		}
	}
	if m.SkillDir != "" && (!strings.HasPrefix(m.SkillDir, "~/") || !validExternalSkillDir(m.ID, strings.TrimPrefix(m.SkillDir, "~/"))) {
		return errors.New("skillDir must be ~/.<plugin-id>/skills or ~/.config/<plugin-id>/skills")
	}
	_, err := (HarnessConfig{StartupTimeoutSeconds: m.StartupTimeoutSeconds}).startupTimeout()
	return err
}

func (p installedHarness) profile(dir string) (HarnessConfig, error) {
	m := p.Manifest
	if err := m.validate(); err != nil {
		return HarnessConfig{}, err
	}
	command := m.Command
	if m.Adapter != "" {
		if !hexSHA256Pattern.MatchString(p.Digest) {
			return HarnessConfig{}, errors.New("missing adapter digest")
		}
		command = filepath.Join(dir, "bin", p.Digest, m.Adapter)
	} else if p.Digest != "" {
		return HarnessConfig{}, errors.New("unexpected digest for installed command")
	}
	profile := HarnessConfig{ID: m.ID, Name: m.Name, Protocol: m.Protocol, Command: command, Args: slices.Clone(m.Args), StartupTimeoutSeconds: m.StartupTimeoutSeconds, external: &externalHarness{
		version: m.Version, digest: p.Digest, disableResume: m.DisableResume, skillDir: strings.TrimPrefix(m.SkillDir, "~/"),
	}}
	if p.AccountApproved != (m.Account != nil) {
		return HarnessConfig{}, errors.New("account access requires local approval with --allow-account")
	}
	if m.Account != nil {
		profile.external.account = p.accountPlugin()
	}
	profile.external.fingerprint = profileFingerprint(profile)
	return profile, nil
}

func verifyHarnessAdapter(profile HarnessConfig) error {
	if profile.external == nil || profile.external.digest == "" {
		return nil
	}
	if err := syncCheckPath(profile.Command); err != nil {
		return err
	}
	info, err := os.Lstat(profile.Command)
	if err != nil || !info.Mode().IsRegular() || checkPrivateFile(profile.Command, info) != nil {
		return errors.New("package adapter missing or not private; reinstall the plugin")
	}
	digest, err := updateBinaryHash(profile.Command)
	if err != nil || digest != profile.external.digest {
		return errors.New("package adapter content changed; reinstall from a trusted source")
	}
	return nil
}

func readHarnessInstallations(dir string) ([]harnessInstallation, string, error) {
	raw, hash, err := syncRead(filepath.Join(dir, "index.json"), true)
	if err != nil || hash == "absent" {
		return nil, hash, err
	}
	var list []harnessInstallation
	if err := decodeHarnessJSON(raw, &list); err != nil || list == nil || len(list) > 64 {
		return nil, hash, errors.New("invalid local harness plugin index")
	}
	return list, hash, nil
}

func installedProfiles(dir string, base []HarnessConfig, entries []harnessInstallation) ([]HarnessConfig, error) {
	if len(entries) > 0 && len(base)+len(entries) > 64 {
		return nil, errors.New("at most 64 total Harness profiles per device")
	}
	seen := map[string]bool{}
	for _, h := range base {
		seen[strings.ToLower(h.ID)] = true
	}
	result := make([]HarnessConfig, 0, len(entries))
	for _, slot := range entries {
		profile, err := slot.Current.profile(dir)
		if err != nil {
			return nil, fmt.Errorf("invalid harness plugin: %w", err)
		}
		if seen[profile.ID] {
			return nil, fmt.Errorf("harness id %q is already configured", profile.ID)
		}
		seen[profile.ID] = true
		if slot.Previous != nil {
			if _, err := slot.Previous.profile(dir); err != nil || slot.Previous.Manifest.ID != profile.ID {
				return nil, errors.New("invalid previous harness plugin version")
			}
		}
		result = append(result, profile)
	}
	return result, nil
}

func readHarnessManifest(path string) (installedHarness, error) {
	var p installedHarness
	raw, hash, err := syncRead(path, false)
	if err != nil {
		return p, err
	}
	if hash == "absent" {
		return p, os.ErrNotExist
	}
	if err = decodeHarnessJSON(raw, &p.Manifest); err != nil {
		return p, err
	}
	if err = p.Manifest.validate(); err != nil {
		return p, err
	}
	if len(p.Manifest.Args) == 0 {
		p.Manifest.Args = nil
	}
	if p.Manifest.Adapter != "" {
		src := filepath.Join(filepath.Dir(path), p.Manifest.Adapter)
		if err := syncCheckPath(src); err != nil {
			return p, err
		}
		p.Digest, err = updateBinaryHash(src)
	}
	return p, err
}

// Some ACP servers support loadSession only in the original process. ForkSelf
// resumes in a new process, so a plugin may narrow that advertised capability.
func (p HarnessConfig) acpResumeDisabled() bool {
	return p.external != nil && p.external.disableResume
}

// Publish immutable files before atomically activating a new manifest. An
// existing session can continue running the previous executable on Windows.
func installHarnessAdapter(src string, profile HarnessConfig) error {
	if profile.external.digest == "" {
		return nil
	}
	dst := profile.Command
	if err := syncCheckPath(dst); err != nil {
		return err
	}
	if _, err := os.Lstat(dst); err == nil {
		return verifyHarnessAdapter(profile)
	} else if !os.IsNotExist(err) {
		return err
	}
	folder := filepath.Dir(dst)
	if err := os.MkdirAll(folder, 0700); err != nil {
		return err
	}
	if err := syncCheckPath(folder); err != nil {
		return err
	}
	input, err := os.Open(src)
	if err != nil {
		return err
	}
	defer input.Close()
	f, err := os.CreateTemp(folder, ".adapter-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	if err = protectPrivateFile(f.Name()); err == nil {
		_, err = io.Copy(f, io.LimitReader(input, maxNodeUpdateSize+1))
	}
	if err == nil && runtime.GOOS != "windows" {
		err = f.Chmod(0700)
	}
	if err == nil {
		err = f.Sync()
	}
	if closeErr := f.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	staged := profile
	staged.Command = f.Name()
	if err = verifyHarnessAdapter(staged); err != nil {
		return err
	}
	if err = os.Rename(f.Name(), dst); err != nil {
		return err
	}
	return syncDirectory(folder)
}
