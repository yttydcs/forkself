package controlhttp

import (
	"context"
	"net/http"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/api"
	"github.com/yttydcs/forkself/controller/internal/capabilities/resources"
	"github.com/yttydcs/forkself/controller/internal/contract"
	"github.com/yttydcs/forkself/controller/internal/control/sessions"
	"github.com/yttydcs/forkself/controller/internal/pgutil"
)

const reviewPath = "/api/v1/sessions/{id}/attachments/{assetId}/review"

func (h *Handler) registerAttachmentReviews(r api.Registrar) {
	r.HandleHTTP("GET "+reviewPath, h.readOwnerReview)
	r.HandleHTTP("GET "+reviewPath+"/content", h.readOwnerReview)
	h.account(r, "POST "+reviewPath+"/notes", SessionOwner, true, h.addOwnerReviewNote)
	h.account(r, "POST "+reviewPath+"/notes/{noteId}/resolve", SessionOwner, true, h.resolveReviewNote)
	h.account(r, "POST "+reviewPath+"/invites", SessionOwner, true, h.createReviewInvite)
	h.account(r, "POST "+reviewPath+"/invites/{inviteId}/revoke", SessionOwner, true, h.revokeReviewInvite)

	r.HandleHTTP("GET /api/v1/attachment-reviews/view", h.readGuestReview)
	r.HandleHTTP("GET /api/v1/attachment-reviews/content", h.readGuestReview)
	r.Handle("POST /api/v1/attachment-reviews/notes", api.BodyPolicy{Limit: 16 << 10, RequireJSON: true}, h.addGuestReviewNote)
}

func (h *Handler) ownerReview(req *http.Request, a Actor) (sessions.ReviewTarget, sessions.Attachment, error) {
	var target sessions.ReviewTarget
	if req.Header.Get("X-Share-View-Token") != "" || req.URL.Query().Has("viewToken") {
		return target, sessions.Attachment{}, missing()
	}
	v, err := h.Control.Sessions.View(req.Context(), h.Viewer(a, ""), req.PathValue("id"), h.now())
	if err != nil {
		return target, sessions.Attachment{}, err
	}
	if v.OwnerID != a.Principal.UserID || v.ResidentScope == "system" {
		return target, sessions.Attachment{}, missing()
	}
	target = sessions.ReviewTarget{SessionID: v.ID, OwnerID: v.OwnerID, ProjectID: v.ProjectID, AssetID: req.PathValue("assetId")}
	file, err := h.reviewFile(req.Context(), target, v.LastSequence)
	return target, file, err
}

func (h *Handler) reviewFile(ctx context.Context, target sessions.ReviewTarget, through int64) (sessions.Attachment, error) {
	if !contract.EntityID(target.AssetID).Valid() {
		return sessions.Attachment{}, missing()
	}
	asset, _, err := h.Assets(ctx, target.AssetID, false)
	if err != nil {
		return sessions.Attachment{}, err
	}
	if asset.ProjectID != target.ProjectID || target.ProjectID == "" && asset.OwnerID != target.OwnerID {
		return sessions.Attachment{}, missing()
	}
	// A screenshot can be reviewed before it is sent to the model. Limit that
	// exception to verified raster uploads belonging to this owner and session.
	if asset.Previewable && asset.OwnerID == target.OwnerID && asset.SessionID == target.SessionID {
		return asset.Attachment, nil
	}
	visible, err := h.Control.Sessions.AttachmentVisible(ctx, target.SessionID, target.AssetID, through)
	if err != nil {
		return sessions.Attachment{}, err
	}
	if !visible {
		return sessions.Attachment{}, missing()
	}
	return asset.Attachment, nil
}

func (h *Handler) readOwnerReview(w http.ResponseWriter, req *http.Request) {
	a, err := h.Actor(req, "")
	if err != nil {
		api.WriteError(w, err)
		return
	}
	target, file, err := h.ownerReview(req, a)
	if err != nil {
		api.WriteError(w, err)
		return
	}
	if strings.HasSuffix(req.Pattern, "/content") {
		h.downloadAttachment(w, req, target.AssetID)
		return
	}
	notes, err := h.Control.Sessions.ReviewNotes(req.Context(), target)
	if err != nil {
		api.WriteError(w, err)
		return
	}
	invites, err := h.Control.Sessions.ReviewInvites(req.Context(), target, h.now())
	respond(w, 200, map[string]any{"file": file, "notes": notes, "invites": invites}, err)
}

func matchesReviewDocument(file sessions.Attachment, kind string) bool {
	mediaType, _, _ := strings.Cut(file.MediaType, ";")
	mediaType = strings.ToLower(strings.TrimSpace(mediaType))
	var officeType string
	switch kind {
	case "web", "source":
		if file.Size < 0 || file.Size > 1<<20 {
			return false
		}
		name := strings.ToLower(file.Name)
		if mediaType == "image/svg+xml" || strings.HasSuffix(name, ".svg") {
			return kind == "source" && api.SVGPreview(name, mediaType, file.Size)
		}
		text := api.TextPreview(name, mediaType, file.Size)
		if kind == "web" {
			return text && ((mediaType == "text/html" && !strings.Contains(name, ".")) ||
				strings.HasSuffix(name, ".html") || strings.HasSuffix(name, ".htm"))
		}
		return text
	case "pdf":
		return mediaType == "application/pdf"
	case "xlsx":
		officeType = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
	case "docx":
		officeType = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
	case "pptx":
		officeType = "application/vnd.openxmlformats-officedocument.presentationml.presentation"
	default:
		return false
	}
	return strings.HasSuffix(strings.ToLower(file.Name), "."+kind) && (mediaType == "application/zip" || mediaType == officeType)
}

func validateReviewAnchor(file sessions.Attachment, in sessions.ReviewNoteInput) error {
	model := resources.ModelPreview(file.MediaType, file.Size)
	if in.Region != nil {
		if doc := in.Region.Document; doc != nil {
			if in.Region.Model != nil || in.Quote != "" || !matchesReviewDocument(file, doc.Kind) {
				return invalid("Use a document position matching this file, without a model point or separate quotation.")
			}
			return nil
		}
		if model && in.Region.Model == nil {
			return invalid("A model annotation requires a surface point and camera view.")
		}
		if !model && (in.Region.Model != nil || (!file.Previewable && !api.SVGPreview(file.Name, file.MediaType, file.Size))) {
			return invalid("Use an image position on an image or a model point on a model.")
		}
	}
	if in.Quote != "" && (file.Previewable || model) {
		return invalid("Use a position instead of a text quotation on an image or model.")
	}
	return nil
}

func (h *Handler) addOwnerReviewNote(req *http.Request, a Actor, raw []byte) (int, any, error) {
	var in sessions.ReviewNoteInput
	if err := decode(raw, &in); err != nil {
		return 0, nil, err
	}
	target, file, err := h.ownerReview(req, a)
	if err != nil {
		return 0, nil, err
	}
	if err := validateReviewAnchor(file, in); err != nil {
		return 0, nil, err
	}
	user, err := h.Control.Identity.User(req.Context(), target.OwnerID)
	if err != nil {
		return 0, nil, err
	}
	name := strings.TrimSpace(user.Name)
	if name == "" {
		name = "所有者"
	}
	note, err := h.Control.Sessions.AddReviewNote(req.Context(), target, name, "", in, h.now())
	return 201, map[string]any{"note": note}, err
}

func (h *Handler) resolveReviewNote(req *http.Request, a Actor, raw []byte) (int, any, error) {
	var in struct {
		Resolved *bool `json:"resolved"`
	}
	if err := decode(raw, &in); err != nil {
		return 0, nil, err
	}
	if in.Resolved == nil {
		return 0, nil, invalid("Specify whether the note is resolved.")
	}
	target, _, err := h.ownerReview(req, a)
	if err != nil {
		return 0, nil, err
	}
	note, err := h.Control.Sessions.ResolveReviewNote(req.Context(), target, req.PathValue("noteId"), *in.Resolved)
	return 200, map[string]any{"note": note}, err
}

func (h *Handler) createReviewInvite(req *http.Request, a Actor, raw []byte) (int, any, error) {
	var in sessions.ReviewInviteInput
	if err := decode(raw, &in); err != nil {
		return 0, nil, err
	}
	target, _, err := h.ownerReview(req, a)
	if err != nil {
		return 0, nil, err
	}
	invite, token, err := h.Control.Sessions.CreateReviewInvite(req.Context(), target, in, h.now())
	return 201, map[string]any{"invite": invite, "token": token}, err
}

func (h *Handler) revokeReviewInvite(req *http.Request, a Actor, raw []byte) (int, any, error) {
	if err := decode(raw, &struct{}{}); err != nil {
		return 0, nil, err
	}
	target, _, err := h.ownerReview(req, a)
	if err != nil {
		return 0, nil, err
	}
	err = h.Control.Sessions.RevokeReviewInvite(req.Context(), target, req.PathValue("inviteId"), h.now())
	return 200, map[string]bool{"revoked": true}, err
}

type reviewVisitor struct {
	sessions.ReviewVisitor
	actor Actor
}

func (h *Handler) reviewVisitor(req *http.Request) (reviewVisitor, error) {
	var visitor reviewVisitor
	tokens := req.Header.Values("X-Share-View-Token")
	if len(tokens) != 1 || len(tokens[0]) != len("arvtok_")+32 || !(strings.HasPrefix(tokens[0], "arvtok_") || strings.HasPrefix(tokens[0], "arptok_")) {
		return visitor, problem(401, "REVIEW_TOKEN_REQUIRED", "Provide a file invitation in X-Share-View-Token.")
	}
	clients := req.Header.Values("X-AIBuilder-Client")
	if len(clients) != 1 || !api.ValidUUIDKey(clients[0]) {
		return visitor, invalid("Provide a unique page UUID in X-AIBuilder-Client and reuse it until reloading.")
	}
	visitor.Token, visitor.ClientID = tokens[0], clients[0]
	if strings.HasPrefix(visitor.Token, "arptok_") {
		a, err := h.Actor(req, "")
		if err != nil {
			return visitor, err
		}
		visitor.actor = a
		visitor.UserID = a.Principal.UserID
	} else if req.Method == http.MethodPost {
		if err := h.BrowserRequest(req, true, false); err != nil {
			return visitor, err
		}
	}
	return visitor, nil
}

func (h *Handler) reviewAccess(ctx context.Context, tx pgx.Tx, visitor reviewVisitor, open, comment bool) (sessions.ReviewAccess, sessions.Attachment, error) {
	if visitor.UserID != "" {
		if _, err := h.Viewer(visitor.actor, "")(ctx, tx); err != nil {
			return sessions.ReviewAccess{}, sessions.Attachment{}, err
		}
	}
	grant, err := h.Control.Sessions.ReviewAccessTx(ctx, tx, visitor.ReviewVisitor, open, comment, h.now())
	if err != nil {
		return grant, sessions.Attachment{}, err
	}
	file, err := h.reviewFile(ctx, grant.Target, grant.Through)
	return grant, file, err
}

func (h *Handler) readGuestReview(w http.ResponseWriter, req *http.Request) {
	visitor, err := h.reviewVisitor(req)
	if err != nil {
		api.WriteError(w, err)
		return
	}
	content := strings.HasSuffix(req.Pattern, "/content")
	var file sessions.Attachment
	var body map[string]any
	// Hold the invitation lock until the note snapshot is read. A visitor may
	// never see private notes created after revocation during the same request.
	err = pgutil.WithTransaction(req.Context(), h.mutation.Pool, func(ctx context.Context, tx pgx.Tx) error {
		var grant sessions.ReviewAccess
		var err error
		grant, file, err = h.reviewAccess(ctx, tx, visitor, !content, false)
		if err != nil || content {
			return err
		}
		notes := grant.Snapshot
		if notes == nil {
			notes, err = h.Control.Sessions.ReviewNotes(ctx, grant.Target)
			if err != nil {
				return err
			}
		}
		body = map[string]any{"file": file, "notes": notes, "permission": grant.Permission}
		return nil
	})
	if err != nil {
		api.WriteError(w, err)
		return
	}
	if content {
		h.downloadAttachment(w, req, file.AssetID)
		return
	}
	api.WriteJSON(w, 200, body)
}

func decodeVisitorNote(raw []byte, project bool) (sessions.ReviewNoteInput, string, error) {
	if project {
		var in sessions.ReviewNoteInput
		err := decode(raw, &in)
		return in, "", err
	}
	var in struct {
		sessions.ReviewNoteInput
		Author string `json:"author"`
	}
	if err := decode(raw, &in); err != nil {
		return in.ReviewNoteInput, "", err
	}
	in.Author = strings.TrimSpace(in.Author)
	if in.Author == "" || utf8.RuneCountInString(in.Author) > 40 || strings.IndexFunc(in.Author, unicode.IsControl) != -1 {
		return in.ReviewNoteInput, "", invalid("Provide a visitor name of 1–40 characters without control characters.")
	}
	return in.ReviewNoteInput, "访客 · " + in.Author, nil
}

func (h *Handler) addGuestReviewNote(w http.ResponseWriter, req *http.Request, raw []byte) {
	visitor, err := h.reviewVisitor(req)
	if err != nil {
		api.WriteError(w, err)
		return
	}
	in, author, err := decodeVisitorNote(raw, visitor.UserID != "")
	if err != nil {
		api.WriteError(w, err)
		return
	}
	var grant sessions.ReviewAccess
	actor := "attachment-review:" + digest([]byte(visitor.Token+"\n"+visitor.UserID))
	out, err := h.mutation.Execute(req.Context(), req, actor, raw, h.now(),
		func(ctx context.Context, tx pgx.Tx) error {
			var err error
			var file sessions.Attachment
			grant, file, err = h.reviewAccess(ctx, tx, visitor, false, true)
			if err != nil {
				return err
			}
			return validateReviewAnchor(file, in)
		}, func(ctx context.Context) (int, any, error) {
			if visitor.UserID != "" {
				user, err := h.Control.Identity.User(ctx, visitor.UserID)
				if err != nil {
					return 0, nil, err
				}
				author = strings.TrimSpace(user.Name)
				if author == "" {
					author = "项目成员"
				}
			}
			note, err := h.Control.Sessions.AddReviewNote(ctx, grant.Target, author, grant.InviteID, in, h.now())
			return 201, map[string]any{"note": note}, err
		})
	respond(w, out.Status, out.Body, err)
}
