package controlhttp

import (
	"context"
	"net/http"

	"github.com/yttydcs/forkself/controller/internal/api"
	"github.com/yttydcs/forkself/controller/internal/contract"
	"github.com/yttydcs/forkself/controller/internal/control/sessions"
)

type Asset struct {
	sessions.Attachment
	OwnerID, ProjectID, SessionID string
}

type AssetLookup func(ctx context.Context, id string, content bool) (Asset, []byte, error)

func (h *Handler) resolveAttachments(ctx context.Context, owner, project string, ids []sessions.Attachment) ([]sessions.Attachment, error) {
	if len(ids) > 16 {
		return nil, invalid("Attach at most 16 files to a message.")
	}
	out := make([]sessions.Attachment, 0, len(ids))
	seen := map[string]bool{}
	var bytes int64
	for _, v := range ids {
		if !contract.EntityID(v.AssetID).Valid() || seen[v.AssetID] {
			return nil, invalid("Attachment IDs must be valid and unique.")
		}
		a, _, err := h.Assets(ctx, v.AssetID, false)
		if err != nil {
			return nil, err
		}
		if a.ProjectID != project || project == "" && a.OwnerID != owner {
			return nil, missing()
		}
		seen[v.AssetID] = true
		bytes += a.Size
		if bytes > 64<<20 {
			return nil, problem(413, "ATTACHMENTS_TOO_LARGE", "Attachments exceed 64 MiB.")
		}
		out = append(out, a.Attachment)
	}
	return out, nil
}

func (h *Handler) registerAttachments(r api.Registrar) {
	h.registerAttachmentReviews(r)
	r.HandleHTTP("POST /api/v1/runtime/files/deliver", h.deliverFile)
	r.Handle("POST /api/v1/sessions/{id}/attachments/fetch", controlJSON, h.fetchAttachment)
	r.HandleHTTP("POST /api/v1/node/commands/{commandId}/attachment", h.uploadFetchedAttachment)
	r.HandleHTTP("GET /api/v1/sessions/{id}/attachments/{assetId}", func(w http.ResponseWriter, req *http.Request) {
		actor, err := h.Actor(req, "")
		if err != nil {
			api.WriteError(w, err)
			return
		}
		id, asset := req.PathValue("id"), req.PathValue("assetId")
		token := req.Header.Get("X-Share-View-Token")
		if q := req.URL.Query().Get("viewToken"); q != "" {
			if token != "" && token != q {
				api.WriteError(w, invalid("Conflicting share view tokens."))
				return
			}
			token = q
		}
		view, err := h.Control.Sessions.View(req.Context(), h.Viewer(actor, token), id, h.now())
		if err != nil {
			api.WriteError(w, err)
			return
		}
		present, err := h.Control.Sessions.AttachmentVisible(req.Context(), id, asset, view.LastSequence)
		if err != nil {
			api.WriteError(w, err)
			return
		}
		if !present {
			api.WriteError(w, missing())
			return
		}
		if req.URL.Query().Get("metadata") == "1" {
			entry, _, err := h.Assets(req.Context(), asset, false)
			if err != nil {
				api.WriteError(w, err)
				return
			}
			response := map[string]any{"attachment": entry.Attachment}
			if markdownName(entry.Name) && entry.Size <= 1<<20 {
				info, err := h.Control.Sessions.MarkdownImages(req.Context(), id, asset, view.LastSequence)
				if err != nil {
					api.WriteError(w, err)
					return
				}
				if token != "" || view.OwnerID != actor.Principal.UserID || view.ArchivedAt != nil {
					info.SourceEventID = ""
				}
				if info.SourceEventID != "" || len(info.Images) > 0 {
					response["markdown"] = info
				}
			}
			api.WriteJSON(w, http.StatusOK, response)
			return
		}
		h.downloadAttachment(w, req, asset)
	})
	r.HandleHTTP("GET /api/v1/node/commands/{commandId}/attachments/{assetId}", func(w http.ResponseWriter, req *http.Request) {
		id, asset := req.PathValue("commandId"), req.PathValue("assetId")
		machine, err := h.Control.Sessions.AttachmentMachine(req.Context(), id, asset)
		if err != nil {
			api.WriteError(w, err)
			return
		}
		req.SetPathValue("id", machine)
		n, err := h.Node(req)
		if err == nil {
			_, err = h.Control.Fleet.CommandTarget(req.Context(), n, id, h.now())
		}
		if err != nil {
			api.WriteError(w, err)
			return
		}
		h.downloadAttachment(w, req, asset)
	})
}
func (h *Handler) downloadAttachment(w http.ResponseWriter, r *http.Request, id string) {
	asset, raw, err := h.Assets(r.Context(), id, true)
	if err != nil {
		api.WriteError(w, err)
		return
	}
	api.ServeAssetContent(w, r, asset.Name, asset.MediaType, raw, asset.Previewable)
}
