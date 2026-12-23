package platform

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"path/filepath"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"
)

const (
	replyMediaLimit   = 8 << 20
	replyTextLimit    = 24 << 10
	replyRequestLimit = 12 << 20
)

type aibReplyBlock struct {
	Type     string          `json:"type"`
	Text     string          `json:"text,omitempty"`
	AssetID  string          `json:"assetId,omitempty"`
	Name     string          `json:"name,omitempty"`
	Content  []byte          `json:"contentBase64,omitempty"`
	Provider string          `json:"provider,omitempty"`
	Payload  json.RawMessage `json:"payload,omitempty"`
}

func runAIBMessageReply(ctx context.Context, action string, args []string, in io.Reader, out io.Writer) error {
	f := flag.NewFlagSet("forkself message "+action, flag.ContinueOnError)
	f.SetOutput(out)
	format := f.String("format", "compact", "compact or json output")
	var event, provider, kind, arg string
	f.Func("event", "verified original evt_ ID (defaults to the current unambiguous inbound event)", func(value string) error {
		if event != "" || !aibScriptID(value, "evt_") {
			return errors.New("provide one valid evt_ event ID")
		}
		event = value
		return nil
	})
	f.Usage = func() {
		fmt.Fprintln(out, "Usage:", f.Name(), "[--event EVENT_ID] [flags]")
		fmt.Fprintln(out, "Uses the injected ForkSelf Session credential. The platform determines the original conversation.")
		if action == "reply" {
			fmt.Fprintln(out, "Requires messages.reply. Select exactly one content flag. An explicit reply replaces the automatic final answer.")
			fmt.Fprintln(out, `Example: forkself message reply --content '[{"type":"markdown","text":"Result"},{"type":"image","assetId":"asset_..."}]'`)
			fmt.Fprintln(out, "Use forkself message capabilities to check support before replying. Send file, audio or native blocks alone.")
		}
		f.PrintDefaults()
	}
	if action == "reply" {
		f.Func("provider", "required provider ID for --native, e.g. feishu", func(value string) error {
			if provider != "" || !safeID.MatchString(value) {
				return errors.New("provide one valid provider ID")
			}
			provider = value
			return nil
		})
		register := func(name, help string) {
			f.Func(name, help, func(value string) error {
				if kind != "" {
					return errors.New("choose exactly one reply content flag")
				}
				kind, arg = name, value
				return nil
			})
		}
		register("text", "plain text")
		register("markdown", "Markdown text")
		register("image", "local image path (up to 8 MiB)")
		register("file", "local file path (up to 8 MiB)")
		register("content", "JSON array of content blocks or - for stdin")
		register("native", "native JSON object or - for stdin, with --provider")
	}
	if err := f.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return nil
		}
		return err
	}
	if f.NArg() != 0 || (*format != "compact" && *format != "json") {
		return errors.New("unexpected arguments or output format; use --help")
	}
	if action == "reply" && kind == "" {
		return errors.New("choose one of --text, --markdown, --image, --file, --content or --native")
	}
	if (kind == "native") != (provider != "") {
		return errors.New("use --provider with --native only; specify both flags")
	}
	credentials, ok := injectedAIBCredentials()
	if !ok || !credentials.isSession() {
		return errors.New("message " + action + " requires an injected Session credential")
	}
	client, err := newAIBClient(credentials)
	if err != nil {
		return err
	}

	path := "/runtime/messages/" + action
	if action == "capabilities" {
		if event != "" {
			path += "?eventId=" + url.QueryEscape(event)
		}
		raw, _, err := client.request(ctx, http.MethodGet, path, nil)
		if err != nil {
			return err
		}
		return printAIB(out, raw, *format)
	}
	blocks, err := aibReplyContent(kind, arg, provider, in)
	if err != nil {
		return err
	}
	body := struct {
		EventID string          `json:"eventId,omitempty"`
		Content []aibReplyBlock `json:"content"`
	}{event, blocks}
	client.idempotencyKey = uuid.NewString()
	raw, response, err := client.request(ctx, http.MethodPost, path, body)
	if err != nil {
		var failure *aibHTTPError
		if response != nil || aibResponseLost(err) || errors.As(err, &failure) && failure.status >= 500 {
			return fmt.Errorf("reply outcome unknown; check delivery before sending again: %w", err)
		}
		return err
	}
	return printAIB(out, raw, *format)
}

func aibReplyContent(kind, arg, provider string, in io.Reader) ([]aibReplyBlock, error) {
	blocks := []aibReplyBlock{{Type: kind}}
	switch kind {
	case "text", "markdown":
		blocks[0].Text = arg
	case "image", "file":
		name := filepath.Base(arg)
		if strings.Contains(arg, "://") || !validDeliveryName(name) {
			return nil, errors.New("provide a regular local file with a safe filename up to 180 bytes")
		}
		// Inline bytes keep this to one reply. file deliver would also create a separate chat attachment.
		content, err := readSessionAttachment(arg, replyMediaLimit)
		if err != nil {
			return nil, err
		}
		blocks[0].Name, blocks[0].Content = name, content
	case "content", "native":
		limit := replyRequestLimit
		if kind == "native" {
			limit = replyTextLimit
		}
		input := io.Reader(strings.NewReader(arg))
		if arg == "-" {
			if in == nil {
				return nil, errors.New("provide JSON on stdin")
			}
			input = in
		}
		raw, err := io.ReadAll(io.LimitReader(input, int64(limit)+1))
		if err != nil {
			return nil, err
		}
		if len(raw) > limit {
			return nil, fmt.Errorf("--%s exceeds %d bytes", kind, limit)
		}
		if !utf8.Valid(raw) || !json.Valid(raw) {
			return nil, fmt.Errorf("--%s requires one JSON value", kind)
		}
		if kind == "native" {
			blocks[0].Provider, blocks[0].Payload = provider, bytes.TrimSpace(raw)
		} else {
			blocks = nil
			decoder := json.NewDecoder(bytes.NewReader(raw))
			decoder.DisallowUnknownFields()
			if token, err := decoder.Token(); err != nil || token != json.Delim('[') {
				return nil, errors.New("--content requires an array of reply blocks")
			}
			// Bound the decoded slice even when stdin contains many tiny objects.
			for decoder.More() {
				if len(blocks) >= 16 {
					return nil, errors.New("a reply must contain 1 to 16 blocks")
				}
				var block aibReplyBlock
				if err := decoder.Decode(&block); err != nil {
					return nil, fmt.Errorf("--content block %d: %w", len(blocks)+1, err)
				}
				blocks = append(blocks, block)
			}
		}
	}
	if err := validateAIBReply(blocks); err != nil {
		return nil, err
	}
	return blocks, nil
}

func validateAIBReply(blocks []aibReplyBlock) error {
	if len(blocks) < 1 || len(blocks) > 16 {
		return errors.New("a reply must contain 1 to 16 blocks")
	}
	var media, text int
	for _, block := range blocks {
		if len(blocks) > 1 && (block.Type == "file" || block.Type == "audio" || block.Type == "native") {
			return errors.New("file, audio and native replies each require a single block")
		}
		if block.Type != "native" && (block.Provider != "" || block.Payload != nil) {
			return errors.New("provider and payload require a native reply")
		}
		switch block.Type {
		case "text", "markdown":
			text += len(block.Text)
			if strings.TrimSpace(block.Text) == "" || !utf8.ValidString(block.Text) || text > replyTextLimit {
				return errors.New("provide non-empty UTF-8 text or Markdown totaling at most 24 KiB")
			}
		case "image", "file", "audio", "video":
			media += len(block.Content)
			asset := safeID.MatchString(block.AssetID) && block.Name == "" && block.Content == nil
			inline := block.AssetID == "" && validDeliveryName(block.Name) && len(block.Content) > 0
			if block.Text != "" || (!asset && !inline) || media > replyMediaLimit {
				return errors.New("media requires a session assetId or name and contentBase64 totaling at most 8 MiB")
			}
			continue
		case "native":
			if block.Text != "" || !safeID.MatchString(block.Provider) || len(block.Payload) > replyTextLimit ||
				len(block.Payload) == 0 || block.Payload[0] != '{' {
				return errors.New("native replies require a provider ID and JSON object up to 24 KiB")
			}
		default:
			return errors.New("unsupported reply block; use the platform question or approval flow for interactions")
		}
		if block.AssetID != "" || block.Name != "" || block.Content != nil {
			return errors.New("assetId and file data require a media block")
		}
	}
	return nil
}
