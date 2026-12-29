package api

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"
)

type transferRecorder struct {
	*httptest.ResponseRecorder
	read, write time.Time
}

func (w *transferRecorder) SetReadDeadline(at time.Time) error {
	w.read = at
	return nil
}

func (w *transferRecorder) SetWriteDeadline(at time.Time) error {
	w.write = at
	return nil
}

func TestAssetUploadDeadlines(t *testing.T) {
	w := &transferRecorder{ResponseRecorder: httptest.NewRecorder()}
	before := time.Now()
	wrapped := ReleaseBeforeWrite(&jsonResponseWriter{ResponseWriter: w}, func() {})
	body := AssetUploadBody(wrapped, io.NopCloser(strings.NewReader("abc"))).(*assetUploadBody)
	if body.end.Before(before.Add(5*time.Minute)) || !w.write.After(body.end) {
		t.Fatal("missing upload window or response time")
	}
	var buf [1]byte
	if _, err := body.Read(buf[:]); err != nil || w.read.Before(before.Add(15*time.Second)) || !w.read.Before(body.end) {
		t.Fatalf("stalled upload must time out before the transfer window ends: %v, %v", w.read, err)
	}
	// Advance to the final refresh without waiting for the network timeout.
	body.refresh = time.Time{}
	body.end = time.Now().Add(time.Second)
	if _, err := body.Read(buf[:]); err != nil || !w.read.Equal(body.end) {
		t.Fatalf("deadline reset beyond the upload window: %v, %v", w.read, err)
	}
	body.end = time.Now().Add(-time.Second)
	if _, err := body.Read(buf[:]); !errors.Is(err, os.ErrDeadlineExceeded) {
		t.Fatalf("expired upload returned %v", err)
	}
}

func TestAssetDownloadDeadline(t *testing.T) {
	w := &transferRecorder{ResponseRecorder: httptest.NewRecorder()}
	before := time.Now()
	ServeAssetContent(ReleaseBeforeWrite(w, func() {}), httptest.NewRequest("GET", "/content", nil),
		"archive.rar", "application/octet-stream", []byte("rar"), false)
	if w.Code != 200 || w.Body.String() != "rar" || !w.read.IsZero() || w.write.Before(before.Add(5*time.Minute)) {
		t.Fatalf("unexpected download: status %d, read %v, write %v", w.Code, w.read, w.write)
	}
}

func TestAssetContentDisposition(t *testing.T) {
	for _, tc := range []struct {
		name        string
		query       string
		mediaType   string
		image       bool
		contentType string
		disposition string
	}{
		{"asset download", "", "application/octet-stream", false, "application/octet-stream", "attachment"},
		{"session image", "", "image/png", true, "image/png", "inline"},
		{"asset image", "?preview=1", "image/jpeg", true, "image/jpeg", "inline"},
		{"force download", "?preview=1&download=1", "image/gif", true, "image/gif", "attachment"},
		{"image without permission", "?preview=1", "image/png", false, "image/png", "attachment"},
		{"HTML", "?preview=1", "text/html; charset=utf-8", true, "text/plain; charset=utf-8", "attachment"},
		{"generic HTML", "?preview=1", "application/octet-stream", false, "text/plain; charset=utf-8", "attachment"},
		{"JavaScript", "?preview=1", "text/javascript", false, "text/plain; charset=utf-8", "attachment"},
		{"XML", "?preview=1", "text/xml; charset=utf-8", false, "text/plain; charset=utf-8", "attachment"},
		{"JSON", "?preview=1", "application/json", false, "text/plain; charset=utf-8", "attachment"},
		{"PDF", "?preview=1", "application/pdf", false, "application/pdf", "attachment"},
		{"PDF download", "", "application/pdf", false, "application/pdf", "attachment"},
		{"GLB", "?preview=1", "model/gltf-binary", false, "model/gltf-binary", "attachment"},
		{"STL", "?preview=1", "model/stl", false, "model/stl", "attachment"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			raw := []byte("example")
			const name = "文件.html"
			w := httptest.NewRecorder()
			r := httptest.NewRequest("GET", "/content"+tc.query, nil)
			ServeAssetContent(w, r, name, tc.mediaType, raw, tc.image)
			kind, params, err := mime.ParseMediaType(w.Header().Get("Content-Disposition"))
			if err != nil || w.Code != 200 || kind != tc.disposition || params["filename"] != name ||
				w.Header().Get("Content-Type") != tc.contentType || !bytes.Equal(w.Body.Bytes(), raw) {
				t.Fatalf("unexpected file response: %d %v %v", w.Code, w.Header(), err)
			}
			if w.Header().Get("Content-Security-Policy") != "default-src 'none'; sandbox" ||
				w.Header().Get("X-Content-Type-Options") != "nosniff" || w.Header().Get("Referrer-Policy") != "no-referrer" {
				t.Fatalf("missing attachment safeguards: %v", w.Header())
			}
		})
	}
}

func TestMediaRangePreviewAndDownload(t *testing.T) {
	for _, mediaType := range []string{"audio/mpeg", "audio/wave", "audio/wav", "audio/ogg", "application/ogg", "video/mp4", "video/webm"} {
		t.Run(mediaType, func(t *testing.T) {
			for query, expected := range map[string]string{"?preview=1": "inline", "": "attachment", "?preview=1&download=1": "attachment"} {
				w := httptest.NewRecorder()
				r := httptest.NewRequest("GET", "/content"+query, nil)
				r.Header.Set("Range", "bytes=2-5")
				ServeAssetContent(w, r, "media", mediaType, []byte("0123456789"), false)
				kind, _, err := mime.ParseMediaType(w.Header().Get("Content-Disposition"))
				if err != nil || kind != expected || w.Code != http.StatusPartialContent || w.Body.String() != "2345" ||
					w.Header().Get("Content-Type") != mediaType || w.Header().Get("Content-Range") != "bytes 2-5/10" ||
					w.Header().Get("Content-Length") != "4" || w.Header().Get("Accept-Ranges") != "bytes" {
					t.Fatalf("%s %s: %d %v %v", mediaType, query, w.Code, w.Header(), err)
				}
			}
		})
	}
}

func TestAssetPreviewAllowlist(t *testing.T) {
	w := httptest.NewRecorder()
	r := httptest.NewRequest("GET", "/content?preview=1", nil)
	ServeAssetContent(w, r, "figure.svg", "image/svg+xml", []byte("<svg/>"), true)
	if w.Code != http.StatusOK || w.Header().Get("Content-Type") != "text/plain; charset=utf-8" ||
		!strings.HasPrefix(w.Header().Get("Content-Disposition"), "attachment;") {
		t.Fatalf("SVG must be returned as text data: %d %v", w.Code, w.Header())
	}
	w = httptest.NewRecorder()
	ServeAssetContent(w, r, "file.html", "application/octet-stream", []byte{1, 0, 2}, false)
	if w.Code != http.StatusUnsupportedMediaType {
		t.Fatal("binary file accepted by HTML extension")
	}
	for _, mediaType := range []string{"image/svg+xml", "application/octet-stream", "application/vnd.apple.mpegurl", "audio/x-mpegurl"} {
		w := httptest.NewRecorder()
		r := httptest.NewRequest("GET", "/content?preview=1", nil)
		ServeAssetContent(w, r, "video.mp4", mediaType, []byte("unsupported"), true)
		if w.Code != http.StatusUnsupportedMediaType || w.Header().Get("Content-Disposition") != "" {
			t.Fatalf("%s must not be rendered: %d %v", mediaType, w.Code, w.Header())
		}
	}
}

func TestAssetZIPPreviewNegotiation(t *testing.T) {
	raw := testArchive(t, 2, 0)
	serve := func(query, mediaType string) *httptest.ResponseRecorder {
		r := httptest.NewRequest("GET", "/content"+query, nil)
		r.Header.Set("Accept", zipIndexMediaType)
		w := httptest.NewRecorder()
		ServeAssetContent(w, r, "archive.zip", mediaType, raw, false)
		return w
	}
	w := serve("?preview=1", "application/zip")
	var index zipIndex
	if w.Code != 200 || w.Header().Get("Content-Type") != zipIndexMediaType || w.Header().Get("Vary") != "Accept" ||
		json.Unmarshal(w.Body.Bytes(), &index) != nil || len(index.Entries) != 2 {
		t.Fatalf("invalid ZIP preview: %d %v", w.Code, w.Header())
	}
	if serve("?preview=1", "text/plain").Code != http.StatusUnsupportedMediaType {
		t.Fatal("the ZIP index must require a ZIP type")
	}
	if w := serve("", "application/zip"); w.Code != 200 || !bytes.Equal(w.Body.Bytes(), raw) {
		t.Fatal("an Accept header alone must not replace a ZIP download")
	}
}
