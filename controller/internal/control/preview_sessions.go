package control

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"net/url"
	"path"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/contract"
	"github.com/yttydcs/forkself/controller/internal/control/identity"
	"github.com/yttydcs/forkself/controller/internal/pgutil"
)

const (
	maxPreviewSessionsPerScope = 200
	maxPreviewSessionTitleLen  = 160
	maxPreviewSessionURLRunes  = 2048
	maxPreviewSessionURLBytes  = 4096
)

var (
	previewSessionIDPattern   = regexp.MustCompile(`^psess_[0-9a-f]{32}$`)
	personalPluginViewPattern = regexp.MustCompile(`^personal:[0-9a-f]{64}$`)
	builtinPreviewViewIDs     = []string{
		"web", "graphic", "markdown", "table", "tree", "formatted", "source",
		"image", "pdf", "docx", "xlsx", "pptx", "audio", "video", "model", "archive", "choose",
	}
)

type PreviewSession struct {
	ID               string    `json:"id"`
	Scope            string    `json:"scope"`
	OwnerID          string    `json:"ownerId"`
	ProjectID        string    `json:"projectId,omitempty"`
	MachineID        string    `json:"machineId,omitempty"`
	SourceKind       string    `json:"sourceKind"`
	Title            string    `json:"title"`
	URL              string    `json:"url,omitempty"`
	AssetID          string    `json:"assetId,omitempty"`
	AssetName        string    `json:"assetName,omitempty"`
	AssetMediaType   string    `json:"assetMediaType,omitempty"`
	AssetSize        int64     `json:"assetSize,omitempty"`
	AssetPreviewable bool      `json:"assetPreviewable,omitempty"`
	AssetSHA256      string    `json:"assetSha256,omitempty"`
	WorkspaceCwd     string    `json:"workspaceCwd,omitempty"`
	WorkspacePath    string    `json:"workspacePath,omitempty"`
	PluginID         string    `json:"pluginId,omitempty"`
	CreatedAt        time.Time `json:"createdAt"`
	UpdatedAt        time.Time `json:"updatedAt"`
}

type AssetMetadata struct {
	AssetID     string
	Name        string
	MediaType   string
	Size        int64
	Previewable bool
	SHA256      string
}

type CreatePreviewSessionInput struct {
	Scope         string `json:"scope"`
	ProjectID     string `json:"projectId"`
	MachineID     string `json:"machineId"`
	SourceKind    string `json:"sourceKind"`
	Title         string `json:"title"`
	URL           string `json:"url"`
	AssetID       string `json:"assetId"`
	WorkspaceCwd  string `json:"workspaceCwd"`
	WorkspacePath string `json:"workspacePath"`
	PluginID      string         `json:"pluginId"`
	ResolvedAsset *AssetMetadata `json:"-"`
}

type UpdatePreviewSessionInput struct {
	Title    *string `json:"title"`
	URL      *string `json:"url"`
	PluginID *string `json:"pluginId"`
}

func invalidPreviewSession(message string) error {
	return contract.NewProblem(400, "INVALID_ARGUMENT", message)
}

func previewSessionMissing() error {
	return contract.NewProblem(404, "NOT_FOUND", "No such preview session.")
}

func validPreviewSessionID(id string) bool {
	return previewSessionIDPattern.MatchString(id)
}

func validPreviewPluginChoice(id string) bool {
	return id == "" || slices.Contains(builtinPreviewViewIDs, id) || personalPluginViewPattern.MatchString(id)
}

func newPreviewSessionID() string {
	var b [16]byte
	_, _ = rand.Read(b[:])
	return "psess_" + hex.EncodeToString(b[:])
}

func NormalizePreviewURL(raw string) (normalized string, defaultTitle string, err error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" || len(trimmed) > maxPreviewSessionURLBytes || utf8.RuneCountInString(trimmed) > maxPreviewSessionURLRunes {
		return "", "", invalidPreviewSession("Enter an HTTP or HTTPS URL of at most 2048 characters.")
	}
	if strings.IndexFunc(trimmed, func(r rune) bool { return unicode.IsControl(r) || unicode.IsSpace(r) || r == '\u2028' || r == '\u2029' }) >= 0 {
		return "", "", invalidPreviewSession("URL cannot contain whitespace or control characters.")
	}
	parsed, parseErr := url.Parse(trimmed)
	if parseErr != nil || parsed.Host == "" || parsed.Hostname() == "" {
		return "", "", invalidPreviewSession("Enter a valid HTTP or HTTPS URL.")
	}
	scheme := strings.ToLower(parsed.Scheme)
	if scheme != "http" && scheme != "https" {
		return "", "", invalidPreviewSession("Only http:// and https:// URLs are supported.")
	}
	if parsed.User != nil {
		return "", "", invalidPreviewSession("URL cannot include embedded username or password credentials.")
	}
	parsed.Scheme = scheme
	out := parsed.String()
	if len(out) > maxPreviewSessionURLBytes {
		return "", "", invalidPreviewSession("Normalized URL exceeds 4096 bytes.")
	}
	host := parsed.Host
	if utf8.RuneCountInString(host) > maxPreviewSessionTitleLen {
		runes := []rune(host)
		host = string(runes[:maxPreviewSessionTitleLen])
	}
	return out, host, nil
}

func NormalizePreviewTitle(raw, fallback string) (string, error) {
	trimmed := strings.TrimFunc(raw, func(r rune) bool { return unicode.IsSpace(r) || r == '\uFEFF' })
	if trimmed == "" {
		trimmed = strings.TrimSpace(fallback)
	}
	if utf8.RuneCountInString(trimmed) > maxPreviewSessionTitleLen {
		runes := []rune(trimmed)
		trimmed = string(runes[:maxPreviewSessionTitleLen])
	}
	if trimmed == "" {
		return "", invalidPreviewSession("Use a preview session title of 1 to 160 characters.")
	}
	if strings.IndexFunc(trimmed, func(r rune) bool { return unicode.IsControl(r) || r == '\u2028' || r == '\u2029' }) >= 0 {
		return "", invalidPreviewSession("Preview session title cannot contain line breaks or control characters.")
	}
	return trimmed, nil
}

func NormalizeWorkspaceRelativePath(raw string) (cleaned string, fileName string, err error) {
	trimmed := strings.TrimSpace(strings.ReplaceAll(raw, "\\", "/"))
	trimmed = strings.TrimPrefix(trimmed, "./")
	if trimmed == "" || len(trimmed) > 2048 || strings.HasPrefix(trimmed, "/") {
		return "", "", invalidPreviewSession("Provide a relative file path inside the workspace.")
	}
	if strings.IndexFunc(trimmed, func(r rune) bool { return unicode.IsControl(r) || r == '\u2028' || r == '\u2029' }) >= 0 {
		return "", "", invalidPreviewSession("Workspace file path cannot contain control characters.")
	}
	for part := range strings.SplitSeq(trimmed, "/") {
		if part == "" || part == "." || part == ".." {
			return "", "", invalidPreviewSession("Workspace file path must stay within the workspace directory.")
		}
	}
	clean := path.Clean(trimmed)
	base := path.Base(clean)
	if clean == "." || clean == ".." || base == "" || base == "." || base == "/" {
		return "", "", invalidPreviewSession("Provide a valid file path inside the workspace.")
	}
	return clean, base, nil
}

const previewSessionColumns = `id, scope, owner_id, coalesce(project_id, ''), coalesce(machine_id, ''),
	source_kind, title, url, asset_id, asset_name, asset_media_type, asset_size, asset_previewable,
	asset_sha256, workspace_cwd, workspace_path, plugin_id, created_at, updated_at`

func (s *Service) PreviewSessions(ctx context.Context, userID string) ([]PreviewSession, error) {
	rows, err := s.pool.Query(ctx, `SELECT `+previewSessionColumns+` FROM aib_cp_preview_sessions p
		WHERE (p.scope IN ('personal', 'machine') AND p.owner_id = $1)
		   OR (p.scope = 'project' AND EXISTS (
		       SELECT 1 FROM aib_cp_project_members m WHERE m.project_id = p.project_id AND m.user_id = $1
		   ))
		ORDER BY p.created_at ASC, p.id ASC`, userID)
	if err != nil {
		return nil, err
	}
	items, err := pgx.CollectRows(rows, pgx.RowToStructByPos[PreviewSession])
	if err != nil {
		return nil, err
	}
	if items == nil {
		return []PreviewSession{}, nil
	}
	return items, nil
}

func (s *Service) PreviewSessionUsesAsset(ctx context.Context, userID, projectID, assetID string) (bool, error) {
	if !contract.EntityID(assetID).Valid() {
		return false, nil
	}
	var ok bool
	err := s.pool.QueryRow(ctx, `SELECT EXISTS (
		SELECT 1 FROM aib_cp_preview_sessions p
		WHERE p.asset_id = $1
		  AND (
		      ($2 <> '' AND p.scope = 'project' AND p.project_id = $2 AND EXISTS (
		          SELECT 1 FROM aib_cp_project_members m WHERE m.project_id = p.project_id AND m.user_id = $3
		      ))
		      OR ($2 = '' AND p.scope IN ('personal', 'machine') AND p.owner_id = $3)
		  )
	)`, assetID, projectID, userID).Scan(&ok)
	return ok, err
}

func (s *Service) AuthorizePreviewSessionWriteTx(ctx context.Context, tx pgx.Tx, p identity.Principal, id string, now time.Time) error {
	if !validPreviewSessionID(id) {
		return previewSessionMissing()
	}
	var scope, ownerID, projectID string
	err := tx.QueryRow(ctx, `SELECT scope, owner_id, coalesce(project_id, '') FROM aib_cp_preview_sessions WHERE id=$1 FOR SHARE`, id).
		Scan(&scope, &ownerID, &projectID)
	if errors.Is(err, pgx.ErrNoRows) {
		return previewSessionMissing()
	}
	if err != nil {
		return err
	}
	if scope != "project" {
		if ownerID != p.UserID {
			return previewSessionMissing()
		}
		return nil
	}
	_, err = s.Identity.AuthorizeProjectWrite(ctx, tx, p, projectID, identity.Editor, now)
	return err
}

func (s *Service) AuthorizePreviewSessionWrite(ctx context.Context, p identity.Principal, id string, now time.Time) (PreviewSession, error) {
	var item PreviewSession
	if !validPreviewSessionID(id) {
		return item, previewSessionMissing()
	}
	err := pgutil.Transact(ctx, s.pool, func(tx pgx.Tx) error {
		if err := s.AuthorizePreviewSessionWriteTx(ctx, tx, p, id, now); err != nil {
			return err
		}
		return tx.QueryRow(ctx, `SELECT `+previewSessionColumns+` FROM aib_cp_preview_sessions p WHERE p.id = $1`, id).
			Scan(&item.ID, &item.Scope, &item.OwnerID, &item.ProjectID, &item.MachineID, &item.SourceKind,
				&item.Title, &item.URL, &item.AssetID, &item.AssetName, &item.AssetMediaType, &item.AssetSize,
				&item.AssetPreviewable, &item.AssetSHA256, &item.WorkspaceCwd, &item.WorkspacePath, &item.PluginID,
				&item.CreatedAt, &item.UpdatedAt)
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return item, previewSessionMissing()
	}
	return item, err
}

func (s *Service) AuthorizePreviewSessionRead(ctx context.Context, userID, id string) (PreviewSession, error) {
	var item PreviewSession
	if !validPreviewSessionID(id) {
		return item, previewSessionMissing()
	}
	err := s.pool.QueryRow(ctx, `SELECT `+previewSessionColumns+` FROM aib_cp_preview_sessions p
		WHERE p.id = $1 AND (
		    (p.scope IN ('personal', 'machine') AND p.owner_id = $2) OR
		    (p.scope = 'project' AND EXISTS (
		        SELECT 1 FROM aib_cp_project_members m WHERE m.project_id = p.project_id AND m.user_id = $2
		    ))
		)`, id, userID).
		Scan(&item.ID, &item.Scope, &item.OwnerID, &item.ProjectID, &item.MachineID, &item.SourceKind,
			&item.Title, &item.URL, &item.AssetID, &item.AssetName, &item.AssetMediaType, &item.AssetSize,
			&item.AssetPreviewable, &item.AssetSHA256, &item.WorkspaceCwd, &item.WorkspacePath, &item.PluginID,
			&item.CreatedAt, &item.UpdatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return item, previewSessionMissing()
	}
	return item, err
}

func previewSessionChange(scope, userID, projectID string, now time.Time) contract.Change {
	seq := now.UnixMilli()
	if seq <= 0 {
		seq = 1
	}
	if scope == "project" {
		return contract.Change{Kind: "preview_session_project", ID: contract.EntityID(projectID), LastSequence: seq}
	}
	return contract.Change{Kind: "preview_session_personal", ID: contract.EntityID(userID), LastSequence: seq}
}

func (s *Service) CreatePreviewSession(ctx context.Context, p identity.Principal, in CreatePreviewSessionInput, now time.Time) (PreviewSession, error) {
	projectID := strings.TrimSpace(in.ProjectID)
	machineID := strings.TrimSpace(in.MachineID)
	scope := strings.TrimSpace(in.Scope)
	if scope == "" {
		switch {
		case projectID != "":
			scope = "project"
		case machineID != "":
			scope = "machine"
		default:
			scope = "personal"
		}
	}
	if scope != "project" && scope != "machine" && scope != "personal" {
		return PreviewSession{}, invalidPreviewSession("Scope must be project, machine or personal.")
	}
	if scope == "project" && !contract.EntityID(projectID).Valid() {
		return PreviewSession{}, invalidPreviewSession("Project preview sessions require a valid projectId.")
	}
	if scope != "project" && projectID != "" {
		return PreviewSession{}, invalidPreviewSession("Only project preview sessions can specify projectId.")
	}
	if scope == "machine" && !contract.EntityID(machineID).Valid() {
		return PreviewSession{}, invalidPreviewSession("Machine preview sessions require a valid machineId.")
	}
	if scope == "personal" && machineID != "" {
		return PreviewSession{}, invalidPreviewSession("Personal preview sessions without machine scope cannot specify machineId.")
	}
	if machineID != "" && !contract.EntityID(machineID).Valid() {
		return PreviewSession{}, invalidPreviewSession("Invalid machineId.")
	}

	pluginID := strings.TrimSpace(in.PluginID)
	if !validPreviewPluginChoice(pluginID) {
		return PreviewSession{}, invalidPreviewSession("Unsupported preview plugin viewId.")
	}

	sourceKind := strings.TrimSpace(in.SourceKind)
	var normalizedURL, fallbackTitle, cleanRelPath, workspaceCwd string
	var assetMeta AssetMetadata
	var err error
	switch sourceKind {
	case "url":
		normalizedURL, fallbackTitle, err = NormalizePreviewURL(in.URL)
		if err != nil {
			return PreviewSession{}, err
		}
	case "asset":
		if in.ResolvedAsset == nil || !contract.EntityID(in.ResolvedAsset.AssetID).Valid() {
			return PreviewSession{}, invalidPreviewSession("A valid uploaded asset is required.")
		}
		assetMeta = *in.ResolvedAsset
		fallbackTitle = assetMeta.Name
	case "workspace_file":
		if !contract.EntityID(machineID).Valid() {
			return PreviewSession{}, invalidPreviewSession("Workspace file preview sessions require a valid machineId.")
		}
		workspaceCwd = strings.TrimSpace(in.WorkspaceCwd)
		if workspaceCwd == "" || len(workspaceCwd) > 4096 || strings.IndexFunc(workspaceCwd, unicode.IsControl) >= 0 {
			return PreviewSession{}, invalidPreviewSession("Provide a valid workspace directory path.")
		}
		cleanRelPath, fallbackTitle, err = NormalizeWorkspaceRelativePath(in.WorkspacePath)
		if err != nil {
			return PreviewSession{}, err
		}
		if in.ResolvedAsset != nil && contract.EntityID(in.ResolvedAsset.AssetID).Valid() {
			assetMeta = *in.ResolvedAsset
		} else {
			assetMeta.Name = fallbackTitle
		}
	default:
		return PreviewSession{}, invalidPreviewSession("sourceKind must be url, asset or workspace_file.")
	}

	title, err := NormalizePreviewTitle(in.Title, fallbackTitle)
	if err != nil {
		return PreviewSession{}, err
	}

	var out PreviewSession
	err = pgutil.Transact(ctx, s.pool, func(tx pgx.Tx) error {
		lockKey := "owner:" + p.UserID
		if scope == "project" {
			if _, err := s.Identity.AuthorizeProjectWrite(ctx, tx, p, projectID, identity.Editor, now); err != nil {
				return err
			}
			lockKey = "project:" + projectID
		}
		if machineID != "" {
			var machineAllowed bool
			if scope == "project" {
				err = tx.QueryRow(ctx, `SELECT EXISTS (
					SELECT 1 FROM aib_cp_machines m WHERE m.id = $1 AND NOT m.revoked AND (
						m.owner_id = $2 OR
						EXISTS (SELECT 1 FROM aib_cp_workspaces w WHERE w.project_id = $3 AND w.machine_id = $1 AND NOT w.deleted) OR
						EXISTS (SELECT 1 FROM aib_cp_locations l WHERE l.project_id = $3 AND l.machine_id = $1)
					)
				)`, machineID, p.UserID, projectID).Scan(&machineAllowed)
			} else {
				err = tx.QueryRow(ctx, `SELECT EXISTS (
					SELECT 1 FROM aib_cp_machines m WHERE m.id = $1 AND m.owner_id = $2 AND NOT m.revoked
				)`, machineID, p.UserID).Scan(&machineAllowed)
			}
			if err != nil {
				return err
			}
			if !machineAllowed {
				return contract.NewProblem(404, "NOT_FOUND", "The target machine does not exist or is not accessible.")
			}
		}
		if err := pgutil.LockTransactionKey(ctx, tx, "preview-sessions", lockKey); err != nil {
			return err
		}
		var count int
		if scope == "project" {
			err = tx.QueryRow(ctx, `SELECT count(*) FROM aib_cp_preview_sessions WHERE scope='project' AND project_id=$1`, projectID).Scan(&count)
		} else {
			err = tx.QueryRow(ctx, `SELECT count(*) FROM aib_cp_preview_sessions WHERE scope IN ('personal','machine') AND owner_id=$1`, p.UserID).Scan(&count)
		}
		if err != nil {
			return err
		}
		if count >= maxPreviewSessionsPerScope {
			return contract.NewProblem(409, "PREVIEW_SESSION_LIMIT", "Remove an unused preview session before adding more than 200 entries.")
		}
		id := newPreviewSessionID()
		var nullableProject, nullableMachine any
		if projectID != "" {
			nullableProject = projectID
		}
		if machineID != "" {
			nullableMachine = machineID
		}
		err = tx.QueryRow(ctx, `INSERT INTO aib_cp_preview_sessions(
			id, scope, owner_id, project_id, machine_id, source_kind, title, url,
			asset_id, asset_name, asset_media_type, asset_size, asset_previewable, asset_sha256,
			workspace_cwd, workspace_path, plugin_id, created_at, updated_at
		) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$18)
		RETURNING `+previewSessionColumns,
			id, scope, p.UserID, nullableProject, nullableMachine, sourceKind, title, normalizedURL,
			assetMeta.AssetID, assetMeta.Name, assetMeta.MediaType, assetMeta.Size, assetMeta.Previewable, assetMeta.SHA256,
			workspaceCwd, cleanRelPath, pluginID, now).
			Scan(&out.ID, &out.Scope, &out.OwnerID, &out.ProjectID, &out.MachineID, &out.SourceKind,
				&out.Title, &out.URL, &out.AssetID, &out.AssetName, &out.AssetMediaType, &out.AssetSize,
				&out.AssetPreviewable, &out.AssetSHA256, &out.WorkspaceCwd, &out.WorkspacePath, &out.PluginID,
				&out.CreatedAt, &out.UpdatedAt)
		if err != nil {
			return err
		}
		s.publishAfter(ctx, contract.CommittedChanges{previewSessionChange(scope, p.UserID, projectID, now)})
		return nil
	})
	return out, err
}

func (s *Service) RecordPreviewSessionSyncedAsset(ctx context.Context, p identity.Principal, id string, meta AssetMetadata, now time.Time) (PreviewSession, error) {
	var out PreviewSession
	if !validPreviewSessionID(id) {
		return out, previewSessionMissing()
	}
	err := pgutil.Transact(ctx, s.pool, func(tx pgx.Tx) error {
		if err := s.AuthorizePreviewSessionWriteTx(ctx, tx, p, id, now); err != nil {
			return err
		}
		err := tx.QueryRow(ctx, `UPDATE aib_cp_preview_sessions
			SET asset_id=$2, asset_name=$3, asset_media_type=$4, asset_size=$5, asset_previewable=$6, asset_sha256=$7, updated_at=$8
			WHERE id=$1
			RETURNING `+previewSessionColumns,
			id, meta.AssetID, meta.Name, meta.MediaType, meta.Size, meta.Previewable, meta.SHA256, now).
			Scan(&out.ID, &out.Scope, &out.OwnerID, &out.ProjectID, &out.MachineID, &out.SourceKind,
				&out.Title, &out.URL, &out.AssetID, &out.AssetName, &out.AssetMediaType, &out.AssetSize,
				&out.AssetPreviewable, &out.AssetSHA256, &out.WorkspaceCwd, &out.WorkspacePath, &out.PluginID,
				&out.CreatedAt, &out.UpdatedAt)
		if err != nil {
			return err
		}
		s.publishAfter(ctx, contract.CommittedChanges{previewSessionChange(out.Scope, p.UserID, out.ProjectID, now)})
		return nil
	})
	return out, err
}

func (s *Service) UpdatePreviewSession(ctx context.Context, p identity.Principal, id string, in UpdatePreviewSessionInput, now time.Time) (PreviewSession, error) {
	if !validPreviewSessionID(id) {
		return PreviewSession{}, previewSessionMissing()
	}
	if in.Title == nil && in.URL == nil && in.PluginID == nil {
		return PreviewSession{}, invalidPreviewSession("Provide title, url or pluginId to update.")
	}
	var out PreviewSession
	err := pgutil.Transact(ctx, s.pool, func(tx pgx.Tx) error {
		var current PreviewSession
		err := tx.QueryRow(ctx, `SELECT `+previewSessionColumns+` FROM aib_cp_preview_sessions WHERE id=$1 FOR UPDATE`, id).
			Scan(&current.ID, &current.Scope, &current.OwnerID, &current.ProjectID, &current.MachineID, &current.SourceKind,
				&current.Title, &current.URL, &current.AssetID, &current.AssetName, &current.AssetMediaType, &current.AssetSize,
				&current.AssetPreviewable, &current.AssetSHA256, &current.WorkspaceCwd, &current.WorkspacePath, &current.PluginID,
				&current.CreatedAt, &current.UpdatedAt)
		if errors.Is(err, pgx.ErrNoRows) {
			return previewSessionMissing()
		}
		if err != nil {
			return err
		}
		if current.Scope != "project" {
			if current.OwnerID != p.UserID {
				return previewSessionMissing()
			}
		} else {
			if _, err := s.Identity.AuthorizeProjectWrite(ctx, tx, p, current.ProjectID, identity.Editor, now); err != nil {
				return err
			}
		}
		nextURL := current.URL
		fallbackTitle := current.AssetName
		if current.SourceKind == "url" {
			if in.URL != nil {
				nextURL, fallbackTitle, err = NormalizePreviewURL(*in.URL)
				if err != nil {
					return err
				}
			} else if parsed, parseErr := url.Parse(current.URL); parseErr == nil {
				fallbackTitle = parsed.Host
			}
		} else if in.URL != nil {
			return invalidPreviewSession("Only URL preview sessions can update url.")
		}
		nextTitle := current.Title
		if in.Title != nil {
			nextTitle, err = NormalizePreviewTitle(*in.Title, fallbackTitle)
			if err != nil {
				return err
			}
		}
		nextPlugin := current.PluginID
		if in.PluginID != nil {
			nextPlugin = strings.TrimSpace(*in.PluginID)
			if !validPreviewPluginChoice(nextPlugin) {
				return invalidPreviewSession("Unsupported preview plugin viewId.")
			}
		}
		err = tx.QueryRow(ctx, `UPDATE aib_cp_preview_sessions SET title=$2, url=$3, plugin_id=$4, updated_at=$5 WHERE id=$1
			RETURNING `+previewSessionColumns,
			id, nextTitle, nextURL, nextPlugin, now).
			Scan(&out.ID, &out.Scope, &out.OwnerID, &out.ProjectID, &out.MachineID, &out.SourceKind,
				&out.Title, &out.URL, &out.AssetID, &out.AssetName, &out.AssetMediaType, &out.AssetSize,
				&out.AssetPreviewable, &out.AssetSHA256, &out.WorkspaceCwd, &out.WorkspacePath, &out.PluginID,
				&out.CreatedAt, &out.UpdatedAt)
		if err != nil {
			return err
		}
		s.publishAfter(ctx, contract.CommittedChanges{previewSessionChange(out.Scope, p.UserID, out.ProjectID, now)})
		return nil
	})
	return out, err
}

func (s *Service) DeletePreviewSession(ctx context.Context, p identity.Principal, id string, now time.Time) error {
	if !validPreviewSessionID(id) {
		return previewSessionMissing()
	}
	return pgutil.Transact(ctx, s.pool, func(tx pgx.Tx) error {
		var scope, ownerID, projectID string
		err := tx.QueryRow(ctx, `SELECT scope, owner_id, coalesce(project_id, '') FROM aib_cp_preview_sessions WHERE id=$1 FOR UPDATE`, id).
			Scan(&scope, &ownerID, &projectID)
		if errors.Is(err, pgx.ErrNoRows) {
			return previewSessionMissing()
		}
		if err != nil {
			return err
		}
		if scope != "project" {
			if ownerID != p.UserID {
				return previewSessionMissing()
			}
		} else {
			if _, err := s.Identity.AuthorizeProjectWrite(ctx, tx, p, projectID, identity.Editor, now); err != nil {
				return err
			}
		}
		if _, err := tx.Exec(ctx, `DELETE FROM aib_cp_preview_sessions WHERE id=$1`, id); err != nil {
			return err
		}
		s.publishAfter(ctx, contract.CommittedChanges{previewSessionChange(scope, p.UserID, projectID, now)})
		return nil
	})
}
