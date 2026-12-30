package control

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"fmt"
	"os"
	"strings"
	"testing"
)

const previewManifest = `{"id":"org.demo-1","name":"示例","version":"1.0.0","type":"preview","extensions":["abc","a2"],"entry":"index.html"}`

func previewArchive(t *testing.T, manifest, html string, entries ...string) []byte {
	t.Helper()
	var data bytes.Buffer
	w := zip.NewWriter(&data)
	for _, name := range entries {
		h := &zip.FileHeader{Name: name, Method: zip.Deflate}
		if name == "link" {
			h.Name = "index.html"
			h.SetMode(os.ModeSymlink)
		}
		entry, err := w.CreateHeader(h)
		if err != nil {
			t.Fatal(err)
		}
		content := html
		if name == "manifest.json" {
			content = manifest
		}
		if _, err := entry.Write([]byte(content)); err != nil {
			t.Fatal(err)
		}
	}
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	return data.Bytes()
}

func TestInspectPreviewPlugin(t *testing.T) {
	const html = "<!doctype html><script>console.log('demo')</script>"
	data := previewArchive(t, previewManifest, html, "index.html", "manifest.json")
	p, err := InspectPreviewPlugin(data)
	if err != nil {
		t.Fatal(err)
	}
	if p.ID != "org.demo-1" || p.Name != "示例" || p.HTML != html || !p.Enabled || p.SHA256 != fmt.Sprintf("%x", sha256.Sum256(data)) {
		t.Fatalf("unexpected inspection: %+v", p)
	}
	for _, entries := range [][]string{
		{}, {"manifest.json"}, {"manifest.json", "index.html", "script.js"},
		{"manifest.json", "manifest.json"}, {"index.html", "index.html"},
		{"manifest.json", "../index.html"}, {`d:\manifest.json`, "index.html"},
		{"manifest.json", "/index.html"}, {"manifest.json", "link"},
	} {
		if _, err := InspectPreviewPlugin(previewArchive(t, previewManifest, html, entries...)); err == nil {
			t.Errorf("accepted ZIP entries %q", entries)
		}
	}
	if _, err := InspectPreviewPlugin(data[:len(data)-10]); err == nil {
		t.Error("accepted a truncated ZIP")
	}
	if _, err := InspectPreviewPlugin(bytes.Repeat([]byte{'x'}, MaxPreviewPluginBytes+1)); err == nil {
		t.Error("accepted an oversized ZIP")
	}
	for _, bad := range []string{"", "  ", "\xff", "a\x00b", strings.Repeat("a", maxPluginHTMLBytes+1)} {
		if _, err := InspectPreviewPlugin(previewArchive(t, previewManifest, bad, "manifest.json", "index.html")); err == nil {
			t.Errorf("accepted invalid HTML of size %d", len(bad))
		}
	}
}

func TestPreviewPluginManifest(t *testing.T) {
	for _, pair := range [][2]string{
		{`"id"`, `"ID"`}, {`"id"`, `"id":"x","id"`}, {`"id"`, `"permissions":[],"id"`},
		{`"id"`, `"scope":"system","id"`}, {`"id"`, `"enabled":true,"id"`},
		{`org.demo-1`, "../global"}, {`org.demo-1`, "a..b"}, {`org.demo-1`, strings.Repeat("a", 65)},
		{`示例`, ""}, {`示例`, `\u202Ename`}, {`示例`, strings.Repeat("a", 65)},
		{`1.0.0`, "latest"}, {`preview`, "tool"}, {`index.html`, "./index.html"},
		{`["abc","a2"]`, "[]"}, {`a2`, "abc"}, {`a2`, ".txt"}, {`a2`, "ABC"},
		{`a2`, strings.Repeat("a", 17)}, {`}`, `} {}`}, {`}`, strings.Repeat(" ", maxPluginManifestBytes) + "}"},
	} {
		manifest := strings.Replace(previewManifest, pair[0], pair[1], 1)
		if _, err := InspectPreviewPlugin(previewArchive(t, manifest, "<p/>", "manifest.json", "index.html")); err == nil {
			t.Errorf("accepted invalid manifest %q", manifest)
		}
	}

	for _, validIcon := range []string{
		"palette",
		"globe",
		`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="8"/><path d="M8 12h8"/></svg>`,
		`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor"><path d="M4 12h16"/></svg>`,
	} {
		withIcon := strings.TrimSuffix(previewManifest, "}") + fmt.Sprintf(`,"icon":%q}`, validIcon)
		p, err := InspectPreviewPlugin(previewArchive(t, withIcon, "<p/>", "manifest.json", "index.html"))
		if err != nil || p.Icon != validIcon {
			t.Fatalf("rejected valid plugin icon %q: err=%v got=%q", validIcon, err, p.Icon)
		}
	}
	for _, badIcon := range []string{
		"",
		"unknown-icon",
		`<svg onload="alert(1)"><circle cx="1" cy="1" r="1"/></svg>`,
		`<svg><script>alert(1)</script></svg>`,
		`<svg><foreignObject><div>x</div></foreignObject></svg>`,
		`<svg xmlns="http://www.w3.org/1999/xhtml"><circle cx="1" cy="1" r="1"/></svg>`,
		`<svg><g xmlns="http://www.w3.org/2000/svg"><circle cx="1" cy="1" r="1"/></g></svg>`,
		`<svg><path fill="url(https://evil.test/x)"/></svg>`,
	} {
		withIcon := strings.TrimSuffix(previewManifest, "}") + fmt.Sprintf(`,"icon":%q}`, badIcon)
		if _, err := InspectPreviewPlugin(previewArchive(t, withIcon, "<p/>", "manifest.json", "index.html")); err == nil {
			t.Errorf("accepted unsafe plugin icon %q", badIcon)
		}
	}
}
