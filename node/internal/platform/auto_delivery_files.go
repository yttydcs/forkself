package platform

import (
	"bytes"
	"errors"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

var (
	errAutoDeliveryPath  = errors.New("not a local output in this session")
	errAutoDeliveryStale = errors.New("output was not written during this turn")
	errAutoDeliverySize  = errors.New("output exceeds the automatic delivery limit")
	errAutoDeliveryType  = errors.New("unsupported automatic delivery format")
	errAutoDeliveryRead  = errors.New("output is unavailable or changed while reading")
)

// A local Markdown destination is data, never authority to read an arbitrary
// path. Decode exactly once and reject traversal before filepath.Clean.
func autoDeliveryPath(destination string) (string, bool) {
	raw, _, _ := strings.Cut(destination, "#")
	if len(raw) == 0 || len(raw) > 8192 || strings.Contains(raw, "?") {
		return "", false
	}
	uri := len(raw) >= 5 && strings.EqualFold(raw[:5], "file:")
	if uri {
		if !strings.HasPrefix(raw[5:], "///") {
			return "", false
		}
		raw = raw[7:]
	}
	path, err := url.PathUnescape(raw)
	if err != nil || !utf8.ValidString(path) || strings.ContainsFunc(path, unicode.IsControl) ||
		strings.Contains(path, "?") || (uri || filepath.Separator != '\\') && strings.Contains(path, "\\") {
		return "", false
	}
	path = filepath.FromSlash(path)
	if strings.HasPrefix(filepath.ToSlash(path), "//") {
		return "", false
	}
	if uri && filepath.Separator == '\\' {
		path = path[1:]
	}
	volume := filepath.VolumeName(path)
	tail := filepath.ToSlash(path[len(volume):])
	if strings.Contains(tail, ":") || strings.HasSuffix(tail, "/") || filepath.Base(path) == "." ||
		(uri || volume != "" || strings.HasPrefix(tail, "/")) && !filepath.IsAbs(path) {
		return "", false
	}
	for part := range strings.SplitSeq(tail, "/") {
		if part == ".." || strings.HasSuffix(part, " ") || part != "." && strings.HasSuffix(part, ".") {
			return "", false
		}
	}
	return filepath.Clean(path), true
}

// A managed checkout may have a hidden parent. Only permit these containers
// above the actual cwd, never as links into a neighbouring checkout.
func autoDeliveryWorkspace(cwd string) bool {
	parts := strings.Split(filepath.ToSlash(cwd), "/")
	for i, part := range parts {
		if !strings.HasPrefix(part, ".") {
			continue
		}
		switch strings.ToLower(part) {
		case ".forkself":
			if i+4 < len(parts) && parts[i+1] == "projects" && safeID.MatchString(parts[i+2]) &&
				parts[i+3] == "workspaces" && workspaceIDPattern.MatchString(parts[i+4]) {
				continue
			}
		case ".aib-workspaces", ".aib-worktrees":
			if i+1 < len(parts) {
				continue
			}
		}
		return false
	}
	return true
}

func autoDeliveryRoot(cwd, harnessID, nativeID, path string) (string, string, bool) {
	home, err := os.UserHomeDir()
	if err != nil || !filepath.IsAbs(home) || !filepath.IsAbs(cwd) {
		return "", "", false
	}
	cwd = filepath.Clean(cwd)
	if !filepath.IsAbs(path) {
		path = filepath.Join(cwd, path)
	}
	brain := filepath.Join(home, ".gemini", "antigravity-cli", "brain")
	if _, inside := pathWithin(brain, path); inside {
		if harnessID != "antigravity" || !safeID.MatchString(nativeID) || !validDeliveryName(nativeID) {
			return "", "", false
		}
		cwd = filepath.Join(brain, nativeID)
	} else {
		// A machine-wide root, home or its ancestor is never an output sandbox.
		if _, broad := pathWithin(cwd, home); broad || filepath.Dir(cwd) == cwd || !autoDeliveryWorkspace(cwd) {
			return "", "", false
		}
	}
	rel, inside := pathWithin(cwd, path)
	if !inside || rel == "." {
		return "", "", false
	}
	for part := range strings.SplitSeq(filepath.ToSlash(rel), "/") {
		// Windows short-name aliases can conceal a private file's long name.
		if !validWorkspaceLeaf(part) || strings.HasPrefix(part, ".") || filepath.Separator == '\\' && strings.Contains(part, "~") {
			return "", "", false
		}
		if sensitiveDeliveryName(part) {
			return "", "", false
		}
	}
	return cwd, rel, true
}

func sensitiveDeliveryName(part string) bool {
	for _, word := range strings.FieldsFunc(strings.ToLower(part), func(r rune) bool { return !unicode.IsLetter(r) }) {
		switch word {
		case "credential", "credentials", "password", "passwords", "secret", "secrets", "token", "tokens", "key", "keys", "keychain", "apikey", "cookie", "cookies":
			return true
		}
	}
	return false
}

func autoDeliveryType(ext string) string {
	switch ext {
	case ".png":
		return "image/png"
	case ".jpg", ".jpeg":
		return "image/jpeg"
	case ".webp":
		return "image/webp"
	case ".gif":
		return "image/gif"
	case ".pdf":
		return "application/pdf"
	case ".zip", ".docx", ".xlsx", ".pptx":
		return "application/zip"
	case ".md", ".txt", ".csv", ".tsv":
		return "text/plain"
	}
	return ""
}

func readAutoDeliveryFile(cwd, harnessID, nativeID, destination string, since, finished time.Time, limit int64) (string, []byte, error) {
	path, ok := autoDeliveryPath(destination)
	if !ok {
		return "", nil, errAutoDeliveryPath
	}
	base, rel, ok := autoDeliveryRoot(cwd, harnessID, nativeID, path)
	if !ok {
		return "", nil, errAutoDeliveryPath
	}
	name := filepath.Base(rel)
	mediaType := autoDeliveryType(strings.ToLower(filepath.Ext(name)))
	if mediaType == "" || !validDeliveryName(name) {
		return "", nil, errAutoDeliveryType
	}
	parent, err := autoDeliveryParent(base, filepath.Dir(rel))
	if err != nil {
		return "", nil, errAutoDeliveryPath
	}
	defer parent.Close()
	return readDeliveryFile(parent, name, mediaType, limit, &deliveryWindow{since, finished})
}

type deliveryWindow struct{ since, finished time.Time }

// Only an explicit history fetch may omit the turn window. Both paths pin
// the parent and verify the file identity and timestamps across the read.
func readDeliveryFile(parent *os.Root, name, mediaType string, limit int64, turn *deliveryWindow) (string, []byte, error) {
	before, err := parent.Lstat(name)
	if err != nil || !before.Mode().IsRegular() || autoDeliveryHidden(before) {
		return "", nil, errAutoDeliveryRead
	}
	if turn != nil && (turn.since.IsZero() || before.ModTime().Before(turn.since) || before.ModTime().After(turn.finished)) {
		return "", nil, errAutoDeliveryStale
	}
	if before.Size() < 0 || before.Size() > min(limit, 64<<20) {
		return "", nil, errAutoDeliverySize
	}
	file, err := parent.OpenFile(name, os.O_RDONLY|autoDeliveryReadFlags, 0)
	if err != nil {
		return "", nil, errAutoDeliveryRead
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil || !info.Mode().IsRegular() || autoDeliveryHidden(info) || !os.SameFile(before, info) || info.Size() != before.Size() || !before.ModTime().Equal(info.ModTime()) {
		return "", nil, errAutoDeliveryRead
	}
	if single, err := workspaceSingleLink(file, info); err != nil || !single {
		return "", nil, errAutoDeliveryPath
	}
	data := make([]byte, info.Size())
	if _, err := io.ReadFull(file, data); err != nil {
		return "", nil, errAutoDeliveryRead
	}
	after, err := parent.Lstat(name)
	if err != nil || !after.Mode().IsRegular() || autoDeliveryHidden(after) || !os.SameFile(info, after) || after.Size() != info.Size() || !after.ModTime().Equal(info.ModTime()) {
		return "", nil, errAutoDeliveryRead
	}
	if mediaType == "text/plain" {
		if !utf8.Valid(data) || bytes.IndexByte(data, 0) >= 0 {
			return "", nil, errAutoDeliveryType
		}
	} else if http.DetectContentType(data) != mediaType {
		return "", nil, errAutoDeliveryType
	}
	return name, data, nil
}

// Pin every component, including the base itself. A symlink inside the
// workspace could otherwise redirect a benign link into a private directory.
func walkAutoDeliveryParent(base, rel string) (*os.Root, error) {
	volume := filepath.VolumeName(base) + string(filepath.Separator)
	if !autoDeliveryLocalVolume(volume) {
		return nil, errAutoDeliveryPath
	}
	root, err := os.OpenRoot(volume)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	dir, err := workspaceDirectory(root, base[len(volume):], false)
	if err != nil {
		return nil, err
	}
	return deliverySubdirectory(dir, rel)
}

// Takes ownership of dir and returns the pinned parent on success.
func deliverySubdirectory(dir *os.Root, rel string) (*os.Root, error) {
	if rel == "." {
		return dir, nil
	}
	for part := range strings.SplitSeq(rel, string(filepath.Separator)) {
		child, err := workspaceChild(dir, part, false)
		dir.Close()
		if err != nil {
			return nil, err
		}
		info, err := child.Stat(".")
		if err != nil || autoDeliveryHidden(info) {
			child.Close()
			return nil, errAutoDeliveryPath
		}
		dir = child
	}
	return dir, nil
}
