package controlhttp

import (
	"net/http"
	"net/url"
	"strconv"

	"github.com/yttydcs/forkself/controller/internal/api"
)

func (h *Handler) registerWorkspaceLayout(r api.Registrar) {
	h.account(r, "GET /api/v1/workspace-layout", Account, false, func(req *http.Request, a Actor, _ []byte) (int, any, error) {
		since := int64(-1)
		if req.URL.RawQuery != "" {
			q, err := url.ParseQuery(req.URL.RawQuery)
			if err != nil || len(q) != 1 || len(q["since"]) != 1 {
				return 0, nil, invalid("Use only a single since revision.")
			}
			since, err = strconv.ParseInt(q.Get("since"), 10, 64)
			if err != nil || since < 0 || since > 1<<53-1 {
				return 0, nil, invalid("Use a non-negative, safe integer revision.")
			}
		}
		out, err := h.Control.WorkspaceLayout(req.Context(), a.Principal.UserID, since)
		return http.StatusOK, out, err
	})
	h.account(r, "POST /api/v1/workspace-layout", Account, true, func(req *http.Request, a Actor, raw []byte) (int, any, error) {
		if req.URL.RawQuery != "" {
			return 0, nil, invalid("Layout updates do not accept query parameters.")
		}
		revision, err := h.Control.SaveWorkspaceLayout(req.Context(), a.Principal.UserID, raw)
		return http.StatusOK, map[string]int64{"revision": revision}, err
	})
}
