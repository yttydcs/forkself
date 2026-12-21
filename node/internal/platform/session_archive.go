package platform

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

const maxSessionArchive = 32 << 20
const maxNativeOnlyArchive = 64 << 20
const maxArchiveExtracted = 64 << 20
const maxArchiveNativeFile = maxArchiveExtracted
const maxArchiveFiles = 10000
const maxArchiveGitBundle = 20 << 20

type nativeArchiveMeta struct {
	Version  int    `json:"version"`
	Vendor   string `json:"vendor"`
	NativeID string `json:"nativeId"`
}
type workspaceArchiveMeta struct {
	HeadCommit string `json:"headCommit,omitempty"`
	Branch     string `json:"branch,omitempty"`
}
type archiveFile struct {
	data []byte
	mode os.FileMode
}
type archiveLimitWriter struct {
	out   *bytes.Buffer
	limit int
}

func (w archiveLimitWriter) Write(p []byte) (int, error) {
	if w.out.Len()+len(p) > w.limit {
		return 0, fmt.Errorf("compressed session archive exceeds %d bytes", w.limit)
	}
	return w.out.Write(p)
}
func nativeArchiveRoot(vendor string) (string, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return "", err
	}
	key, base, sub := "", "", "sessions"
	switch vendor {
	case "codex":
		key, base = "CODEX_HOME", filepath.Join(home, ".codex")
	case "pi":
		key, base = "PI_CODING_AGENT_DIR", filepath.Join(home, ".pi", "agent")
	case "claude":
		key, base, sub = "CLAUDE_CONFIG_DIR", filepath.Join(home, ".claude"), "projects"
	default:
		return "", nil
	}
	if value := os.Getenv(key); value != "" {
		base = value
	}
	if !filepath.IsAbs(base) {
		return "", errors.New("native archive directory must be absolute")
	}
	return filepath.Join(base, sub), nil
}
func archiveGitArgs(cwd string, args ...string) []string {
	clean := filepath.Clean(cwd)
	slash := filepath.ToSlash(clean)
	out := []string{"-c", "safe.directory=" + slash}
	if slash != clean {
		out = append(out, "-c", "safe.directory="+clean)
	}
	out = append(out, "-C", clean)
	return append(out, args...)
}
func archiveGit(ctx context.Context, cwd string, args ...string) ([]byte, error) {
	cmd := exec.CommandContext(ctx, "git", archiveGitArgs(cwd, args...)...)
	cmd.Env = gitEnvironment()
	var output bytes.Buffer
	cmd.Stdout = archiveLimitWriter{out: &output, limit: maxSessionArchive}
	var diagnostic bytes.Buffer
	cmd.Stderr = &diagnostic
	if err := cmd.Run(); err != nil {
		if msg := strings.TrimSpace(diagnostic.String()); msg != "" {
			return nil, fmt.Errorf("archive Git %s failed: %w (%s)", args[0], err, msg)
		}
		return nil, fmt.Errorf("archive Git %s failed: %w", args[0], err)
	}
	if output.Len() > maxSessionArchive {
		return nil, errors.New("Git archive data exceeds 32 MiB")
	}
	return output.Bytes(), nil
}
func packSessionArchive(ctx context.Context, cwd, vendor, nativeID string) ([]byte, error) {
	return packSessionArchiveMode(ctx, cwd, vendor, nativeID, "")
}

func packSessionArchiveMode(ctx context.Context, cwd, vendor, nativeID, mode string, roots ...string) ([]byte, error) {
	return (&archiveUsage{}).pack(ctx, cwd, vendor, nativeID, mode, roots...)
}

type archiveUsage struct {
	percent      int
	allowEmptyPi bool
}

// Measure each independent limit during packing. A highly compressible
// transcript can hit its per-file limit even in a tiny archive.
func (u *archiveUsage) measure(used, limit int64) {
	u.percent = max(u.percent, int(100*used/limit))
}

func (s *ownedSession) archiveWarningDue(usage archiveUsage) bool {
	if usage.percent < 80 {
		s.archiveWarned.Store(false)
	}
	return usage.percent >= 90 && !s.archiveWarned.Swap(true)
}

func (u *archiveUsage) packPiHistory(root, nativeID string, add archiveAdd) error {
	// Pi identifies the session by its absolute file path. A basename search
	// can select another project's history, including when this file is gone.
	nativeID = filepath.Clean(nativeID)
	relative, ok := pathWithin(root, nativeID)
	relative = filepath.ToSlash(relative)
	if !ok || !safeArchiveRelative(relative) || (path.Ext(relative) != ".jsonl" && path.Ext(relative) != ".json") {
		return errors.New("invalid Pi native session file")
	}
	data, mode, err := readCheckedFile(nativeID, "native session", maxArchiveNativeFile)
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return fmt.Errorf("read Pi native session file: %w", err)
	}
	if len(data) == 0 {
		if u.allowEmptyPi {
			return nil
		}
		return errors.New("Pi native session history is missing or empty")
	}
	u.measure(int64(len(data)), maxArchiveNativeFile)
	return add("native/"+relative, data, mode)
}

func (u *archiveUsage) pack(ctx context.Context, cwd, vendor, nativeID, mode string, roots ...string) ([]byte, error) {
	limit := maxSessionArchive
	if mode == "native_only" {
		limit = maxNativeOnlyArchive
	}
	var compressed bytes.Buffer
	gz := gzip.NewWriter(archiveLimitWriter{out: &compressed, limit: limit})
	tw := tar.NewWriter(gz)
	total, count := int64(0), 0
	add := func(name string, data []byte, mode os.FileMode) error {
		if err := ctx.Err(); err != nil {
			return err
		}
		total += int64(len(data))
		count++
		if total > maxArchiveExtracted || count > maxArchiveFiles {
			return errors.New("session archive exceeds extracted size/file limits")
		}
		if err := tw.WriteHeader(&tar.Header{Name: name, Mode: int64(0600 | mode.Perm()&0111), Size: int64(len(data)), Typeflag: tar.TypeReg}); err != nil {
			return err
		}
		_, err := tw.Write(data)
		return err
	}
	meta, _ := json.Marshal(nativeArchiveMeta{1, vendor, nativeID})
	if err := add("session/meta.json", meta, 0600); err != nil {
		return nil, err
	}
	if mode != "native_only" {
		if err := packArchiveWorkspace(ctx, cwd, add, roots...); err != nil {
			return nil, err
		}
	}
	root, err := nativeArchiveRoot(vendor)
	if err != nil {
		return nil, err
	}
	if mode == "native_only" && vendor == "pi" && filepath.IsAbs(nativeID) {
		if err := u.packPiHistory(root, nativeID, add); err != nil {
			return nil, err
		}
	} else if root != "" && nativeID != "" {
		match := filepath.Base(nativeID)
		nativeCount := 0
		err = filepath.WalkDir(root, func(file string, entry os.DirEntry, err error) error {
			if errors.Is(err, os.ErrNotExist) && file == root {
				return nil
			}
			if err != nil {
				return err
			}
			if err := ctx.Err(); err != nil {
				return err
			}
			nativeCount++
			if nativeCount > 20000 {
				return errors.New("native history scan exceeds file limit")
			}
			if entry.Type()&os.ModeSymlink != 0 {
				return errors.New("native history contains a linked path")
			}
			if entry.IsDir() {
				return nil
			}
			if !strings.Contains(entry.Name(), match) || (filepath.Ext(entry.Name()) != ".jsonl" && filepath.Ext(entry.Name()) != ".json") {
				return nil
			}
			data, mode, err := readCheckedFile(file, "native session", maxArchiveNativeFile)
			if err != nil {
				return err
			}
			u.measure(int64(len(data)), maxArchiveNativeFile)
			relative, err := filepath.Rel(root, file)
			if err != nil {
				return err
			}
			return add("native/"+filepath.ToSlash(relative), data, mode)
		})
		if err != nil {
			return nil, err
		}
	}
	if err := tw.Close(); err != nil {
		return nil, err
	}
	if err := gz.Close(); err != nil {
		return nil, err
	}
	u.measure(int64(compressed.Len()), int64(limit))
	u.measure(total, maxArchiveExtracted)
	u.measure(int64(count), maxArchiveFiles)
	return compressed.Bytes(), nil
}
func safeArchiveRelative(name string) bool {
	return name != "" && len(name) <= 4096 && !strings.ContainsAny(name, "\\:\x00") && !path.IsAbs(name) && path.Clean(name) == name && name != "." && filepath.IsLocal(filepath.FromSlash(name))
}
func decodeSessionArchive(raw []byte) (map[string]archiveFile, nativeArchiveMeta, error) {
	var meta nativeArchiveMeta
	if len(raw) > maxNativeOnlyArchive {
		return nil, meta, errors.New("session archive exceeds 64 MiB")
	}
	gz, err := gzip.NewReader(bytes.NewReader(raw))
	if err != nil {
		return nil, meta, err
	}
	defer gz.Close()
	limited := &io.LimitedReader{R: gz, N: 96 << 20}
	tr := tar.NewReader(limited)
	files := map[string]archiveFile{}
	total := int64(0)
	for {
		header, err := tr.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			return nil, meta, err
		}
		if !safeArchiveRelative(header.Name) || header.Typeflag != tar.TypeReg && header.Typeflag != tar.TypeRegA && header.Typeflag != tar.TypeDir {
			return nil, meta, errors.New("archive contains an unsafe path, link or special file")
		}
		if header.Typeflag == tar.TypeDir {
			continue
		}
		if _, exists := files[header.Name]; exists {
			return nil, meta, errors.New("archive contains duplicate file names")
		}
		if len(raw) > maxSessionArchive && strings.HasPrefix(header.Name, "workspace/") {
			return nil, meta, errors.New("session archive containing workspace files exceeds 32 MiB")
		}
		if strings.HasPrefix(header.Name, "native/") && header.Size > maxArchiveNativeFile {
			return nil, meta, fmt.Errorf("native session file exceeds %d MiB", maxArchiveNativeFile>>20)
		}
		if len(files) >= maxArchiveFiles || header.Size < 0 || header.Size > maxArchiveExtracted-total {
			return nil, meta, errors.New("archive exceeds 64 MiB extracted limit")
		}
		total += header.Size
		data := make([]byte, header.Size)
		if _, err := io.ReadFull(tr, data); err != nil {
			return nil, meta, err
		}
		files[header.Name] = archiveFile{data, os.FileMode(header.Mode) & 0777}
	}
	if _, err := io.Copy(io.Discard, limited); err != nil {
		return nil, meta, err
	}
	if limited.N == 0 {
		return nil, meta, errors.New("archive metadata exceeds decompression limit")
	}
	entry, ok := files["session/meta.json"]
	if !ok || json.Unmarshal(entry.data, &meta) != nil || meta.Version != 1 || !boundedArchiveIdentity(meta.NativeID) {
		return nil, meta, errors.New("invalid native session archive metadata")
	}
	for name := range files {
		if name != "session/meta.json" && name != "workspace/meta.json" && name != "workspace/git.patch" && name != "workspace/repo.bundle" && name != "workspace/repos.json" && !strings.HasPrefix(name, "workspace/repos/") && !strings.HasPrefix(name, "workspace/files/") && !strings.HasPrefix(name, "native/") {
			return nil, meta, errors.New("archive has an unknown entry namespace")
		}
	}
	return files, meta, nil
}
func boundedArchiveIdentity(id string) bool { return len(id) <= 4096 && !strings.ContainsRune(id, 0) }

// Existing destination components are inspected, too: a valid tar name must not
// traverse a symlink left in a workspace or native history directory.
func writeArchiveFile(root, relative string, file archiveFile) error {
	if !safeArchiveRelative(relative) {
		return errors.New("invalid archive destination")
	}
	target := filepath.Join(root, filepath.FromSlash(relative))
	if err := syncCheckPath(target); err != nil {
		return err
	}
	for dir := filepath.Dir(target); ; dir = filepath.Dir(dir) {
		info, err := os.Lstat(dir)
		if err == nil && (!info.IsDir() || info.Mode()&os.ModeSymlink != 0) {
			return errors.New("archive destination traverses a linked/non-directory path")
		}
		if err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
		if dir == root {
			break
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			return errors.New("archive destination escaped its root")
		}
	}
	if info, err := os.Lstat(target); err == nil && (!info.Mode().IsRegular() || info.Mode()&os.ModeSymlink != 0) {
		return errors.New("archive destination is not a regular file")
	} else if err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(target), 0700); err != nil {
		return err
	}
	temp, err := os.CreateTemp(filepath.Dir(target), ".archive-*")
	if err != nil {
		return err
	}
	name := temp.Name()
	defer os.Remove(name)
	if err := temp.Chmod(0600 | file.mode&0111); err != nil {
		temp.Close()
		return err
	}
	_, err = temp.Write(file.data)
	closeErr := temp.Close()
	if err = errors.Join(err, closeErr); err != nil {
		return err
	}
	return os.Rename(name, target)
}

var archiveCommit = regexp.MustCompile(`^[a-fA-F0-9]{40}(?:[a-fA-F0-9]{24})?$`)

func restoreSessionArchive(ctx context.Context, raw []byte, cwd, vendor, resume string) (string, error) {
	return restoreSessionArchiveMode(ctx, raw, cwd, vendor, resume, "")
}

func restoreSessionArchiveMode(ctx context.Context, raw []byte, cwd, vendor, resume, mode string) (string, error) {
	files, meta, err := decodeSessionArchive(raw)
	if err != nil {
		return "", err
	}
	if meta.Vendor != vendor || resume != "" && meta.NativeID != resume {
		return "", errors.New("archive belongs to a different native session or provider")
	}
	if mode == "native_only" {
		if _, err := canonicalDirectory(cwd); err != nil {
			return "", fmt.Errorf("native-only restore requires an existing workspace: %w", err)
		}
	} else {
		if err := restoreWorkspaceArchiveFiles(ctx, cwd, files); err != nil {
			return "", err
		}
	}
	nativeRoot, err := nativeArchiveRoot(vendor)
	if err != nil {
		return "", err
	}
	if mode == "native_only" && vendor == "pi" && filepath.IsAbs(meta.NativeID) {
		return restorePiHistory(nativeRoot, meta.NativeID, resume, files)
	}
	restoredResume := resume
	for name, file := range files {
		if strings.HasPrefix(name, "native/") {
			if nativeRoot == "" {
				return "", errors.New("provider does not support native file archives")
			}
			relative := strings.TrimPrefix(name, "native/")
			if err := writeArchiveFile(nativeRoot, relative, file); err != nil {
				return "", err
			}
			if vendor == "pi" && filepath.Base(relative) == filepath.Base(meta.NativeID) {
				restoredResume = filepath.Join(nativeRoot, filepath.FromSlash(relative))
			}
		}
	}
	return restoredResume, nil
}

// A legacy full archive may contain similarly named Pi sessions. The
// history root can move between workers, but its relative path cannot.
func restorePiHistory(root, original, resume string, files map[string]archiveFile) (string, error) {
	original = filepath.ToSlash(filepath.Clean(original))
	selected := ""
	hasHistory := false
	for name := range files {
		relative, ok := strings.CutPrefix(name, "native/")
		if !ok {
			continue
		}
		hasHistory = true
		if strings.HasSuffix(original, "/sessions/"+relative) {
			if selected != "" {
				return "", errors.New("ambiguous Pi native session history")
			}
			selected = relative
		}
	}
	if !hasHistory {
		return resume, nil
	}
	if selected == "" || (path.Ext(selected) != ".jsonl" && path.Ext(selected) != ".json") {
		return "", errors.New("archive does not contain the expected Pi native history")
	}
	if err := writeArchiveFile(root, selected, files["native/"+selected]); err != nil {
		return "", err
	}
	return filepath.Join(root, filepath.FromSlash(selected)), nil
}

func restoreWorkspaceArchiveFiles(ctx context.Context, cwd string, files map[string]archiveFile) error {
	if err := syncCheckPath(cwd); err != nil {
		return err
	}
	if err := os.MkdirAll(cwd, 0755); err != nil {
		return err
	}
	if err := restoreArchiveWorkspace(ctx, cwd, files); err != nil {
		return err
	}
	for name, file := range files {
		if rel, ok := strings.CutPrefix(name, "workspace/files/"); ok {
			if err := writeArchiveFile(cwd, rel, file); err != nil {
				return err
			}
		}
	}
	return nil
}

func (c *Client) workspaceArchive(ctx context.Context, command string) ([]byte, error) {
	if !safeID.MatchString(command) {
		return nil, errors.New("invalid workspace archive command identity")
	}
	id, token := c.store.Credentials()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.base+"/machines/"+id+"/workspace-commands/"+command+"/archive", nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+token)
	response, err := c.http.Do(req)
	if err != nil {
		return nil, errors.New("workspace archive transport failed")
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK || response.Header.Get("Content-Type") != "application/gzip" {
		return nil, &ControllerError{Status: response.StatusCode, Code: "WORKSPACE_ARCHIVE_FAILED", Message: "controller did not return the workspace archive"}
	}
	raw, err := io.ReadAll(io.LimitReader(response.Body, maxSessionArchive+1))
	if err != nil || len(raw) > maxSessionArchive {
		return nil, errors.New("workspace archive response exceeds limit or could not be read")
	}
	return raw, nil
}

// Large native histories share bandwidth with other workers. Preserve the
// existing transport and redirect policy without changing concurrent requests.
func (c *Client) sessionArchiveClient(mode string) *Client {
	if mode != "native_only" {
		return c
	}
	scoped := *c
	stream := *c.http
	stream.Timeout = 90 * time.Second
	scoped.http = &stream
	return &scoped
}

func (c *Client) sessionArchive(ctx context.Context, session string, body []byte) ([]byte, error) {
	if !safeID.MatchString(session) {
		return nil, errors.New("invalid session archive identity")
	}
	id, token := c.store.Credentials()
	method := http.MethodGet
	if body != nil {
		method = http.MethodPut
	}
	req, err := http.NewRequestWithContext(ctx, method, c.base+"/machines/"+id+"/sessions/"+session+"/archive", bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Content-Type", "application/gzip")
	response, err := c.http.Do(req)
	if err != nil {
		return nil, errors.New("session archive transport failed")
	}
	defer response.Body.Close()
	if response.StatusCode != 200 {
		return nil, &ControllerError{Status: response.StatusCode, Code: "SESSION_ARCHIVE_FAILED", Message: "controller rejected the session archive request"}
	}
	limit := maxNativeOnlyArchive
	if body != nil {
		limit = 8192
	}
	if response.ContentLength > int64(limit) {
		return nil, errors.New("session archive response exceeds limit")
	}
	var raw bytes.Buffer
	if response.ContentLength > 0 {
		raw.Grow(int(response.ContentLength) + bytes.MinRead)
	}
	if _, err := raw.ReadFrom(io.LimitReader(response.Body, int64(limit)+1)); err != nil {
		return nil, fmt.Errorf("read session archive response: %w", err)
	}
	if raw.Len() > limit {
		return nil, errors.New("session archive response exceeds limit")
	}
	return raw.Bytes(), nil
}
func (r *Runtime) notifyArchiveFailure(id string, s *ownedSession, cause error, reclaimContinuing bool) error {
	// Wrapped errors can contain repository paths. Only send a fixed description.
	reason := cause.Error()
	message := "会话归档失败。"
	retained := "已保留当前会话，平台会自动重试。"
	if errors.Is(cause, errWorkspaceArchiveBudget) {
		reason = errWorkspaceArchiveBudget.Error()
		message = fmt.Sprintf("工作区中需要归档的文件合计超过 %d MiB，本次归档未完成。", maxArchiveWorkspaceMiB)
		retained += "请先备份重要文件，再整理工作区。"
	}
	s.archiveNoticeMu.Lock()
	defer s.archiveNoticeMu.Unlock()
	if reclaimContinuing {
		message += "Worker 将继续回收，恢复时可能只能使用之前的归档。"
	} else {
		if s.archiveFailure == reason {
			return nil
		}
		message += retained
	}
	if err := r.emit(id, "notice", message, map[string]any{"kind": "platform_archive_failed", "reclaimContinuing": reclaimContinuing}); err != nil {
		s.archiveFailure = ""
		return err
	}
	s.archiveFailure = reason
	return nil
}

func (r *Runtime) persistSessionArchive(id string, s *ownedSession) error {
	if !s.persistArchive {
		return nil
	}
	client := r.client.sessionArchiveClient(s.archiveMode)
	ctx, cancel := context.WithTimeout(r.ctx, client.http.Timeout)
	defer cancel()
	usage := archiveUsage{allowEmptyPi: s.allowEmptyPi}
	raw, err := usage.pack(ctx, s.cwd, s.archiveVendor, s.nativeSessionID, s.archiveMode, r.cfg.Roots...)
	if err == nil {
		_, err = client.sessionArchive(ctx, id, raw)
	}
	if err != nil {
		return err
	}
	s.archiveNoticeMu.Lock()
	s.archiveFailure = ""
	s.archiveNoticeMu.Unlock()
	if s.archiveWarningDue(usage) {
		message := fmt.Sprintf("会话归档已用到一项容量上限的 %d%%。请保存关键进度，必要时清理工作区或交接到新会话。", usage.percent)
		// A failed notice does not invalidate a successful upload. Retry next turn.
		if noticeErr := r.emit(id, "notice", message, map[string]any{"kind": "platform_archive_pressure", "percent": usage.percent}); noticeErr != nil {
			s.archiveWarned.Store(false)
		}
	}
	return nil
}

func (r *Runtime) prepareArchiveDirectory(cwd string) error {
	if !filepath.IsAbs(cwd) {
		return errors.New("archive workspace must be absolute")
	}
	ancestor := cwd
	for {
		if _, err := os.Lstat(ancestor); err == nil {
			break
		} else if !errors.Is(err, os.ErrNotExist) {
			return err
		}
		parent := filepath.Dir(ancestor)
		if parent == ancestor {
			return errors.New("archive workspace has no allowed ancestor")
		}
		ancestor = parent
	}
	if _, err := AllowedDirectory(r.cfg.Roots, ancestor); err != nil {
		return err
	}
	if err := os.MkdirAll(cwd, 0755); err != nil {
		return err
	}
	_, err := AllowedDirectory(r.cfg.Roots, cwd)
	return err
}

func (r *Runtime) prepareArchiveWorktree(c Command) error {
	target := stringValue(c.Payload, "cwd")
	if _, err := r.gitDirectory(target); err != nil {
		return err
	}
	if _, err := os.Lstat(filepath.Join(target, ".git")); err == nil {
		return nil
	} else if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	source := stringValue(c.Payload, "archiveWorktreeSource")
	if source == "" {
		return errors.New("archived worktree requires its admitted source directory")
	}
	payload := make(map[string]any, len(c.Payload))
	for key, value := range c.Payload {
		payload[key] = value
	}
	payload["cwd"] = source
	c.Payload = payload
	restored, _, err := r.createWorktree(c)
	if err != nil {
		return err
	}
	if filepath.Clean(restored) != filepath.Clean(target) {
		return errors.New("restored worktree does not match its session directory")
	}
	return nil
}

func createArchiveGitBundle(ctx context.Context, cwd string, budget int64) ([]byte, error) {
	directory, err := os.MkdirTemp("", "aib-session-git-")
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(directory)
	bundle := filepath.Join(directory, "repo.bundle")
	if _, err := archiveGit(ctx, cwd, "bundle", "create", bundle, "--all", "HEAD"); err != nil {
		return nil, err
	}
	info, err := os.Stat(bundle)
	if err != nil {
		return nil, err
	}
	if info.Size() > budget {
		upstream, err := archiveGit(ctx, cwd, "rev-parse", "--symbolic-full-name", "@{upstream}")
		if err != nil {
			return nil, errors.New("Git bundle exceeds 20 MiB and has no upstream for an incremental archive")
		}
		if err := os.Remove(bundle); err != nil {
			return nil, err
		}
		if _, err := archiveGit(ctx, cwd, "bundle", "create", bundle, strings.TrimSpace(string(upstream))+"..HEAD", "HEAD"); err != nil {
			return nil, err
		}
		info, err = os.Stat(bundle)
		if err != nil {
			return nil, err
		}
	}
	if info.Size() > budget {
		return nil, errors.New("Git bundle exceeds 20 MiB archive budget")
	}
	return os.ReadFile(bundle)
}

func restoreArchiveGitBundle(ctx context.Context, cwd string, raw []byte, head string) error {
	if len(raw) == 0 || len(raw) > maxArchiveGitBundle {
		return errors.New("invalid Git bundle size (maximum 20 MiB)")
	}
	bundle, err := os.CreateTemp("", "aib-session-*.bundle")
	if err != nil {
		return err
	}
	name := bundle.Name()
	defer os.Remove(name)
	if _, err := bundle.Write(raw); err != nil {
		bundle.Close()
		return err
	}
	if err := bundle.Close(); err != nil {
		return err
	}
	if _, err := archiveGit(ctx, cwd, "rev-parse", "--git-dir"); err != nil {
		if _, err := archiveGit(ctx, cwd, "init"); err != nil {
			return err
		}
		_, _ = archiveGit(ctx, cwd, "config", "core.autocrlf", "false")
	}
	if _, err := archiveGit(ctx, cwd, "bundle", "verify", name); err != nil {
		return errors.New("Git archive bundle is invalid or its upstream prerequisite is missing")
	}
	if _, err := archiveGit(ctx, cwd, "fetch", "--no-tags", name, "+refs/heads/*:refs/remotes/aib-archive/*"); err != nil {
		return err
	}
	if _, err := archiveGit(ctx, cwd, "fetch", "--no-tags", name, head); err != nil {
		return err
	}
	return nil
}

func restoreArchiveRepo(ctx context.Context, cwd, prefix string, files map[string]archiveFile) error {
	var workspace workspaceArchiveMeta
	if entry, ok := files[prefix+"meta.json"]; ok {
		if json.Unmarshal(entry.data, &workspace) != nil || workspace.HeadCommit != "" && !archiveCommit.MatchString(workspace.HeadCommit) {
			return errors.New("invalid archived Git commit")
		}
	}
	if bundle, ok := files[prefix+"repo.bundle"]; ok {
		if workspace.HeadCommit == "" {
			return errors.New("Git bundle requires an archived HEAD commit")
		}
		if err := restoreArchiveGitBundle(ctx, cwd, bundle.data, workspace.HeadCommit); err != nil {
			return err
		}
	}
	if workspace.Branch != "" {
		if !boundedArchiveIdentity(workspace.Branch) || strings.HasPrefix(workspace.Branch, "-") {
			return errors.New("invalid archived Git branch")
		}
		if _, err := archiveGit(ctx, cwd, "check-ref-format", "refs/heads/"+workspace.Branch); err != nil {
			return errors.New("invalid archived Git branch")
		}
	}
	if workspace.HeadCommit != "" {
		if _, err := archiveGit(ctx, cwd, "rev-parse", "--git-dir"); err == nil {
			checkout := []string{"checkout", "--detach", workspace.HeadCommit}
			if workspace.Branch != "" {
				checkout = []string{"checkout", "-B", workspace.Branch, workspace.HeadCommit}
			}
			if _, err := archiveGit(ctx, cwd, checkout...); err != nil {
				return err
			}
			if patch, ok := files[prefix+"git.patch"]; ok && len(patch.data) > 0 {
				apply := func(options ...string) error {
					args := archiveGitArgs(cwd, append([]string{"apply", "--binary", "--whitespace=nowarn"}, options...)...)
					cmd := exec.CommandContext(ctx, "git", append(args, "-")...)
					cmd.Env = gitEnvironment()
					cmd.Stdin = bytes.NewReader(patch.data)
					return cmd.Run()
				}
				if err := apply("--check"); err == nil {
					if err := apply(); err != nil {
						return fmt.Errorf("restore archived Git patch: %w", err)
					}
				} else if apply("--reverse", "--check") != nil {
					return errors.New("archived Git patch conflicts with existing workspace changes")
				}
			}
		} else {
			return errors.New("archive contains a Git patch; clone the configured repository before restoring it")
		}
	}
	return nil
}
