package platform

import (
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
)

// Each plugin can add a bounded search location, a package lookup, or a
// missing-dependency diagnostic. Explicit paths and ErrDot never fall through.
type harnessDiscovery struct {
	windowsLocalBin string
	fallback        func(string) (string, error)
	diagnoseMissing func(bool) string
}

func Discover(configs []HarnessConfig) []Harness {
	return discoverProfiles(configs, true)
}

func discoverProfiles(configs []HarnessConfig, automatic bool) []Harness {
	result := make([]Harness, 0, len(configs))
	for _, profile := range configs {
		h := Harness{ID: profile.ID, Name: profile.Name, Protocol: profile.Protocol}
		protocol, ok := lookupHarnessProtocol(profile.Protocol)
		probe := discoveryFor(profile)
		if !ok {
			h.Reason = "Unsupported Harness protocol."
		} else if _, err := probe.resolve(profile.Command, automatic); err != nil {
			h.Reason = "Executable not found; install and sign in locally, then configure its executable path."
			if probe.diagnoseMissing != nil {
				if reason := probe.diagnoseMissing(automatic); reason != "" {
					h.Reason = reason
				}
			}
		} else {
			h.Available = true
			h.Reason = "Executable found; login/provider readiness is unverified until session startup."
			h.Capabilities = protocol.defaultCapabilities
		}
		result = append(result, h)
	}
	return result
}

func discoveryFor(profile HarnessConfig) harnessDiscovery {
	if plugin := pluginForCommand(profile); plugin != nil {
		return plugin.discovery
	}
	return harnessDiscovery{}
}

func resolveHarnessExecutable(profile HarnessConfig, automatic bool) (string, error) {
	return discoveryFor(profile).resolve(profile.Command, automatic)
}

func resolveExecutable(command string, automatic bool) (string, error) {
	return harnessDiscovery{}.resolve(command, automatic)
}

// Installation discovery only checks bounded executable locations. It never
// runs a CLI, reads provider credentials, or traverses workspace contents.
func (probe harnessDiscovery) resolve(command string, automatic bool) (string, error) {
	path, err := exec.LookPath(command)
	if err == nil {
		return filepath.Abs(path)
	}
	if !automatic || filepath.Base(command) != command || errors.Is(err, exec.ErrDot) {
		return "", err
	}
	for _, directory := range probe.directories() {
		if path, found := exec.LookPath(filepath.Join(directory, command)); found == nil {
			return filepath.Abs(path)
		}
	}
	if probe.fallback != nil {
		if path, lookupErr := probe.fallback(command); !errors.Is(lookupErr, exec.ErrNotFound) {
			return path, lookupErr
		}
	}
	return "", err
}

func (probe harnessDiscovery) directories() []string {
	home, _ := os.UserHomeDir()
	directories := []string{}
	add := func(base string, parts ...string) {
		if base != "" {
			directories = append(directories, filepath.Join(append([]string{base}, parts...)...))
		}
	}
	add(home, ".local", "bin")
	add(home, ".bun", "bin")
	add(home, ".cargo", "bin")
	if runtime.GOOS == "windows" {
		add(os.Getenv("APPDATA"), "npm")
		if probe.windowsLocalBin != "" {
			add(os.Getenv("LOCALAPPDATA"), filepath.FromSlash(probe.windowsLocalBin))
		}
		add(os.Getenv("LOCALAPPDATA"), "Microsoft", "WinGet", "Links")
		add(home, "scoop", "shims")
		add(os.Getenv("NVM_SYMLINK"))
		for _, directory := range versionDirectories(os.Getenv("NVM_HOME")) {
			add(directory)
		}
	} else {
		add(home, ".npm-global", "bin")
		for _, directory := range []string{"/usr/local/bin", "/usr/bin", "/bin"} {
			add(directory)
		}
		nvm := os.Getenv("NVM_DIR")
		if nvm == "" && home != "" {
			nvm = filepath.Join(home, ".nvm")
		}
		if nvm != "" {
			for _, directory := range versionDirectories(filepath.Join(nvm, "versions", "node")) {
				add(directory, "bin")
			}
		}
	}
	seen := map[string]bool{}
	result := make([]string, 0, len(directories))
	for _, directory := range directories {
		key := filepath.Clean(directory)
		if runtime.GOOS == "windows" {
			key = strings.ToLower(key)
		}
		if filepath.IsAbs(directory) && !seen[key] {
			seen[key] = true
			result = append(result, directory)
		}
	}
	return result
}

func versionDirectories(root string) []string {
	if root == "" || !filepath.IsAbs(root) {
		return nil
	}
	directory, err := os.Open(root)
	if err != nil {
		return nil
	}
	defer directory.Close()
	// A fixed-depth, fixed-count scan avoids slow or adversarial installation trees.
	entries, _ := directory.ReadDir(64)
	versions := []string{}
	for _, entry := range entries {
		if entry.IsDir() && len(entry.Name()) < 64 && strings.HasPrefix(entry.Name(), "v") {
			versions = append(versions, filepath.Join(root, entry.Name()))
		}
	}
	sort.Sort(sort.Reverse(sort.StringSlice(versions)))
	if len(versions) > 32 {
		versions = versions[:32]
	}
	return versions
}

func mergeHarnessProfiles(explicit []HarnessConfig, automatic bool) []HarnessConfig {
	result := append([]HarnessConfig(nil), explicit...)
	if !automatic {
		return result
	}
	seen := map[string]bool{}
	for _, profile := range explicit {
		seen[profile.ID] = true
	}
	for _, profile := range Presets() {
		if !seen[profile.ID] {
			result = append(result, profile)
		}
	}
	return result
}
