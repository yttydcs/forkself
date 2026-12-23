package controlhttp

import (
	"net/http"
	"strings"

	"github.com/yttydcs/forkself/controller/internal/api"
	"github.com/yttydcs/forkself/controller/internal/control/identity"
)

func (h *Handler) registerBrowserSessions(r api.Registrar) {
	h.account(r, "GET /api/v1/auth/sessions", Account, false, func(req *http.Request, actor Actor, _ []byte) (int, any, error) {
		list, err := h.Control.Identity.BrowserSessions(req.Context(), actor.Principal, h.now())
		return http.StatusOK, map[string]any{"sessions": list}, err
	})
	r.HandleHTTP("DELETE /api/v1/auth/sessions/{id}", func(w http.ResponseWriter, req *http.Request) {
		actor, err := h.Actor(req, "")
		if err != nil {
			api.WriteError(w, err)
			return
		}
		id := req.PathValue("id")
		if !api.ValidUUIDKey(id) || len(id) != 36 {
			api.WriteError(w, problem(400, "INVALID_REQUEST", "Select a valid browser session."))
			return
		}
		err = h.Control.RevokeOtherBrowser(req.Context(), actor.Principal, id, h.now())
		respond(w, http.StatusOK, map[string]bool{"ok": true}, err)
	})
	r.Handle("POST /api/v1/auth/activity", controlJSON, func(w http.ResponseWriter, req *http.Request, raw []byte) {
		actor, err := h.Actor(req, "")
		if err != nil {
			api.WriteError(w, err)
			return
		}
		if err = decode(raw, &struct{}{}); err != nil {
			api.WriteError(w, err)
			return
		}
		secure, err := h.security.secure(req)
		if err != nil {
			api.WriteError(w, err)
			return
		}
		expires, err := h.Control.Identity.BrowserActivity(req.Context(), actor.Principal, h.now())
		if err == nil && !expires.IsZero() {
			setCookie(w, secure, actor.Token, expires, int(identity.RememberDuration.Seconds()))
		}
		respond(w, http.StatusOK, map[string]bool{"ok": true}, err)
	})
}

// Keep a coarse display label only. User-Agent is untrusted and is never
// used to identify a device or decide whether to grant access.
func browserDeviceName(agent string) string {
	browser := "浏览器"
	switch {
	case strings.Contains(agent, "Edg/"), strings.Contains(agent, "EdgA/"), strings.Contains(agent, "EdgiOS/"):
		browser = "Edge"
	case strings.Contains(agent, "Firefox/"), strings.Contains(agent, "FxiOS/"):
		browser = "Firefox"
	case strings.Contains(agent, "OPR/"):
		browser = "Opera"
	case strings.Contains(agent, "Chrome/"), strings.Contains(agent, "CriOS/"):
		browser = "Chrome"
	case strings.Contains(agent, "Safari/"):
		browser = "Safari"
	}
	switch {
	case strings.Contains(agent, "iPhone"):
		return browser + " · iPhone"
	case strings.Contains(agent, "iPad"):
		return browser + " · iPad"
	case strings.Contains(agent, "Android"):
		return browser + " · Android"
	case strings.Contains(agent, "Windows"):
		return browser + " · Windows"
	case strings.Contains(agent, "Macintosh"):
		return browser + " · macOS"
	case strings.Contains(agent, "Linux"):
		return browser + " · Linux"
	}
	if browser == "浏览器" {
		return "未知设备"
	}
	return browser
}
