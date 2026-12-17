package platform

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"strings"
	"unicode"
	"unicode/utf8"
)

var errWorkspaceConflict = errors.New("workspace file changed since comparison; compare again")

func privateWorkspaceEntry(name string) bool {
	lower := strings.ToLower(name)
	switch lower {
	case ".git", ".hg", ".svn", ".aib", ".forkself", ".env", ".ssh", ".aws":
		return true
	}
	return strings.HasPrefix(lower, ".env.") || strings.HasPrefix(lower, ".aib-")
}

func validWorkspaceLeaf(name string) bool {
	return name != "" && name != "." && name != ".." && utf8.ValidString(name) &&
		!strings.ContainsAny(name, "/\\:") && !strings.ContainsFunc(name, unicode.IsControl) && !strings.HasSuffix(name, " ") &&
		!strings.HasSuffix(name, ".") && !privateWorkspaceEntry(name)
}

func localWorkspacePath(rel string) (string, error) {
	if rel == "." {
		return ".", nil
	}
	if len(rel) > manifestMaxPath || !fs.ValidPath(rel) {
		return "", errStoragePathForbidden
	}
	for component := range strings.SplitSeq(rel, "/") {
		if !validWorkspaceLeaf(component) {
			return "", errStoragePathForbidden
		}
	}
	return storageRelativePath(rel)
}

// Use the same descriptor to check identity, compute the digest and stream the
// file. An equal size and timestamp alone cannot prove two byte streams match.
func (s *NodeSandbox) workspaceSource(ctx context.Context, dir *os.Root, name string, buf []byte) (*os.File, workspaceManifestFile, error) {
	var entry workspaceManifestFile
	before, err := dir.Lstat(name)
	if err != nil {
		return nil, entry, err
	}
	if !before.Mode().IsRegular() {
		return nil, entry, errStoragePathForbidden
	}
	file, err := dir.Open(name)
	if err != nil {
		return nil, entry, err
	}
	success := false
	defer func() {
		if !success {
			file.Close()
		}
	}()
	info, err := file.Stat()
	if err != nil {
		return nil, entry, err
	}
	single, err := workspaceSingleLink(file, info)
	if err != nil {
		return nil, entry, err
	}
	if !info.Mode().IsRegular() || !os.SameFile(before, info) || !single || s.sameAsState(info) {
		return nil, entry, errStoragePathForbidden
	}
	if info.Size() > manifestMaxFileSize {
		return nil, entry, errWorkspaceManifestLarge
	}
	if err := ctx.Err(); err != nil {
		return nil, entry, err
	}
	hash := sha256.New()
	reader := io.NewSectionReader(file, 0, info.Size())
	for remaining := info.Size(); remaining > 0; {
		if err := ctx.Err(); err != nil {
			return nil, entry, err
		}
		n, err := reader.Read(buf)
		remaining -= int64(n)
		if err == io.EOF && remaining > 0 {
			return nil, entry, errWorkspaceConflict
		}
		if err != nil && err != io.EOF {
			return nil, entry, err
		}
		hash.Write(buf[:n])
	}
	after, err := dir.Lstat(name)
	if err != nil {
		return nil, entry, err
	}
	if !os.SameFile(info, after) || info.Size() != after.Size() || !info.ModTime().Equal(after.ModTime()) {
		return nil, entry, errWorkspaceConflict
	}
	entry.Size, entry.SHA256 = info.Size(), hex.EncodeToString(hash.Sum(nil))
	success = true
	return file, entry, nil
}

func (r *Runtime) transferParent(req storageRequest, create bool) (*os.Root, string, error) {
	if req.Length < 0 || req.Length > manifestMaxFileSize || req.Offset != 0 || len(req.SHA256) != 64 ||
		!workspaceOIDPattern.MatchString(req.SHA256) || req.ExpectedSHA256 != "" &&
		(len(req.ExpectedSHA256) != 64 || !workspaceOIDPattern.MatchString(req.ExpectedSHA256)) {
		return nil, "", errors.New("a workspace transfer requires a valid length and SHA-256")
	}
	local, err := localWorkspacePath(req.RelPath)
	if err != nil || local == "." {
		return nil, "", errStoragePathForbidden
	}
	base, err := r.workspaceRoot(req.BasePath)
	if err != nil {
		return nil, "", err
	}
	defer base.Close()
	parent, err := workspaceDirectory(base, filepath.Dir(local), create)
	return parent, path.Base(req.RelPath), err
}

func (r *Runtime) readWorkspaceTransfer(ctx context.Context, req storageRequest) (*storageRead, error) {
	parent, name, err := r.transferParent(req, false)
	if err != nil {
		return nil, err
	}
	file, entry, err := r.sandbox.workspaceSource(ctx, parent, name, make([]byte, 64<<10))
	if err != nil {
		parent.Close()
		return nil, err
	}
	read := &storageRead{file: file, root: parent, SectionReader: io.NewSectionReader(file, 0, entry.Size)}
	info, err := file.Stat()
	if err != nil || entry.SHA256 != req.SHA256 || entry.Size != req.Length {
		read.Close()
		if err != nil {
			return nil, err
		}
		return nil, errWorkspaceConflict
	}
	read.entry = storageEntry(name, info)
	return read, nil
}

type workspaceWriteCondition struct {
	runtime *Runtime
	request storageRequest
}

func (c workspaceWriteCondition) check(ctx context.Context, dir *os.Root, name string) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if c.request.ExpectedSHA256 == "" {
		_, err := dir.Lstat(name)
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		if err != nil {
			return err
		}
		return errWorkspaceConflict
	}
	file, entry, err := c.runtime.sandbox.workspaceSource(ctx, dir, name, make([]byte, 64<<10))
	if err != nil {
		return err
	}
	if err := file.Close(); err != nil {
		return err
	}
	if entry.SHA256 != c.request.ExpectedSHA256 {
		return errWorkspaceConflict
	}
	return nil
}

func (c workspaceWriteCondition) checkPublish(ctx context.Context, upload *storageWrite, sent os.FileInfo) error {
	// A directory could have been moved while the payload was streaming.
	dir, name, err := c.runtime.transferParent(c.request, false)
	if err != nil {
		return err
	}
	defer dir.Close()
	if err := c.check(ctx, dir, name); err != nil {
		return err
	}
	current, err := dir.Lstat(upload.temp)
	if err != nil {
		return err
	}
	if !current.Mode().IsRegular() || !os.SameFile(sent, current) || current.Size() != sent.Size() {
		return errWorkspaceConflict
	}
	return ctx.Err()
}

func (r *Runtime) prepareWorkspaceTransfer(ctx context.Context, req storageRequest) (*storageWrite, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if req.Overwrite != (req.ExpectedSHA256 != "") {
		return nil, errors.New("overwrites require the destination SHA-256")
	}
	parent, name, err := r.transferParent(req, req.ExpectedSHA256 == "")
	if err != nil {
		return nil, err
	}
	check := &workspaceWriteCondition{runtime: r, request: req}
	if err := check.check(ctx, parent, name); err != nil {
		parent.Close()
		return nil, err
	}
	upload, err := newStorageUpload(parent, name, req.Overwrite)
	if err != nil {
		return nil, err
	}
	upload.condition = check
	return upload, nil
}
