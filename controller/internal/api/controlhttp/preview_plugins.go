package controlhttp

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/url"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/api"
	"github.com/yttydcs/forkself/controller/internal/control"
)

func (h *Handler) registerPreviewPlugins(r api.Registrar) {
	const path = "/api/v1/preview-plugins"
	r.HandleHTTP("POST "+path+"/inspect", h.previewPluginUpload(false))
	r.HandleHTTP("POST "+path, h.previewPluginUpload(true))
	h.account(r, "GET "+path, Account, false, func(req *http.Request, a Actor, _ []byte) (int, any, error) {
		if req.URL.RawQuery != "" {
			return 0, nil, invalid("Personal plugin lists do not accept query parameters.")
		}
		plugins, err := h.Control.PreviewPlugins(req.Context(), a.Principal.UserID)
		return 200, map[string]any{"plugins": plugins}, err
	})
	h.account(r, "GET "+path+"/{id}", Account, false, func(req *http.Request, a Actor, _ []byte) (int, any, error) {
		if req.URL.RawQuery != "" {
			return 0, nil, invalid("Plugin details do not accept query parameters.")
		}
		p, err := h.Control.PreviewPlugin(req.Context(), a.Principal.UserID, req.PathValue("id"))
		return 200, map[string]any{"plugin": p}, err
	})
	h.account(r, "PATCH "+path+"/{id}", Account, true, func(req *http.Request, a Actor, raw []byte) (int, any, error) {
		var in struct {
			Enabled *bool  `json:"enabled"`
			SHA256  string `json:"sha256"`
		}
		if err := decode(raw, &in); err != nil {
			return 0, nil, err
		}
		if in.Enabled == nil || req.URL.RawQuery != "" {
			return 0, nil, invalid("Send enabled and sha256 in the JSON body without query parameters.")
		}
		p, err := h.Control.SetPreviewPluginEnabled(req.Context(), a.Principal.UserID, req.PathValue("id"), in.SHA256, *in.Enabled)
		return 200, map[string]any{"plugin": p}, err
	})
	h.account(r, "DELETE "+path+"/{id}", Account, true, func(req *http.Request, a Actor, raw []byte) (int, any, error) {
		query, err := url.ParseQuery(req.URL.RawQuery)
		if err != nil || len(query) != 1 || len(query["sha256"]) != 1 || decode(raw, &struct{}{}) != nil {
			return 0, nil, invalid("Supply only the installed sha256 query parameter.")
		}
		err = h.Control.DeletePreviewPlugin(req.Context(), a.Principal.UserID, req.PathValue("id"), query.Get("sha256"))
		return 200, map[string]bool{"ok": true}, err
	})
}

func (h *Handler) previewPluginUpload(install bool) http.HandlerFunc {
	return func(w http.ResponseWriter, req *http.Request) {
		actor, err := h.Actor(req, "")
		if err != nil {
			api.WriteError(w, err)
			return
		}
		p, expected, err := readPreviewPluginForm(w, req, install)
		if err != nil {
			api.WriteError(w, err)
			return
		}
		if !install {
			// Inspection is read-only. Never persist unconfirmed code in a replay receipt.
			api.WriteJSON(w, 200, map[string]any{"plugin": p})
			return
		}
		// The random multipart boundary must not change the replay fingerprint.
		raw := []byte(p.SHA256 + "\n" + expected)
		user := actor.Principal.UserID
		response, err := h.mutation.Execute(req.Context(), req, user, raw, h.now(),
			func(ctx context.Context, tx pgx.Tx) error { return h.requireScope(ctx, tx, req, actor, Account, raw) },
			func(ctx context.Context) (int, any, error) {
				plugin, err := h.Control.InstallPreviewPlugin(ctx, user, p, expected)
				return 200, map[string]any{"plugin": plugin}, err
			})
		respond(w, response.Status, response.Body, err)
	}
}

func readPreviewPluginForm(w http.ResponseWriter, req *http.Request, install bool) (control.PreviewPluginDetail, string, error) {
	var empty control.PreviewPluginDetail
	if req.URL.RawQuery != "" {
		return empty, "", invalid("Plugin uploads do not accept query parameters.")
	}
	req.Body = http.MaxBytesReader(w, req.Body, control.MaxPreviewPluginBytes+(64<<10))
	if err := req.ParseMultipartForm(control.MaxPreviewPluginBytes); err != nil {
		var large *http.MaxBytesError
		if errors.As(err, &large) {
			return empty, "", problem(413, "BODY_TOO_LARGE", "Preview plugin ZIP exceeds 2 MiB.")
		}
		return empty, "", invalid("Send a multipart form with a ZIP file.")
	}
	form := req.MultipartForm
	defer form.RemoveAll()
	if len(form.File) != 1 || len(form.File["file"]) != 1 {
		return empty, "", invalid("Send exactly one ZIP in the file field.")
	}
	for key, values := range form.Value {
		if !install || (key != "sha256" && key != "expectedSha256") || len(values) != 1 || len(values[0]) != 64 {
			return empty, "", invalid("Unexpected or invalid plugin upload field.")
		}
	}
	file, err := form.File["file"][0].Open()
	if err != nil {
		return empty, "", err
	}
	defer file.Close()
	data, err := io.ReadAll(io.LimitReader(file, control.MaxPreviewPluginBytes+1))
	if err != nil {
		return empty, "", err
	}
	p, err := control.InspectPreviewPlugin(data)
	if err != nil {
		return empty, "", err
	}
	fields := url.Values(form.Value)
	if install && fields.Get("sha256") != p.SHA256 {
		return empty, "", invalid("Confirm the inspected plugin by sending the matching ZIP sha256.")
	}
	return p, fields.Get("expectedSha256"), nil
}
