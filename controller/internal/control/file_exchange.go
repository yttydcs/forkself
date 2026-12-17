package control

import (
	"context"
	"io"
	"io/fs"
	"math"
	"slices"
	"strings"
	"unicode"

	"github.com/yttydcs/forkself/controller/internal/capabilities/storage"
	"github.com/yttydcs/forkself/controller/internal/contract"
)

type WorkspaceRelay interface {
	Manifest(context.Context, storage.WorkspaceEndpoint, string) ([]storage.WorkspaceFile, int, error)
	ReadWorkspace(context.Context, storage.WorkspaceEndpoint, storage.WorkspaceFile) (io.ReadCloser, error)
	WriteWorkspace(context.Context, storage.WorkspaceEndpoint, storage.WorkspaceFile, string, io.Reader) error
}

type FileRequest struct {
	Path           string `json:"path"`
	MachineID      string `json:"machineId"`
	WorkspaceID    string `json:"workspaceId"`
	SessionID      string `json:"sessionId"`
	Against        string `json:"against"`
	Details        bool   `json:"details"`
	ChangedOnly    bool   `json:"changedOnly"`
	ExpectedSHA256 string `json:"expectedSHA256"`
	Name           string `json:"name"`
	Offset         int    `json:"offset"`
	Limit          int    `json:"limit"`
}

func invalidFiles(msg string) error { return contract.NewProblem(400, "INVALID_FILE_REQUEST", msg) }
func safeFilePath(p string) bool {
	return fs.ValidPath(p) && len(p) <= 1024 && !strings.ContainsAny(p, "\\:") && strings.IndexFunc(p, unicode.IsControl) < 0
}

func (in *FileRequest) Validate(action string) error {
	if in.Path == "" && (action == "list" || action == "inbox") {
		in.Path = "."
	}
	for len(in.Path) > 2 && strings.HasPrefix(in.Path, "./") {
		in.Path = strings.TrimPrefix(in.Path, "./")
	}
	in.Path = strings.TrimSuffix(in.Path, "/")
	if !safeFilePath(in.Path) {
		return invalidFiles("Use a relative workspace path without '..' or drive prefixes.")
	}
	if in.Limit == 0 {
		in.Limit = 500
	}
	if in.Limit < 1 || in.Limit > 1000 || in.Offset < 0 || in.Offset > math.MaxInt32 {
		return invalidFiles("Use a nonnegative offset and a limit of 1 to 1000.")
	}
	if len(in.MachineID) > 256 || strings.TrimSpace(in.MachineID) != in.MachineID || strings.IndexFunc(in.MachineID, unicode.IsControl) >= 0 {
		return invalidFiles("Provide a machine ID or a unique machine name.")
	}
	for _, id := range []string{in.WorkspaceID, in.SessionID, in.Against} {
		if id != "" && !contract.EntityID(id).Valid() {
			return invalidFiles("Invalid file operation target ID.")
		}
	}
	endpoints := 0
	if in.MachineID != "" || in.WorkspaceID != "" {
		endpoints++
	}
	if in.SessionID != "" {
		endpoints++
	}
	if in.Against != "" {
		endpoints++
	}
	if endpoints > 1 {
		return invalidFiles("Select one workspace, session or delivery.")
	}
	if in.ExpectedSHA256 != "" && ((action != "push" && action != "pull") || !storage.ValidStorageSHA256(in.ExpectedSHA256)) {
		return invalidFiles("Expected SHA-256 requires a single-file push or pull.")
	}
	in.Name = strings.TrimSpace(in.Name)
	if len(in.Name) > 160 || strings.IndexFunc(in.Name, unicode.IsControl) >= 0 || action == "publish" && in.Name == "" {
		return invalidFiles("Choose a short delivery name.")
	}
	switch action {
	case "list":
	case "send":
		if in.SessionID == "" {
			return invalidFiles("Select a recipient session.")
		}
	case "inbox", "publish":
		if endpoints != 0 {
			return invalidFiles("This command does not accept a destination.")
		}
	case "diff", "push", "pull":
		if endpoints != 1 || action == "push" && in.Against != "" {
			return invalidFiles("Select a target. Published deliveries are read-only.")
		}
	default:
		return invalidFiles("Unknown file operation.")
	}
	return nil
}

type FileReplica struct {
	ID       string
	Endpoint storage.WorkspaceEndpoint
	Windows  bool
	Delivery string
}
type FileSummary struct {
	Total            int   `json:"total"`
	Equal            int   `json:"equal"`
	LocalOnly        int   `json:"localOnly"`
	RemoteOnly       int   `json:"remoteOnly"`
	LocalChanged     int   `json:"localChanged"`
	RemoteChanged    int   `json:"remoteChanged"`
	Conflict         int   `json:"conflict"`
	Unknown          int   `json:"unknown"`
	LocalBytes       int64 `json:"localBytes"`
	RemoteBytes      int64 `json:"remoteBytes"`
	Transferred      int   `json:"transferred"`
	BytesTransferred int64 `json:"bytesTransferred"`
	Skipped          int   `json:"skipped"`
}
type FileDifference struct {
	Path        string                 `json:"path"`
	Status      string                 `json:"status"`
	Local       *storage.WorkspaceFile `json:"local,omitempty"`
	Remote      *storage.WorkspaceFile `json:"remote,omitempty"`
	Transferred bool                   `json:"transferred,omitempty"`
	Skipped     bool                   `json:"skipped,omitempty"`
}

func withinSelection(name, selection string) bool {
	return selection == "." || name == selection || strings.HasPrefix(name, selection+"/")
}

func validateManifest(files []storage.WorkspaceFile, selection string) error {
	if len(files) > 8000 {
		return invalidFiles("Choose a smaller folder (at most 8000 files per side).")
	}
	seen := make(map[string]bool, len(files))
	for _, f := range files {
		if !safeFilePath(f.Path) || f.Path == "." || !withinSelection(f.Path, selection) || f.Size < 0 || f.Size > 1<<46 ||
			!storage.ValidStorageSHA256(f.SHA256) || f.SHA256 != strings.ToLower(f.SHA256) || seen[f.Path] {
			return contract.NewProblem(502, "INVALID_MANIFEST", "The Node returned a duplicate, invalid or out-of-scope file.")
		}
		seen[f.Path] = true
	}
	return nil
}

// A missing file that previously existed might be a deliberate deletion.
// It must not be silently resurrected by a fresh copy.
func compareFiles(local, remote []storage.WorkspaceFile, base map[string]string, windows bool) ([]FileDifference, FileSummary, error) {
	var summary FileSummary
	index := make(map[string]*FileDifference, len(local)+len(remote))
	names := make([]string, 0, len(local)+len(remote))
	folded := map[string]string{}
	for side, files := range [][]storage.WorkspaceFile{local, remote} {
		for i, f := range files {
			d := index[f.Path]
			if d == nil {
				if windows {
					k := strings.ToLower(f.Path)
					if old := folded[k]; old != "" && old != f.Path {
						return nil, summary, invalidFiles("File names collide on a case-insensitive machine. Narrow the selection or rename them.")
					}
					folded[k] = f.Path
				}
				d = &FileDifference{Path: f.Path}
				index[f.Path] = d
				names = append(names, f.Path)
			}
			if side == 0 {
				d.Local = &files[i]
			} else {
				d.Remote = &files[i]
			}
		}
	}
	slices.Sort(names)
	summary.Total = len(names)
	out := make([]FileDifference, 0, len(names))
	for _, p := range names {
		d := index[p]
		a, b, old := d.Local, d.Remote, base[p]
		switch {
		case a != nil && b != nil && a.SHA256 == b.SHA256 && a.Size == b.Size:
			d.Status = "equal"
			summary.Equal++
		case old != "" && (a == nil || b == nil):
			d.Status = "conflict"
			summary.Conflict++
		case a == nil:
			d.Status = "remoteOnly"
			summary.RemoteOnly++
		case b == nil:
			d.Status = "localOnly"
			summary.LocalOnly++
		case old == "":
			d.Status = "unknown"
			summary.Unknown++
		case b.SHA256 == old:
			d.Status = "localChanged"
			summary.LocalChanged++
		case a.SHA256 == old:
			d.Status = "remoteChanged"
			summary.RemoteChanged++
		default:
			d.Status = "conflict"
			summary.Conflict++
		}
		if a != nil && d.Status != "equal" {
			summary.LocalBytes += a.Size
		}
		if b != nil && d.Status != "equal" {
			summary.RemoteBytes += b.Size
		}
		out = append(out, *d)
	}
	return out, summary, nil
}
