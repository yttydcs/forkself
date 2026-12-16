package platform

import (
	_ "embed"
	"errors"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

//go:embed forkself_skill.md
var builtinForkSelfSkill string

func prepareAIB(statePath string) (string, error) {
	dir := statePath + ".bin"
	if err := syncCheckPath(dir); err != nil {
		return "", err
	}
	if err := os.MkdirAll(dir, 0700); err != nil {
		return "", err
	}
	executable, err := os.Executable()
	if err != nil {
		return "", err
	}
	primary, err := installCLI(dir, executable, "forkself")
	if err != nil {
		return "", err
	}
	// Keep installed skills and scripts from previous releases working.
	if _, err := installCLI(dir, primary, "aib"); err != nil {
		return "", err
	}
	return primary, nil
}

func installCLI(dir, executable, name string) (string, error) {
	if runtime.GOOS == "windows" {
		name += ".exe"
	}
	target := filepath.Join(dir, name)
	if err := syncCheckPath(target); err != nil {
		return "", err
	}
	if existing, err := os.Stat(target); err == nil {
		source, err := os.Stat(executable)
		if err == nil && os.SameFile(source, existing) {
			return target, nil
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return "", err
	} else if runtime.GOOS != "windows" || filepath.Dir(executable) == dir {
		// Windows keeps the running Node locked. Only link its private CLI copy.
		if err := os.Link(executable, target); err == nil {
			return target, nil
		}
	}
	source, err := os.Open(executable)
	if err != nil {
		return "", err
	}
	defer source.Close()
	tmp, err := os.CreateTemp(dir, ".forkself-*")
	if err != nil {
		return "", err
	}
	defer os.Remove(tmp.Name())
	_, copyErr := io.Copy(tmp, source)
	err = errors.Join(copyErr, tmp.Chmod(0700), tmp.Close())
	if err != nil {
		return "", err
	}
	if err := os.Rename(tmp.Name(), target); err != nil {
		return "", err
	}
	return target, nil
}
func (r *Runtime) runtimeProfile(profile HarnessConfig, c Command) (HarnessConfig, error) {
	caseID, err := commandCaseID(c)
	if err != nil {
		return profile, err
	}
	endpoint, token := stringValue(c.Payload, "runtimeEndpoint"), stringValue(c.Payload, "sessionToken")
	if endpoint == "" && token == "" {
		if caseID != "" {
			return profile, errors.New("case runtime requires a Controller endpoint and session token")
		}
		return profile, nil
	}
	u, err := url.Parse(endpoint)
	if err != nil || u.Host == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || u.Path != "" && u.Path != "/" || u.Scheme != "https" && u.Scheme != "http" || len(token) != 38 || !strings.HasPrefix(token, "asess_") {
		return profile, errors.New("invalid session runtime endpoint or token")
	}
	profile.runtimeEnv = map[string]string{
		"AIB_RUNTIME_ENDPOINT": strings.TrimRight(endpoint, "/"),
		"AIB_SESSION_TOKEN":    token,
		"AIB_CLI_PATH":         r.aibPath,
		"AIB_SESSION_ID":       c.SessionID,
		"AIB_PROJECT_ID":       stringValue(c.Payload, "projectId"),
	}
	if caseID != "" {
		profile.runtimeEnv["AIB_CASE_ID"] = caseID
	}
	if r.store != nil {
		profile.runtimeEnv["AIB_SKILL_CACHE_DIR"] = cloudSkillStoragePath(r.store.path)
	}
	if r.aibPath != "" {
		profile.runtimeEnv["PATH"] = filepath.Dir(r.aibPath) + string(os.PathListSeparator) + os.Getenv("PATH")
	}
	return profile, nil
}
func builtinSkillPath(harness string) (string, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return "", err
	}
	var root string
	switch harness {
	case "codex":
		root = filepath.Join(home, ".agents", "skills")
	case "antigravity":
		root = filepath.Join(home, ".gemini", "config", "skills")
	case "pi":
		root = os.Getenv("PI_CODING_AGENT_DIR")
		if root == "" {
			root = filepath.Join(home, ".pi", "agent")
		}
		root = filepath.Join(syncExpandHome(root, home), "skills")
	default:
		return "", nil
	}
	return filepath.Join(root, "forkself", "SKILL.md"), nil
}
func (r *Runtime) provisionBuiltinSkill(harness string) error {
	p, err := builtinSkillPath(harness)
	if err != nil || p == "" {
		return err
	}
	return r.store.provisionBuiltinSkill(p)
}

// Never retire an untracked skill or a directory containing user additions.
// Persisting a path alone is insufficient proof that we still manage its content.
func (s *Store) retireManagedSkill(root, name string) error {
	dir := filepath.Join(root, name)
	path := filepath.Join(dir, "SKILL.md")
	expected := s.data.BuiltinSkillHashes[path]
	if expected == "" {
		return nil
	}
	_, hash, err := syncRead(path, false)
	if err != nil {
		return err
	}
	if hash == "absent" {
		delete(s.data.BuiltinSkillHashes, path)
		return nil
	}
	if hash != expected {
		return nil
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		return err
	}
	if len(entries) != 1 || entries[0].Name() != "SKILL.md" {
		return nil
	}
	if err := os.Remove(path); err != nil {
		return err
	}
	delete(s.data.BuiltinSkillHashes, path)
	return os.Remove(dir)
}

func (s *Store) provisionBuiltinSkill(path string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := syncCheckPath(path); err != nil {
		return err
	}
	old, err := os.ReadFile(path)
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	hash := syncHash([]byte(builtinForkSelfSkill))
	if err == nil && syncHash(old) != hash && syncHash(old) != s.data.BuiltinSkillHashes[path] {
		return nil
	}
	if err != nil || syncHash(old) != hash {
		if err := syncAtomic(path, []byte(builtinForkSelfSkill)); err != nil {
			return err
		}
	}
	// The replacement is in place before older managed installs can be retired.
	before := len(s.data.BuiltinSkillHashes)
	for _, name := range []string{"ai-builder", "ai-builder-memory"} {
		if err := s.retireManagedSkill(filepath.Dir(filepath.Dir(path)), name); err != nil {
			return err
		}
	}
	if before == len(s.data.BuiltinSkillHashes) && s.data.BuiltinSkillHashes[path] == hash {
		return nil
	}
	if s.data.BuiltinSkillHashes == nil {
		s.data.BuiltinSkillHashes = map[string]string{}
	}
	s.data.BuiltinSkillHashes[path] = hash
	return s.saveLocked()
}
