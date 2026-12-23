package api

import (
	"bytes"
	"mime"
	"net/http"
	"strings"
	"time"
)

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
			if !strings.HasPrefix(mediaType, "text/") && mediaType != "application/json" && mediaType != "application/xml" {
				WriteError(w, problem(415, "PREVIEW_UNSUPPORTED", "Download this file to view its contents."))
				return
			}
			mediaType = "text/plain; charset=utf-8"
		}
	}
	header.Set("Content-Type", mediaType)
	header.Set("Content-Disposition", mime.FormatMediaType(disposition, map[string]string{"filename": name}))
	http.ServeContent(w, r, name, time.Time{}, bytes.NewReader(data))
}
