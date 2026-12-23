package controlhttp

import (
	"context"
	"errors"
	"io"
	"net/http"
	"os"
	"slices"
	"sort"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/api"
	"github.com/yttydcs/forkself/controller/internal/contract"
	"github.com/yttydcs/forkself/controller/internal/control/fleet"
	"github.com/yttydcs/forkself/controller/internal/control/identity"
)

type ReleaseSync func(context.Context, fleet.ReleaseSource, identity.NodeUpdateSettings, func(context.Context, pgx.Tx) error) (fleet.Release, error)

func (h *Handler) registerReleases(r api.Registrar) {
	h.platformAccount(r, "GET /api/v1/node-releases", SiteAdmin, false, devicesCapability, func(req *http.Request, _ runtimeActor, _ []byte) (int, any, error) {
		releases, err := h.Control.Fleet.Releases(req.Context())
		if err != nil {
			return 0, nil, err
		}
		settings, err := h.Control.Identity.Settings(req.Context())
		return 200, map[string]any{"releases": releases, "targetVersion": settings.NodeUpdate.TargetVersion}, err
	})
	r.HandleHTTP("POST /api/v1/node-releases/upload", h.uploadRelease)
	r.Handle("POST /api/v1/node-releases/sync", controlJSON, h.syncReleaseHTTP)
	r.HandleHTTP("GET /api/v1/machines/{id}/node-releases/{version}/binary/{os}/{arch}", h.downloadRelease)
	h.platformAccount(r, "DELETE /api/v1/node-releases/{version}", SiteAdmin, true, devicesCapability, func(req *http.Request, _ runtimeActor, _ []byte) (int, any, error) {
		changes, err := h.Control.Fleet.DeleteRelease(req.Context(), req.PathValue("version"))
		if err == nil {
			h.changes(req, changes)
		}
		return 200, map[string]bool{"ok": true}, err
	})
	h.platformAccount(r, "POST /api/v1/machines/update-batch", SiteAdmin, true, devicesCapability, h.updateNodeBatch)
	h.account(r, "POST /api/v1/machines/{id}/update", MachineOwner, true, func(req *http.Request, a Actor, raw []byte) (int, any, error) {
		settings, err := h.Control.Identity.Settings(req.Context())
		if err != nil {
			return 0, nil, err
		}
		// A version-only request from the workspace must keep the configured
		// idle guard. Decode explicit overrides over the default, as for batches.
		in := fleet.NodeUpdateRequest{RequireIdle: settings.NodeUpdate.RequireIdle}
		if err := decode(raw, &in); err != nil {
			return 0, nil, err
		}
		in.MachineID = req.PathValue("id")
		if in.Version == "" {
			in.Version = settings.NodeUpdate.TargetVersion
		}
		cmd, changes, err := h.Control.Fleet.QueueNodeUpdate(req.Context(), a.Principal.UserID, in, h.now())
		if err == nil {
			h.changes(req, changes)
		}
		return 202, map[string]any{"commandId": cmd.ID, "version": in.Version}, err
	})
}

func (h *Handler) uploadRelease(w http.ResponseWriter, r *http.Request) {
	authorize, err := h.authorizeRelease(r)
	if err != nil {
		api.WriteError(w, err)
		return
	}
	deadline := time.Now().Add(5 * time.Minute)
	rc := http.NewResponseController(w)
	_ = rc.SetReadDeadline(deadline)
	_ = rc.SetWriteDeadline(deadline)
	r.Body = http.MaxBytesReader(w, r.Body, (128<<20)+(64<<10))
	if err := r.ParseMultipartForm(1 << 20); err != nil {
		var large *http.MaxBytesError
		if errors.As(err, &large) {
			api.WriteError(w, problem(413, "BODY_TOO_LARGE", "Node binary exceeds 128 MiB."))
			return
		}
		api.WriteError(w, invalid("Send a multipart form with version, os, arch and file."))
		return
	}
	defer r.MultipartForm.RemoveAll()
	file, _, err := r.FormFile("file")
	if err != nil {
		api.WriteError(w, invalid("A binary file is required."))
		return
	}
	defer file.Close()
	version := r.FormValue("version")
	channel := "stable"
	if version == "dev" || strings.HasPrefix(version, "dev-") {
		channel = "dev"
	}
	platform := r.FormValue("os") + "/" + r.FormValue("arch")
	value, changes, err := h.Control.Fleet.PublishAuthorizedRelease(r.Context(), fleet.Release{Version: version, Channel: channel, Source: "upload"}, map[string]fleet.ArtifactInput{
		platform: {Body: file, SHA256: r.FormValue("sha256"), Signature: strings.ToLower(strings.TrimSpace(r.FormValue("signature")))},
	}, authorize)
	if err == nil {
		h.changes(r, changes)
	}
	respond(w, 200, map[string]any{"release": value}, err)
}

func (h *Handler) downloadRelease(w http.ResponseWriter, r *http.Request) {
	node, err := h.Node(r)
	if err != nil {
		api.WriteError(w, err)
		return
	}
	version := r.PathValue("version")
	platform := r.PathValue("os") + "/" + r.PathValue("arch")
	meta, source, err := h.Control.Fleet.OpenArtifact(r.Context(), node, version, platform, h.now())
	if err != nil {
		api.WriteError(w, err)
		return
	}
	// Materialize the consistent PG snapshot before sending headers or writing to the Node.
	f, err := os.CreateTemp("", "aib-node-download-*")
	if err != nil {
		_ = source.Close()
		api.WriteError(w, err)
		return
	}
	defer os.Remove(f.Name())
	defer f.Close()
	_, err = io.Copy(f, source)
	err = errors.Join(err, source.Close())
	if err != nil {
		api.WriteError(w, err)
		return
	}
	if r.Method == http.MethodGet {
		changes, err := h.Control.Fleet.NoteDownload(r.Context(), node, version, platform, h.now())
		if err != nil {
			api.WriteError(w, err)
			return
		}
		h.changes(r, changes)
	}
	_ = http.NewResponseController(w).SetWriteDeadline(time.Now().Add(5 * time.Minute))
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("X-Checksum-SHA256", meta.SHA256)
	if meta.Signature != "" {
		w.Header().Set("X-Signature-Ed25519", meta.Signature)
	}
	http.ServeContent(w, r, meta.Filename, time.Time{}, f)
}

func (h *Handler) syncReleaseHTTP(w http.ResponseWriter, r *http.Request, raw []byte) {
	authorize, err := h.authorizeRelease(r)
	if err != nil {
		api.WriteError(w, err)
		return
	}
	var in fleet.ReleaseSource
	if err := decode(raw, &in); err != nil {
		api.WriteError(w, err)
		return
	}
	settings, err := h.Control.Identity.Settings(r.Context())
	if err != nil {
		api.WriteError(w, err)
		return
	}
	if in.Channel == "" {
		in.Channel = settings.NodeUpdate.Channel
	}
	if in.URL == "" {
		in.URL = settings.NodeUpdate.ReleaseSourceURL
	}
	_ = http.NewResponseController(w).SetWriteDeadline(time.Now().Add(10*time.Minute + 5*time.Second))
	result, err := h.SynchronizeRelease(r.Context(), in, settings.NodeUpdate, authorize)
	respond(w, 200, map[string]any{"release": result}, err)
}

func (h *Handler) updateNodeBatch(req *http.Request, _ runtimeActor, raw []byte) (int, any, error) {
	var in struct {
		Version     string   `json:"version"`
		MachineIDs  []string `json:"machineIds"`
		Force       bool     `json:"force"`
		RequireIdle *bool    `json:"requireIdle"`
	}
	if err := decode(raw, &in); err != nil {
		return 0, nil, err
	}
	seen := map[string]bool{}
	if len(in.MachineIDs) > 1024 {
		return 0, nil, invalid("Choose at most 1024 Nodes.")
	}
	for _, id := range in.MachineIDs {
		if !contract.EntityID(id).Valid() || seen[id] {
			return 0, nil, invalid("machineIds must contain unique safe IDs.")
		}
		seen[id] = true
	}
	ctx := req.Context()
	settings, err := h.Control.Identity.Settings(ctx)
	if err != nil {
		return 0, nil, err
	}
	version := in.Version
	if version == "" {
		version = settings.NodeUpdate.TargetVersion
	}
	if version == "" {
		return 0, nil, invalid("Select a Node release version.")
	}
	requireIdle := settings.NodeUpdate.RequireIdle
	if in.RequireIdle != nil {
		requireIdle = *in.RequireIdle
	}
	repo := h.Control.Fleet
	targets, err := repo.ReleaseTargets(ctx, in.MachineIDs, version, h.now())
	if err != nil {
		return 0, nil, err
	}
	if in.MachineIDs == nil {
		for id := range targets {
			in.MachineIDs = append(in.MachineIDs, id)
		}
	}
	// Take machine row locks in a stable order across batch requests.
	ordered := slices.Clone(in.MachineIDs)
	sort.Strings(ordered)
	type item struct {
		MachineID string `json:"machineId"`
		Status    string `json:"status"`
		CommandID string `json:"commandId,omitempty"`
		Reason    string `json:"reason,omitempty"`
		Error     string `json:"error,omitempty"`
	}
	out := map[string]item{}
	for _, id := range ordered {
		if owner := targets[id]; owner != "" {
			cmd, changes, err := repo.QueueNodeUpdate(ctx, owner, fleet.NodeUpdateRequest{MachineID: id, Version: version, Force: in.Force, RequireIdle: requireIdle}, h.now())
			if err == nil {
				out[id] = item{MachineID: id, Status: "pending", CommandID: cmd.ID}
				h.changes(req, changes)
				continue
			}
			var issue *contract.Problem
			if !errors.As(err, &issue) {
				return 0, nil, err
			}
			if issue.Code == "NODE_UPDATE_PENDING" || issue.Code == "NODE_UPDATE_DEFERRED" {
				out[id] = item{MachineID: id, Status: "skipped", Reason: issue.Message}
			} else {
				out[id] = item{MachineID: id, Status: "failed", Error: issue.Message}
			}
		} else {
			out[id] = item{MachineID: id, Status: "failed", Error: "Node was not found."}
		}
	}
	results, skipped, failed := []item{}, []item{}, []item{}
	queued := []string{}
	for _, id := range in.MachineIDs {
		v := out[id]
		results = append(results, v)
		switch v.Status {
		case "pending":
			queued = append(queued, id)
		case "skipped":
			skipped = append(skipped, v)
		case "failed":
			failed = append(failed, v)
		}
	}
	return 202, map[string]any{"targetVersion": version, "queued": queued, "skipped": skipped, "failed": failed, "results": results}, nil
}
