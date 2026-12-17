package storage

import (
	"context"
	"io"
	"strings"
)

// WorkspaceEndpoint is resolved from the current session and authorized workspace
// records. Neither the instance nor the filesystem root is supplied by the CLI.
type WorkspaceEndpoint struct {
	Machine, Instance, Base string
}

type WorkspaceFile struct {
	Path   string `json:"path"`
	Size   int64  `json:"size"`
	SHA256 string `json:"sha256"`
}

func workspaceFailure(code, detail string) error {
	switch code {
	case "STORAGE_PATH_FORBIDDEN", "FORBIDDEN", "INVALID_PATH":
		return problem(403, "FILE_PATH_DENIED", "Use a regular file inside the authorized workspace.")
	case "CONFLICT", "STATE_CONFLICT", "ALREADY_EXISTS", "NOT_FOUND":
		return problem(409, "FILE_CHANGED", "A file changed or disappeared. Compare again before transferring.")
	case "TOO_LARGE", "MANIFEST_TOO_LARGE", "LIMIT_EXCEEDED":
		return problem(413, "MANIFEST_TOO_LARGE", "The file manifest exceeds the Node limit. Select a smaller directory.")
	default:
		if strings.TrimSpace(detail) != "" && len(detail) <= 256 {
			return problem(502, "WORKSPACE_FILES_FAILED", detail)
		}
		return problem(502, "WORKSPACE_FILES_FAILED", "The Node could not complete the file operation. Check its version and workspace availability.")
	}
}

func (s *Store) workspaceConnection(e WorkspaceEndpoint) (*NodeStorage, *StorageNodeConnection, error) {
	n := s.broker.node(e.Machine)
	if n == nil || e.Instance == "" || n.Instance != e.Instance || e.Base == "" {
		return nil, nil, StorageNodeOffline()
	}
	return &NodeStorage{broker: s.broker, Machine: e.Machine, Base: e.Base}, n, nil
}

func (s *Store) Manifest(ctx context.Context, e WorkspaceEndpoint, path string) ([]WorkspaceFile, int, error) {
	_, n, err := s.workspaceConnection(e)
	if err != nil {
		return nil, 0, err
	}
	result, err := n.call(ctx, StorageNodeRequest{Op: "workspace_manifest", BasePath: e.Base, RelPath: path})
	return result.Files, result.Skipped, err
}

func (s *Store) ReadWorkspace(ctx context.Context, e WorkspaceEndpoint, f WorkspaceFile) (io.ReadCloser, error) {
	d, n, err := s.workspaceConnection(e)
	if err != nil {
		return nil, err
	}
	body, info, _, err := d.openStream(ctx, n, StorageNodeRequest{Op: "workspace_read", BasePath: e.Base, RelPath: f.Path, Length: f.Size, SHA256: f.SHA256})
	if err != nil {
		return nil, err
	}
	if info.Size != f.Size {
		body.Close()
		return nil, workspaceFailure("CONFLICT", "")
	}
	return body, nil
}

func (s *Store) WriteWorkspace(ctx context.Context, e WorkspaceEndpoint, f WorkspaceFile, old string, src io.Reader) error {
	d, n, err := s.workspaceConnection(e)
	if err != nil {
		return err
	}
	info, err := d.putStream(ctx, n, StorageNodeRequest{Op: "workspace_write", BasePath: e.Base, RelPath: f.Path, Length: f.Size, SHA256: f.SHA256, ExpectedSHA256: old, Overwrite: old != ""}, io.LimitReader(src, f.Size+1))
	if err != nil {
		return err
	}
	if info.Size != f.Size || info.SHA256 != f.SHA256 {
		return workspaceFailure("CONFLICT", "")
	}
	return nil
}
