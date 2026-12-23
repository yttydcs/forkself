package controlhttp

import (
	"net/http"
	"strconv"

	"github.com/yttydcs/forkself/controller/internal/api"
	"github.com/yttydcs/forkself/controller/internal/control/sessions"
)

func (h *Handler) runtimeRead(w http.ResponseWriter, r *http.Request) {
	a, err := h.runtimeActor(r)
	if err != nil {
		api.WriteError(w, err)
		return
	}
	q, err := parseRuntimeRead(r)
	if err != nil {
		api.WriteError(w, err)
		return
	}
	id := r.PathValue("id")
	verify := h.runtimeViewer(a, id, r.Header.Get("X-Share-View-Token"))
	page, err := h.Control.Sessions.ReadHistory(r.Context(), verify, id, q, h.now())
	if err != nil {
		api.WriteError(w, err)
		return
	}
	out := map[string]any{
		"session": page.Session, "view": q.View, "events": page.Events,
		"truncated": page.Truncated, "pendingPermissions": map[string]any{},
	}
	if q.View == "events" {
		out["nextSequence"] = page.NextSequence
	} else {
		out["totalTurns"] = page.TotalTurns
	}
	if q.View == "result" {
		if len(page.Turns) > 0 {
			out["latestTurn"] = page.Turns[0]
		}
	} else {
		out["from"], out["to"] = page.From, page.To
		if q.View == "turns" {
			out["turns"] = page.Turns
		}
	}
	api.WriteJSON(w, http.StatusOK, out)
}

func parseRuntimeRead(r *http.Request) (sessions.HistoryQuery, error) {
	values := r.URL.Query()
	q := sessions.HistoryQuery{View: values.Get("view")}
	switch q.View {
	case "":
		q.View = "turns"
		// Clients predating turn views paginated events with just an after cursor.
		if values.Has("after") {
			q.View = "events"
		}
	case "turns", "result", "events":
	default:
		return q, invalid("view must be turns, result or events.")
	}
	if raw := values.Get("full"); raw != "" {
		full, err := strconv.ParseBool(raw)
		if err != nil {
			return q, invalid("full must be true or false.")
		}
		if full {
			q.View = "events"
		}
	}
	if values.Has("after") && q.View != "events" {
		return q, invalid("after is only available for the events view.")
	}
	var err error
	if q.After, err = queryInt(r, "after", 0); err != nil {
		return q, err
	}
	if q.From, err = queryInt(r, "from", -1); err != nil {
		return q, err
	}
	if q.To, err = queryInt(r, "to", -1); err != nil {
		return q, err
	}
	if q.To >= 0 && q.From > q.To {
		return q, invalid("from must not exceed to.")
	}
	return q, nil
}
