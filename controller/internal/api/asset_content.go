package api

import (
	"bytes"
	"io"
	"mime"
	"net/http"
	"os"
	"strings"
	"time"
	"unicode/utf8"
)

const assetTransferTimeout = 5 * time.Minute

type assetUploadBody struct {
	io.ReadCloser
	controller   *http.ResponseController
	end, refresh time.Time
}

// AssetUploadBody is for authenticated, slot-limited transfers only. A stalled
// client must not reserve a shared resource write slot for the whole window.
func AssetUploadBody(w http.ResponseWriter, body io.ReadCloser) io.ReadCloser {
	rc := http.NewResponseController(w)
	end := time.Now().Add(assetTransferTimeout)
	_ = rc.SetWriteDeadline(end.Add(30 * time.Second))
	return &assetUploadBody{ReadCloser: body, controller: rc, end: end}
}

func (body *assetUploadBody) Read(p []byte) (int, error) {
	now := time.Now()
	if !now.Before(body.end) {
		return 0, os.ErrDeadlineExceeded
	}
	if !now.Before(body.refresh) {
		deadline := now.Add(30 * time.Second)
		if deadline.After(body.end) {
			deadline = body.end
		}
		_ = body.controller.SetReadDeadline(deadline)
		body.refresh = now.Add(15 * time.Second)
	}
	return body.ReadCloser.Read(p)
}

func SVGPreview(name, mediaType string, size int64) bool {
	if size <= 0 || size > 256<<10 {
		return false
	}
	kind, _, _ := strings.Cut(strings.ToLower(mediaType), ";")
	kind = strings.TrimSpace(kind)
	if name == "" {
		return kind == "image/svg+xml"
	}
	return strings.HasSuffix(strings.ToLower(name), ".svg") &&
		(kind == "image/svg+xml" || kind == "text/plain" || kind == "application/xml" || kind == "text/xml")
}

// Source data is always downloaded as plain text. An extension alone never
// grants an inline renderer, even when the browser recognizes HTML or SVG.
func TextPreview(name, mediaType string, size int64) bool {
	kind, _, _ := strings.Cut(strings.ToLower(mediaType), ";")
	kind = strings.TrimSpace(kind)
	if strings.HasPrefix(kind, "text/") || strings.HasSuffix(kind, "+json") {
		return true
	}
	switch kind {
	case "application/json", "application/xml", "application/javascript", "application/typescript",
		"application/yaml", "application/toml", "application/ndjson", "application/jsonl",
		"application/x-javascript", "application/x-typescript", "application/x-yaml",
		"application/x-ndjson", "application/x-jsonl":
		return true
	case "image/svg+xml":
		return SVGPreview(name, mediaType, size)
	case "application/octet-stream":
		name = strings.ToLower(name)
		return size <= 1<<20 && (strings.HasSuffix(name, ".html") || strings.HasSuffix(name, ".htm"))
	}
	return false
}

// ServeAssetContent writes an already authorized asset. Only verified raster
// images and media are inline. Documents and models are fetched as data by the UI.
func ServeAssetContent(w http.ResponseWriter, r *http.Request, name, mediaType string, data []byte, inlineImage bool) {
	header := w.Header()
	header.Set("Referrer-Policy", "no-referrer")
	header.Set("X-Content-Type-Options", "nosniff")
	header.Set("Content-Security-Policy", "default-src 'none'; sandbox")
	header.Add("Vary", "Accept")
	query := r.URL.Query()
	download := query.Get("download") == "1"
	preview := query.Get("preview") == "1" && !download
	if preview && r.Header.Get("Accept") == zipIndexMediaType {
		if mediaType != "application/zip" {
			WriteError(w, problem(415, "NOT_A_ZIP", "Directory preview requires a ZIP file."))
			return
		}
		index, err := previewZip(data)
		if err != nil {
			WriteError(w, err)
			return
		}
		header.Set("Content-Type", zipIndexMediaType)
		WriteJSON(w, http.StatusOK, index)
		return
	}
	disposition := "attachment"
	switch mediaType {
	case "image/png", "image/jpeg", "image/gif", "image/webp":
		if inlineImage && !download {
			disposition = "inline"
		}
	case "audio/mpeg", "audio/wave", "audio/wav", "audio/ogg", "application/ogg", "video/mp4", "video/webm":
		if preview {
			disposition = "inline"
		}
	case "application/pdf", "model/gltf-binary", "model/stl":
		// Keep attachment disposition even when previewing in the canvas viewer.
	default:
		if preview {
			if !TextPreview(name, mediaType, int64(len(data))) ||
				(strings.HasPrefix(mediaType, "application/octet-stream") && (!utf8.Valid(data) || bytes.IndexByte(data, 0) >= 0)) {
				WriteError(w, problem(415, "PREVIEW_UNSUPPORTED", "Download this file to view its contents."))
				return
			}
			mediaType = "text/plain; charset=utf-8"
		}
	}
	header.Set("Content-Type", mediaType)
	header.Set("Content-Disposition", mime.FormatMediaType(disposition, map[string]string{"filename": name}))
	_ = http.NewResponseController(w).SetWriteDeadline(time.Now().Add(assetTransferTimeout))
	http.ServeContent(w, r, name, time.Time{}, bytes.NewReader(data))
}
