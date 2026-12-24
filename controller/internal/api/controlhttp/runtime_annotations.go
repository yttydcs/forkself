package controlhttp

import (
	"net/http"
	"net/url"
	"strconv"

	"github.com/yttydcs/forkself/controller/internal/api"
	"github.com/yttydcs/forkself/controller/internal/control/sessions"
)

func (h *Handler) runtimeAnnotations(w http.ResponseWriter, req *http.Request) {
	query, err := url.ParseQuery(req.URL.RawQuery)
	if err != nil || req.Header.Get("X-Share-View-Token") != "" {
		api.WriteError(w, invalid("Use only this session's annotation filters."))
		return
	}
	in := sessions.AnnotationQuery{Status: "open", Limit: 20}
	for key, values := range query {
		if len(values) != 1 || values[0] == "" {
			api.WriteError(w, invalid("Specify each annotation filter once with a nonempty value."))
			return
		}
		switch key {
		case "status":
			in.Status = values[0]
		case "assetId":
			in.AssetID = values[0]
		case "after":
			in.After = values[0]
		case "limit":
			in.Limit, err = strconv.Atoi(values[0])
			if err != nil {
				api.WriteError(w, invalid("The annotation limit must be an integer."))
				return
			}
		default:
			api.WriteError(w, invalid("Use only assetId, status, after and limit for annotation queries."))
			return
		}
	}
	out, err := h.Control.Sessions.RuntimeAnnotations(req.Context(), bearer(req), in)
	respond(w, http.StatusOK, out, err)
}
