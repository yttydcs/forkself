package control

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/yttydcs/forkself/controller/internal/contract"
)

const (
	MaxPreviewPluginBytes  = 2 << 20
	maxPluginManifestBytes = 8 << 10
	maxPluginHTMLBytes     = 1 << 20
)

var (
	previewPluginID        = regexp.MustCompile(`^[a-z0-9]+([.-][a-z0-9]+)*$`)
	previewPluginVersion   = regexp.MustCompile(`^[0-9]+\.[0-9]+\.[0-9]+$`)
	previewPluginExtension = regexp.MustCompile(`^[a-z0-9]{1,16}$`)
	previewPluginDigest    = regexp.MustCompile(`^[a-f0-9]{64}$`)
)

type PreviewPlugin struct {
	ID         string   `json:"id"`
	Name       string   `json:"name"`
	Type       string   `json:"type"`
	Version    string   `json:"version"`
	Extensions []string `json:"extensions"`
	Entry      string   `json:"entry"`
	SHA256     string   `json:"sha256"`
	Enabled    bool     `json:"enabled"`
}

type PreviewPluginDetail struct {
	PreviewPlugin
	HTML string `json:"html"`
}

func invalidPreviewPlugin(message string) error {
	return contract.NewProblem(400, "INVALID_PREVIEW_PLUGIN", message)
}

func validPreviewPluginID(id string) bool {
	return len(id) <= 64 && previewPluginID.MatchString(id)
}

// InspectPreviewPlugin never extracts files or executes the entry point. The
// digest covers the original ZIP so a confirmation cannot authorize another upload.
func InspectPreviewPlugin(data []byte) (PreviewPluginDetail, error) {
	var p PreviewPluginDetail
	if len(data) > MaxPreviewPluginBytes {
		return p, contract.NewProblem(413, "BODY_TOO_LARGE", "Preview plugin ZIP exceeds 2 MiB.")
	}
	archive, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil || len(archive.File) != 2 {
		return p, invalidPreviewPlugin("Supply a ZIP containing only manifest.json and index.html at its root.")
	}
	limits := map[string]uint64{"manifest.json": maxPluginManifestBytes, "index.html": maxPluginHTMLBytes}
	for _, f := range archive.File {
		limit, ok := limits[f.Name]
		if !ok || !f.Mode().IsRegular() || f.Flags&1 != 0 {
			return p, invalidPreviewPlugin("The ZIP must contain exactly one regular, unencrypted manifest.json and index.html.")
		}
		delete(limits, f.Name)
		if f.UncompressedSize64 > limit {
			return p, invalidPreviewPlugin("Limit manifest.json to 8 KiB and index.html to 1 MiB.")
		}
		reader, err := f.Open()
		if err != nil {
			return p, invalidPreviewPlugin("Cannot open " + f.Name + " in the ZIP.")
		}
		body, err := io.ReadAll(io.LimitReader(reader, int64(limit)+1))
		closeErr := reader.Close()
		if err != nil || closeErr != nil || uint64(len(body)) != f.UncompressedSize64 {
			return p, invalidPreviewPlugin("Invalid or damaged ZIP entry " + f.Name + ".")
		}
		if !utf8.Valid(body) || bytes.IndexByte(body, 0) >= 0 || len(bytes.TrimSpace(body)) == 0 {
			return p, invalidPreviewPlugin(f.Name + " must contain non-empty UTF-8 text without NUL characters.")
		}
		if f.Name == "manifest.json" {
			if err := p.readManifest(body); err != nil {
				return p, err
			}
		} else {
			p.HTML = string(body)
		}
	}
	sum := sha256.Sum256(data)
	p.SHA256, p.Enabled = hex.EncodeToString(sum[:]), true
	return p, nil
}

func (p *PreviewPlugin) readManifest(body []byte) error {
	// Decode each allowed field once. Struct decoding also accepts case aliases
	// and silently overwrites duplicate keys.
	fields := map[string]any{
		"id": &p.ID, "name": &p.Name, "type": &p.Type,
		"version": &p.Version, "extensions": &p.Extensions, "entry": &p.Entry,
	}
	badManifest := invalidPreviewPlugin("manifest.json must be one JSON object with exactly id, name, type, version, extensions and entry.")
	d := json.NewDecoder(bytes.NewReader(body))
	if start, err := d.Token(); err != nil || start != json.Delim('{') {
		return badManifest
	}
	for d.More() {
		key, err := d.Token()
		name, ok := key.(string)
		if err != nil || !ok || fields[name] == nil || d.Decode(fields[name]) != nil {
			return badManifest
		}
		delete(fields, name)
	}
	if end, err := d.Token(); err != nil || end != json.Delim('}') || len(fields) != 0 {
		return badManifest
	}
	if _, err := d.Token(); err != io.EOF {
		return badManifest
	}
	if !validPreviewPluginID(p.ID) {
		return invalidPreviewPlugin("Use an id of up to 64 lowercase letters or digits with optional dot or hyphen separators.")
	}
	if p.Name == "" || p.Name != strings.TrimSpace(p.Name) || utf8.RuneCountInString(p.Name) > 64 ||
		strings.IndexFunc(p.Name, func(r rune) bool { return !unicode.IsPrint(r) || r == utf8.RuneError }) >= 0 {
		return invalidPreviewPlugin("Use a name of 1–64 printable characters without leading or trailing whitespace.")
	}
	if p.Type != "preview" || p.Entry != "index.html" {
		return invalidPreviewPlugin("Only type preview with entry index.html is supported.")
	}
	if len(p.Version) > 32 || !previewPluginVersion.MatchString(p.Version) {
		return invalidPreviewPlugin("Use a numeric x.y.z version up to 32 characters.")
	}
	if len(p.Extensions) < 1 || len(p.Extensions) > 16 {
		return invalidPreviewPlugin("Provide between 1 and 16 file extensions.")
	}
	seen := make(map[string]bool, len(p.Extensions))
	for _, ext := range p.Extensions {
		if !previewPluginExtension.MatchString(ext) || seen[ext] {
			return invalidPreviewPlugin("Use distinct extensions of 1–16 lowercase letters or digits without a dot.")
		}
		seen[ext] = true
	}
	return nil
}
