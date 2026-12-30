package controlhttp

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"io"
	"net/http"
	"path"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/api"
	"github.com/yttydcs/forkself/controller/internal/capabilities/resources"
	"github.com/yttydcs/forkself/controller/internal/capabilities/storage"
	"github.com/yttydcs/forkself/controller/internal/contract"
	"github.com/yttydcs/forkself/controller/internal/control"
	"github.com/yttydcs/forkself/controller/internal/control/workspaces"
	"github.com/yttydcs/forkself/controller/internal/pgutil"
)

func (h *Handler) registerPreviewSessions(r api.Registrar) {
	const base = "/api/v1/preview-sessions"
	h.account(r, "GET "+base, Account, false, func(req *http.Request, a Actor, _ []byte) (int, any, error) {
		if a.PAT {
			return 0, nil, problem(403, "BROWSER_SESSION_REQUIRED", "Preview sessions require an interactive account session.")
		}
		if req.URL.RawQuery != "" {
			return 0, nil, invalid("Preview session lists do not accept query parameters.")
		}
		items, err := h.Control.PreviewSessions(req.Context(), a.Principal.UserID)
		return http.StatusOK, map[string]any{"previewSessions": items}, err
	})
	h.previewSessionWrite(r, "POST "+base, func(req *http.Request, a Actor, raw []byte, acquireAssetLock func()) (int, any, error) {
		if a.PAT {
			return 0, nil, problem(403, "BROWSER_SESSION_REQUIRED", "Preview sessions require an interactive account session.")
		}
		if req.URL.RawQuery != "" {
			return 0, nil, invalid("Preview session creation does not accept query parameters.")
		}
		var in control.CreatePreviewSessionInput
		if err := decode(raw, &in); err != nil {
			return 0, nil, err
		}
		in.ResolvedAsset = nil
		in.Scope = strings.TrimSpace(in.Scope)
		in.ProjectID = strings.TrimSpace(in.ProjectID)
		in.MachineID = strings.TrimSpace(in.MachineID)
		in.SourceKind = strings.TrimSpace(in.SourceKind)
		in.AssetID = strings.TrimSpace(in.AssetID)
		if in.Scope != "" && in.Scope != "project" && in.ProjectID != "" {
			return 0, nil, invalid("Only project preview sessions can specify projectId.")
		}
		ctx := req.Context()
		now := h.now()
		switch in.SourceKind {
		case "url":
		case "asset":
			if h.Assets == nil {
				return 0, nil, problem(503, "STORAGE_DISABLED", "File storage is unavailable.")
			}
			if !contract.EntityID(in.AssetID).Valid() {
				return 0, nil, invalid("Provide a valid assetId.")
			}
			asset, _, err := h.Assets(ctx, in.AssetID, false)
			if err != nil {
				return 0, nil, err
			}
			if in.ProjectID != "" {
				if asset.ProjectID != in.ProjectID {
					return 0, nil, missing()
				}
			} else if asset.ProjectID != "" || asset.OwnerID != a.Principal.UserID {
				return 0, nil, missing()
			}
			in.ResolvedAsset = &control.AssetMetadata{
				AssetID:     asset.AssetID,
				Name:        asset.Name,
				MediaType:   asset.MediaType,
				Size:        asset.Size,
				Previewable: asset.Previewable,
			}
		case "workspace_file":
			cleanRel, _, err := control.NormalizeWorkspaceRelativePath(in.WorkspacePath)
			if err != nil {
				return 0, nil, err
			}
			endpoint, err := h.authorizePreviewWorkspaceEndpoint(ctx, a, in.ProjectID, in.MachineID, strings.TrimSpace(in.WorkspaceCwd), now)
			if err != nil {
				return 0, nil, err
			}
			if endpoint.Instance != "" && h.WorkspaceFiles != nil && h.FileAssets != nil {
				if meta, syncErr := h.pullPreviewWorkspaceAsset(ctx, a.Principal.UserID, in.ProjectID, endpoint, cleanRel, "", "", now, acquireAssetLock); syncErr == nil {
					in.ResolvedAsset = &meta
				}
			}
		default:
			return 0, nil, invalid("sourceKind must be url, asset or workspace_file.")
		}
		item, err := h.Control.CreatePreviewSession(ctx, a.Principal, in, now)
		return http.StatusCreated, map[string]any{"previewSession": item}, err
	})
	h.previewSessionWrite(r, "POST "+base+"/{id}/sync", func(req *http.Request, a Actor, raw []byte, acquireAssetLock func()) (int, any, error) {
		if a.PAT {
			return 0, nil, problem(403, "BROWSER_SESSION_REQUIRED", "Preview sessions require an interactive account session.")
		}
		if req.URL.RawQuery != "" {
			return 0, nil, invalid("Preview session sync does not accept query parameters.")
		}
		if err := decode(raw, &struct{}{}); err != nil {
			return 0, nil, err
		}
		ctx := req.Context()
		now := h.now()
		current, err := h.Control.AuthorizePreviewSessionRead(ctx, a.Principal.UserID, req.PathValue("id"))
		if err != nil {
			return 0, nil, err
		}
		if current.SourceKind != "workspace_file" {
			return http.StatusOK, map[string]any{"previewSession": current}, nil
		}
		if h.WorkspaceFiles == nil || h.FileAssets == nil {
			return 0, nil, problem(503, "STORAGE_DISABLED", "Workspace file preview requires the Node storage relay.")
		}
		endpoint, err := h.authorizePreviewWorkspaceEndpoint(ctx, a, current.ProjectID, current.MachineID, current.WorkspaceCwd, now)
		if err != nil {
			return 0, nil, err
		}
		if endpoint.Instance == "" {
			return 0, nil, problem(409, "MACHINE_OFFLINE", "目标设备当前离线，上线后即可刷新同步文件。")
		}
		meta, err := h.pullPreviewWorkspaceAsset(ctx, a.Principal.UserID, current.ProjectID, endpoint, current.WorkspacePath, current.AssetID, current.AssetSHA256, now, acquireAssetLock)
		if err != nil {
			return 0, nil, err
		}
		if meta.AssetID == current.AssetID && meta.SHA256 == current.AssetSHA256 {
			return http.StatusOK, map[string]any{"previewSession": current}, nil
		}
		updated, err := h.Control.RecordPreviewSessionSyncedAsset(ctx, a.Principal.UserID, current.ID, meta, now)
		return http.StatusOK, map[string]any{"previewSession": updated}, err
	})
	h.account(r, "PATCH "+base+"/{id}", Account, true, func(req *http.Request, a Actor, raw []byte) (int, any, error) {
		if a.PAT {
			return 0, nil, problem(403, "BROWSER_SESSION_REQUIRED", "Preview sessions require an interactive account session.")
		}
		if req.URL.RawQuery != "" {
			return 0, nil, invalid("Preview session updates do not accept query parameters.")
		}
		var in control.UpdatePreviewSessionInput
		if err := decode(raw, &in); err != nil {
			return 0, nil, err
		}
		item, err := h.Control.UpdatePreviewSession(req.Context(), a.Principal, req.PathValue("id"), in, h.now())
		return http.StatusOK, map[string]any{"previewSession": item}, err
	})
	h.account(r, "DELETE "+base+"/{id}", Account, true, func(req *http.Request, a Actor, raw []byte) (int, any, error) {
		if a.PAT {
			return 0, nil, problem(403, "BROWSER_SESSION_REQUIRED", "Preview sessions require an interactive account session.")
		}
		if req.URL.RawQuery != "" {
			return 0, nil, invalid("Preview session deletion does not accept query parameters.")
		}
		if err := decode(raw, &struct{}{}); err != nil {
			return 0, nil, err
		}
		err := h.Control.DeletePreviewSession(req.Context(), a.Principal, req.PathValue("id"), h.now())
		return http.StatusOK, map[string]bool{"ok": true}, err
	})
	r.HandleHTTP("GET "+base+"/{id}/content", func(w http.ResponseWriter, req *http.Request) {
		w.Header().Set("Vary", "Cookie")
		a, err := h.Actor(req, "")
		if err != nil {
			api.WriteError(w, err)
			return
		}
		if a.PAT || a.Principal.UserID == "" {
			api.WriteError(w, problem(403, "BROWSER_SESSION_REQUIRED", "Preview sessions require an interactive account session."))
			return
		}
		for k := range req.URL.Query() {
			if k != "preview" && k != "download" && k != "v" {
				api.WriteError(w, invalid("Unsupported preview session content query parameter."))
				return
			}
		}
		current, err := h.Control.AuthorizePreviewSessionRead(req.Context(), a.Principal.UserID, req.PathValue("id"))
		if err != nil {
			api.WriteError(w, err)
			return
		}
		if current.AssetID == "" || h.Assets == nil {
			api.WriteError(w, missing())
			return
		}
		h.downloadAttachment(w, req, current.AssetID)
	})
}

func (h *Handler) previewSessionWrite(r api.Registrar, pattern string, endpoint func(*http.Request, Actor, []byte, func()) (int, any, error)) {
	r.Handle(pattern, controlJSON, func(w http.ResponseWriter, req *http.Request, raw []byte) {
		actor, err := h.Actor(req, "")
		if err != nil {
			api.WriteError(w, err)
			return
		}
		locked := false
		defer func() {
			if locked {
				h.FileAssets.Unlock()
			}
		}()
		acquireAssetLock := func() {
			if !locked && h.FileAssets != nil {
				h.FileAssets.Lock()
				locked = true
			}
		}
		response, err := h.mutation.Execute(req.Context(), req, actor.Principal.UserID, raw, h.now(),
			func(ctx context.Context, tx pgx.Tx) error { return h.requireScope(ctx, tx, req, actor, Account, raw) },
			func(ctx context.Context) (int, any, error) {
				return endpoint(req.WithContext(ctx), actor, raw, acquireAssetLock)
			})
		if locked {
			h.FileAssets.Unlock()
			locked = false
		}
		respond(w, response.Status, response.Body, err)
	})
}

func (h *Handler) authorizePreviewWorkspaceEndpoint(
	ctx context.Context,
	a Actor,
	projectID, machineID, cwd string,
	now time.Time,
) (storage.WorkspaceEndpoint, error) {
	var ep storage.WorkspaceEndpoint
	if !contract.EntityID(machineID).Valid() || cwd == "" {
		return ep, invalid("Provide a valid machineId and workspaceCwd.")
	}
	userID := a.Principal.UserID
	if projectID != "" {
		candidates, err := h.Control.Workspaces.List(ctx, userID, projectID)
		if err != nil {
			return ep, err
		}
		var matched workspaces.Record
		for _, c := range candidates {
			if c.MachineID == machineID && (contract.MachinePathWithin(cwd, c.Path, false) || contract.MachinePathWithin(cwd, c.Path, true)) {
				matched = c
				break
			}
		}
		if matched.ID != "" {
			var replica control.FileReplica
			err = pgutil.WithTransaction(ctx, h.mutation.Pool, func(ctx context.Context, tx pgx.Tx) error {
				var e error
				replica, e = control.ResolveFileReplica(ctx, tx, matched, nil)
				return e
			})
			if err == nil {
				replica.Endpoint.Base = cwd
				return replica.Endpoint, nil
			}
			// Allow creating the reference even while the machine is offline; sync will run on open.
			return storage.WorkspaceEndpoint{Machine: machineID, Base: cwd}, nil
		}
		locations, err := h.Control.Identity.Locations(ctx, a.Principal, projectID, now)
		if err != nil {
			return ep, err
		}
		allowedLoc := false
		for _, loc := range locations {
			if loc.MachineID == machineID && (contract.MachinePathWithin(cwd, loc.Cwd, false) || contract.MachinePathWithin(cwd, loc.Cwd, true)) {
				allowedLoc = true
				break
			}
		}
		if !allowedLoc {
			return ep, missing()
		}
		var instance string
		_ = h.mutation.Pool.QueryRow(ctx, `SELECT coalesce(instance_id, '') FROM aib_cp_machines WHERE id=$1 AND NOT revoked`, machineID).Scan(&instance)
		return storage.WorkspaceEndpoint{Machine: machineID, Instance: instance, Base: cwd}, nil
	}

	m, err := h.Control.Fleet.Machine(ctx, userID, machineID, now)
	if err != nil {
		return ep, err
	}
	if m.OwnerID != userID || m.Revoked {
		return ep, missing()
	}
	isWin := m.OS == "windows"
	allowed := false
	for _, root := range m.Roots {
		if contract.MachinePathWithin(cwd, root, isWin) {
			allowed = true
			break
		}
	}
	if !allowed {
		personalWs, _ := h.Control.Workspaces.List(ctx, userID, "")
		for _, c := range personalWs {
			if c.MachineID == machineID && contract.MachinePathWithin(cwd, c.Path, isWin) {
				allowed = true
				break
			}
		}
	}
	if !allowed {
		return ep, problem(403, "WORKSPACE_PATH_FORBIDDEN", "该文件路径不在目标设备的授权工作区目录内。")
	}
	instance := ""
	if m.Online {
		instance = m.InstanceID
	}
	return storage.WorkspaceEndpoint{Machine: machineID, Instance: instance, Base: cwd}, nil
}

func (h *Handler) pullPreviewWorkspaceAsset(
	ctx context.Context,
	ownerID, projectID string,
	endpoint storage.WorkspaceEndpoint,
	cleanRelPath, existingAssetID, existingSHA string,
	now time.Time,
	acquireAssetLock func(),
) (control.AssetMetadata, error) {
	var meta control.AssetMetadata
	syncCtx, cancel := context.WithTimeout(ctx, 45*time.Second)
	defer cancel()

	files, _, err := h.WorkspaceFiles.Manifest(syncCtx, endpoint, cleanRelPath)
	if err != nil {
		return meta, err
	}
	if len(files) != 1 || files[0].Path != cleanRelPath {
		return meta, problem(404, "WORKSPACE_FILE_NOT_FOUND", "工作区中未找到该文件，请确认路径是否存在且不是目录。")
	}
	file := files[0]
	fileName := path.Base(cleanRelPath)
	if !resources.ValidFilename(fileName) {
		return meta, invalid("Unsupported filename for preview.")
	}
	if file.Size > h.FileAssets.Limits().MaxAssetBytes {
		return meta, problem(413, "RESOURCE_TOO_LARGE", "工作区文件超出平台单个附件大小限制。")
	}
	if existingAssetID != "" && existingSHA != "" && file.SHA256 == existingSHA && h.Assets != nil {
		if existing, _, lookupErr := h.Assets(syncCtx, existingAssetID, false); lookupErr == nil {
			return control.AssetMetadata{
				AssetID:     existing.AssetID,
				Name:        existing.Name,
				MediaType:   existing.MediaType,
				Size:        existing.Size,
				Previewable: existing.Previewable,
				SHA256:      existingSHA,
			}, nil
		}
	}

	reader, err := h.WorkspaceFiles.ReadWorkspace(syncCtx, endpoint, file)
	if err != nil {
		return meta, err
	}
	data, readErr := io.ReadAll(io.LimitReader(reader, file.Size+1))
	closeErr := reader.Close()
	if readErr != nil || closeErr != nil {
		return meta, problem(502, "WORKSPACE_READ_FAILED", "读取设备工作区文件失败，请重试。")
	}
	sum := sha256.Sum256(data)
	gotSHA := hex.EncodeToString(sum[:])
	if int64(len(data)) != file.Size || gotSHA != file.SHA256 {
		return meta, problem(409, "FILE_CHANGED", "工作区文件在读取过程中发生变化，请重试。")
	}

	if !h.FileAssets.AcquireWriteSlot() {
		return meta, problem(429, "RESOURCE_BUSY", "其他文件正在写入，请稍后重试。")
	}
	defer h.FileAssets.ReleaseWriteSlot()

	assetID := newID("asset_")
	err = pgutil.WithTransaction(syncCtx, h.mutation.Pool, func(ctx context.Context, tx pgx.Tx) error {
		if acquireAssetLock != nil {
			acquireAssetLock()
		} else {
			h.FileAssets.Lock()
			defer h.FileAssets.Unlock()
		}
		saved, saveErr := h.FileAssets.SaveIncomingAssets(ctx, tx, ownerID, projectID, []resources.IncomingAsset{
			{ID: assetID, Name: fileName, Content: data},
		}, now)
		if saveErr != nil {
			return saveErr
		}
		if len(saved) == 1 {
			meta = control.AssetMetadata{
				AssetID:     saved[0].ID,
				Name:        saved[0].Name,
				MediaType:   saved[0].MediaType,
				Size:        saved[0].Size,
				Previewable: resources.Previewable(saved[0].MediaType),
				SHA256:      gotSHA,
			}
		}
		return nil
	})
	if err != nil {
		return meta, err
	}
	if meta.AssetID == "" && h.Assets != nil {
		if stored, _, lookupErr := h.Assets(syncCtx, assetID, false); lookupErr == nil {
			meta = control.AssetMetadata{
				AssetID:     stored.AssetID,
				Name:        stored.Name,
				MediaType:   stored.MediaType,
				Size:        stored.Size,
				Previewable: stored.Previewable,
				SHA256:      gotSHA,
			}
		}
	}
	return meta, nil
}
