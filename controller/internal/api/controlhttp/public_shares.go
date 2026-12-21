package controlhttp

import (
	"context"
	"net/http"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/api"
	"github.com/yttydcs/forkself/controller/internal/api/stream"
	"github.com/yttydcs/forkself/controller/internal/contract"
	"github.com/yttydcs/forkself/controller/internal/control/sessions"
)

type publicViewer struct {
	ShareToken    string `json:"shareToken"`
	VisitorID     string `json:"visitorId"`
	VisitorName   string `json:"visitorName,omitempty"`
	TabID         string `json:"tabId,omitempty"`
	ViewToken     string `json:"viewToken"`
	AfterSequence int64  `json:"afterSequence,omitempty"`
	FocusSequence int64  `json:"focusSequence,omitempty"`
	Leave         bool   `json:"leave,omitempty"`
}

func (h *Handler) registerPublicShares(r api.Registrar) {
	r.Handle("POST /api/v1/sessions/{id}/presence", api.BodyPolicy{Limit: 4096, EmptyObject: true}, h.sessionPresence)
	r.Handle("POST /api/v1/public-shares/poll", controlJSON, func(w http.ResponseWriter, req *http.Request, raw []byte) {
		if err := h.BrowserRequest(req, true, false); err != nil {
			api.WriteError(w, err)
			return
		}
		var in publicViewer
		if err := decode(raw, &in); err != nil {
			api.WriteError(w, err)
			return
		}
		value, err := h.publicHistory(req, in)
		respond(w, 200, value, err)
	})
	r.HandleHTTP("GET /api/v1/public-shares/attachments/{assetId}", func(w http.ResponseWriter, req *http.Request) {
		q := req.URL.Query()
		viewer := publicViewer{ShareToken: q.Get("shareToken"), VisitorID: q.Get("visitorId"), ViewToken: q.Get("viewToken")}
		source, err := h.publicSession(req, viewer)
		if err != nil {
			api.WriteError(w, err)
			return
		}
		ok, err := h.Control.Sessions.AttachmentVisible(req.Context(), source.ID, req.PathValue("assetId"), source.LastSequence)
		if err != nil {
			api.WriteError(w, err)
			return
		}
		if !ok {
			api.WriteError(w, missing())
			return
		}
		h.downloadAttachment(w, req, req.PathValue("assetId"))
	})
}

func (v publicViewer) verify() sessions.VerifyViewer {
	return func(context.Context, pgx.Tx) (sessions.Viewer, error) {
		return sessions.Viewer{ViewToken: v.ViewToken, UserID: "public:" + v.VisitorID}, nil
	}
}
func (h *Handler) publicSession(r *http.Request, v publicViewer) (sessions.View, error) {
	id, err := h.Control.Sessions.PublicSessionID(r.Context(), v.ShareToken, v.ViewToken, "public:"+v.VisitorID, h.now())
	if err != nil {
		return sessions.View{}, err
	}
	return h.Control.Sessions.View(r.Context(), v.verify(), id, h.now())
}
func (h *Handler) publicHistory(r *http.Request, v publicViewer) (map[string]any, error) {
	if v.AfterSequence < 0 || v.FocusSequence < 0 || v.TabID != "" && !contract.EntityID(v.TabID).Valid() {
		return nil, invalid("Public session cursors must be nonnegative.")
	}
	source, err := h.publicSession(r, v)
	if err != nil {
		return nil, err
	}
	page, err := h.Control.Sessions.Events(r.Context(), v.verify(), source.ID, v.AfterSequence, 200, h.now())
	if err != nil {
		return nil, err
	}
	name := strings.TrimSpace(v.VisitorName)
	if name == "" {
		name = "Visitor"
	}
	if len(name) > 128 {
		chars := []rune(name)
		name = string(chars[:min(128, len(chars))])
	}
	now := h.now()
	me := stream.PresenceViewer{Key: "public:" + v.VisitorID, Name: name, Role: "read", IsAnonymous: true,
		FocusSequence: min(v.FocusSequence, source.LastSequence), LastSeenAt: now}
	viewers := h.presence.Update(source.ID, "public:"+v.TabID, me, v.Leave, source.LastSequence, now)
	return map[string]any{"session": source, "events": page.Events, "nextSequence": page.NextSequence, "hasMore": page.NextSequence < page.HighWater, "presence": viewers, "viewers": viewers, "me": me}, nil
}

func AllowQueryCredentials(r *http.Request) bool {
	if r.Method != http.MethodGet {
		return false
	}
	if strings.HasPrefix(r.URL.Path, "/api/v1/public-shares/attachments/") {
		return true
	}
	// Browser image and download requests cannot set the project share header.
	suffix, isSession := strings.CutPrefix(r.URL.Path, "/api/v1/sessions/")
	id, asset, found := strings.Cut(suffix, "/attachments/")
	if !isSession || !found || !contract.EntityID(id).Valid() || !contract.EntityID(asset).Valid() {
		return false
	}
	q := r.URL.Query()
	for key, values := range q {
		if len(values) != 1 || key != "viewToken" && key != "preview" && key != "download" {
			return false
		}
	}
	return q.Get("viewToken") != ""
}

func (h *Handler) sessionPresence(w http.ResponseWriter, r *http.Request, raw []byte) {
	var in struct {
		TabID         string `json:"tabId,omitempty"`
		Leave         bool   `json:"leave,omitempty"`
		FocusSequence int64  `json:"focusSequence,omitempty"`
	}
	if err := decode(raw, &in); err != nil {
		api.WriteError(w, err)
		return
	}
	if in.TabID != "" && !contract.EntityID(in.TabID).Valid() || in.FocusSequence < 0 {
		api.WriteError(w, invalid("Provide a safe tab ID and nonnegative focus sequence."))
		return
	}
	a, err := h.Actor(r, "")
	if err != nil {
		api.WriteError(w, err)
		return
	}
	ctx, user := r.Context(), a.Principal.UserID
	s, err := h.Control.Sessions.View(ctx, h.Viewer(a, r.Header.Get("X-Share-View-Token")), r.PathValue("id"), h.now())
	if err != nil {
		api.WriteError(w, err)
		return
	}
	record, err := h.Control.Identity.User(ctx, user)
	if err != nil {
		api.WriteError(w, err)
		return
	}
	role := "read"
	if s.OwnerID == user {
		role = "owner"
	}
	v := stream.PresenceViewer{Key: user, UserID: user, Name: record.Name, Role: role, FocusSequence: in.FocusSequence}
	viewers := h.presence.Update(s.ID, "project:"+in.TabID, v, in.Leave, s.LastSequence, h.now())
	respond(w, 200, map[string]any{"viewers": viewers}, nil)
}
