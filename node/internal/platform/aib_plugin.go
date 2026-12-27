package platform

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"path/filepath"
	"strings"
	"unicode/utf8"
)

const aibPluginHelp = `  forkself plugin dev DIR [--format compact|json]
      Attach preview.fsplugin.zip to this chat for the user to inspect and try. Installation requires user confirmation.
      Only DIR/manifest.json (UTF-8 JSON object, up to 8 KiB) and DIR/index.html (self-contained UTF-8, up to 1 MiB) are included.
`

func runAIBPlugin(ctx context.Context, args []string, out io.Writer) error {
	f := flag.NewFlagSet("forkself plugin dev", flag.ContinueOnError)
	f.SetOutput(out)
	f.Usage = func() { fmt.Fprint(out, aibPluginHelp) }
	format := f.String("format", "compact", "compact or json output")
	if len(args) == 1 && args[0] == "--help" {
		_, err := io.WriteString(out, aibPluginHelp)
		return err
	}
	if len(args) == 0 || args[0] != "dev" {
		return errors.New("expected plugin dev. Run forkself plugin --help")
	}
	args = args[1:]
	var dir string
	if len(args) > 0 && !strings.HasPrefix(args[0], "-") {
		dir, args = args[0], args[1:]
	}
	if err := f.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return nil
		}
		return err
	}
	if dir == "" || strings.Contains(dir, "://") || f.NArg() != 0 {
		return errors.New("plugin dev requires one local directory")
	}
	if *format != "compact" && *format != "json" {
		return errors.New("format must be compact or json")
	}
	return deliverSessionAttachment(ctx, "plugin dev", "preview.fsplugin.zip", *format, out, func() ([]byte, error) {
		return packagePreviewPlugin(dir)
	})
}

// Read only the two entry points. A development directory can also contain
// private source files or credentials that must never become chat attachments.
func packagePreviewPlugin(dir string) ([]byte, error) {
	manifest, err := readSessionAttachment(filepath.Join(dir, "manifest.json"), 8<<10)
	if err != nil {
		return nil, fmt.Errorf("cannot read manifest.json: %w", err)
	}
	if !utf8.Valid(manifest) || !json.Valid(manifest) || bytes.TrimSpace(manifest)[0] != '{' {
		return nil, errors.New("manifest.json must contain a UTF-8 JSON object")
	}
	html, err := readSessionAttachment(filepath.Join(dir, "index.html"), 1<<20)
	if err != nil {
		return nil, fmt.Errorf("cannot read index.html: %w", err)
	}
	if !utf8.Valid(html) || bytes.IndexByte(html, 0) >= 0 || len(bytes.TrimSpace(html)) == 0 {
		return nil, errors.New("index.html must contain non-empty UTF-8 text without NUL characters")
	}
	var data bytes.Buffer
	w := zip.NewWriter(&data)
	for _, file := range []struct {
		name string
		body []byte
	}{{"manifest.json", manifest}, {"index.html", html}} {
		entry, err := w.Create(file.name)
		if err != nil {
			return nil, err
		}
		if _, err := entry.Write(file.body); err != nil {
			return nil, err
		}
	}
	if err := w.Close(); err != nil {
		return nil, err
	}
	return data.Bytes(), nil
}
