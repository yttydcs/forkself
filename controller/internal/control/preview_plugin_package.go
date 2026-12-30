package control

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"encoding/xml"
	"io"
	"regexp"
	"slices"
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
	Icon       string   `json:"icon,omitempty"`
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
		"icon": &p.Icon,
	}
	badManifest := invalidPreviewPlugin("manifest.json must be one JSON object with id, name, type, version, extensions, entry and optional icon.")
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
	_, iconOmitted := fields["icon"]
	delete(fields, "icon")
	if end, err := d.Token(); err != nil || end != json.Delim('}') || len(fields) != 0 {
		return badManifest
	}
	if _, err := d.Token(); err != io.EOF {
		return badManifest
	}
	if !iconOmitted {
		normalizedIcon, ok := NormalizePreviewPluginIcon(p.Icon)
		if !ok {
			return invalidPreviewPlugin("Use a supported icon name or a safe inline <svg> of at most 4 KiB without scripts, external links or event handlers.")
		}
		p.Icon = normalizedIcon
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

var (
	presetPluginIcons = []string{
		"globe", "image", "code", "file-text", "book", "table", "presentation",
		"box", "audio", "video", "archive", "palette", "sparkles", "layers",
		"cpu", "database", "chart", "terminal", "puzzle", "braces", "list-tree",
	}
	allowedSVGTags = []string{
		"svg", "g", "path", "circle", "ellipse", "line", "polyline", "polygon",
		"rect", "defs", "linearGradient", "radialGradient", "stop", "clipPath", "mask",
	}
	safeURLFragment = regexp.MustCompile(`^url\(#[A-Za-z0-9_-]{1,64}\)$`)
)

func NormalizePreviewPluginIcon(raw string) (string, bool) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" || len(trimmed) > 4096 || !utf8.ValidString(trimmed) {
		return "", false
	}
	if slices.Contains(presetPluginIcons, trimmed) {
		return trimmed, true
	}
	if !strings.HasPrefix(trimmed, "<svg") || !strings.HasSuffix(trimmed, "</svg>") {
		return "", false
	}
	if strings.IndexFunc(trimmed, func(r rune) bool {
		return (r < 32 && r != '\t' && r != '\n' && r != '\r') || r == 127 || r == '\u2028' || r == '\u2029'
	}) >= 0 {
		return "", false
	}
	dec := xml.NewDecoder(strings.NewReader(trimmed))
	depth := 0
	roots := 0
	for {
		tok, err := dec.Token()
		if err == io.EOF {
			break
		}
		if err != nil {
			return "", false
		}
		switch t := tok.(type) {
		case xml.StartElement:
			if depth == 0 {
				if t.Name.Local != "svg" || roots > 0 {
					return "", false
				}
				roots++
			}
			depth++
			if depth > 16 || !slices.Contains(allowedSVGTags, t.Name.Local) {
				return "", false
			}
			for _, attr := range t.Attr {
				name := strings.ToLower(attr.Name.Local)
				space := strings.ToLower(attr.Name.Space)
				val := strings.TrimSpace(attr.Value)
				lowerVal := strings.ToLower(val)
				if name == "xmlns" && space == "" {
					if depth == 1 && t.Name.Local == "svg" && val == "http://www.w3.org/2000/svg" {
						continue
					}
					return "", false
				}
				if strings.HasPrefix(name, "on") || name == "href" || name == "src" || space == "xlink" || space == "xmlns" || name == "style" {
					return "", false
				}
				if strings.Contains(lowerVal, "javascript:") || strings.Contains(lowerVal, "data:") ||
					strings.Contains(lowerVal, "http:") || strings.Contains(lowerVal, "https:") || strings.Contains(lowerVal, "<") {
					return "", false
				}
				if strings.Contains(lowerVal, "url(") && !safeURLFragment.MatchString(val) {
					return "", false
				}
			}
		case xml.EndElement:
			depth--
		case xml.CharData:
			if len(strings.TrimSpace(string(t))) > 0 {
				return "", false
			}
		case xml.Directive, xml.ProcInst:
			return "", false
		}
	}
	if roots != 1 || depth != 0 {
		return "", false
	}
	return trimmed, true
}
