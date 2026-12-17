package platform

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path"
	"path/filepath"
	"slices"
	"strings"
)

const (
	manifestMaxFiles    = 8000
	manifestMaxEntries  = 100000
	manifestMaxBytes    = 1536 << 10
	manifestMaxPath     = 1024
	manifestMaxFileSize = 1 << 46
)

var errWorkspaceManifestLarge = errors.New("workspace manifest exceeds the limit; select a smaller directory")

type workspaceManifestFile struct {
	Path   string `json:"path"`
	Size   int64  `json:"size"`
	SHA256 string `json:"sha256"`
}

type workspaceScan struct {
	sandbox                 *NodeSandbox
	files                   []workspaceManifestFile
	skipped, visited, bytes int
	buf                     []byte
}

func (r *Runtime) workspaceManifest(ctx context.Context, base, rel string) ([]workspaceManifestFile, int, error) {
	local, err := localWorkspacePath(rel)
	if err != nil {
		return nil, 0, err
	}
	root, err := r.workspaceRoot(base)
	if err != nil {
		return nil, 0, err
	}
	defer root.Close()
	empty := []workspaceManifestFile{}
	parent, err := workspaceDirectory(root, filepath.Dir(local), false)
	if errors.Is(err, os.ErrNotExist) {
		return empty, 0, nil
	}
	if err != nil {
		return nil, 0, err
	}
	defer parent.Close()
	name := filepath.Base(local)
	info, err := parent.Lstat(name)
	if errors.Is(err, os.ErrNotExist) {
		return empty, 0, nil
	}
	if err != nil {
		return nil, 0, err
	}
	scan := workspaceScan{sandbox: r.sandbox, files: empty, buf: make([]byte, 64<<10)}
	if info.IsDir() {
		dir, err := workspaceChild(parent, name, false)
		if err != nil {
			return nil, 0, err
		}
		defer dir.Close()
		err = scan.visit(ctx, dir, rel, 0)
		if err != nil {
			return nil, 0, err
		}
	} else if err := scan.add(ctx, parent, rel); err != nil {
		return nil, 0, err
	}
	slices.SortFunc(scan.files, func(a, b workspaceManifestFile) int { return strings.Compare(a.Path, b.Path) })
	return scan.files, scan.skipped, nil
}

func (s *workspaceScan) visit(ctx context.Context, dir *os.Root, rel string, depth int) error {
	if depth > 128 {
		return errWorkspaceManifestLarge
	}
	listing, err := dir.Open(".")
	if err != nil {
		return err
	}
	defer listing.Close()
	for {
		names, err := listing.Readdirnames(128)
		if err == io.EOF {
			return nil
		}
		if err != nil {
			return err
		}
		for _, name := range names {
			if err := ctx.Err(); err != nil {
				return err
			}
			s.visited++
			if s.visited > manifestMaxEntries {
				return errWorkspaceManifestLarge
			}
			if !validWorkspaceLeaf(name) {
				s.skipped++
				continue
			}
			full := path.Join(rel, name)
			if len(full) > manifestMaxPath {
				return errWorkspaceManifestLarge
			}
			info, err := dir.Lstat(name)
			if err != nil {
				return err
			}
			switch {
			case info.IsDir():
				child, err := workspaceChild(dir, name, false)
				if err != nil {
					return err
				}
				err = s.visit(ctx, child, full, depth+1)
				child.Close()
				if err != nil {
					return err
				}
			case info.Mode().IsRegular():
				if err := s.add(ctx, dir, full); err != nil {
					if errors.Is(err, errStoragePathForbidden) {
						s.skipped++
						continue
					}
					return err
				}
			default:
				s.skipped++
			}
		}
	}
}

func (s *workspaceScan) add(ctx context.Context, dir *os.Root, rel string) error {
	if len(s.files) >= manifestMaxFiles {
		return errWorkspaceManifestLarge
	}
	file, entry, err := s.sandbox.workspaceSource(ctx, dir, path.Base(rel), s.buf)
	if err != nil {
		return err
	}
	if err := file.Close(); err != nil {
		return err
	}
	entry.Path = rel
	data, err := json.Marshal(entry)
	if err != nil {
		return err
	}
	s.bytes += len(data) + 1
	if s.bytes > manifestMaxBytes {
		return errWorkspaceManifestLarge
	}
	s.files = append(s.files, entry)
	return nil
}
