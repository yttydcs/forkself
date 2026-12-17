package platform

import (
	"context"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"path"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

type aibFilesRequest struct {
	Path           string `json:"path,omitempty"`
	MachineID      string `json:"machineId,omitempty"`
	WorkspaceID    string `json:"workspaceId,omitempty"`
	SessionID      string `json:"sessionId,omitempty"`
	Against        string `json:"against,omitempty"`
	ExpectedSHA256 string `json:"expectedSHA256,omitempty"`
	Name           string `json:"name,omitempty"`
	ChangedOnly    bool   `json:"changedOnly,omitempty"`
	Details        bool   `json:"details,omitempty"`
	Offset         int    `json:"offset,omitempty"`
	Limit          int    `json:"limit,omitempty"`
}

func workspaceFilePath(input string) (string, error) {
	input = strings.ReplaceAll(input, "\\", "/")
	if input == "" || !utf8.ValidString(input) || strings.Contains(input, ":") || strings.ContainsFunc(input, unicode.IsControl) || strings.HasPrefix(input, "/") {
		return "", errors.New("use a workspace-relative file or directory path")
	}
	for _, segment := range strings.Split(input, "/") {
		if segment == ".." {
			return "", errors.New("workspace-relative paths must not contain '..'")
		}
	}
	clean := path.Clean(input)
	if !fs.ValidPath(clean) || len(clean) > 1024 {
		return "", errors.New("invalid workspace-relative path")
	}
	return clean, nil
}

func runAIBFiles(ctx context.Context, args []string, out io.Writer) error {
	const usage = "use forkself files list, diff, push, pull, send, publish or inbox"
	if len(args) == 0 {
		return errors.New(usage)
	}
	action, args := args[0], args[1:]
	if action == "--help" || action == "-h" {
		_, err := fmt.Fprintln(out, usage+"\nRun forkself files <command> --help for paths and options.")
		return err
	}
	f := flag.NewFlagSet("forkself files "+action, flag.ContinueOnError)
	f.SetOutput(out)
	format := f.String("format", "compact", "compact or json output")
	var req aibFilesRequest
	transfer := action == "push" || action == "pull"
	compare := transfer || action == "diff"
	switch action {
	case "list", "diff", "push", "pull":
		f.Func("machine", "peer machine ID or unique name for the same logical workspace", aibMachineSelector(&req.MachineID))
		f.StringVar(&req.WorkspaceID, "workspace", "", "peer workspace replica ID")
		if action != "push" {
			f.StringVar(&req.Against, "against", "", "delivery or published manifest ID instead of a live peer")
		}
		if compare {
			f.BoolVar(&req.Details, "details", false, "include per-path status and content hashes")
			f.BoolVar(&req.ChangedOnly, "changed-only", transfer, "omit unchanged files from details (identical files are never copied)")
		}
		if transfer {
			f.StringVar(&req.ExpectedSHA256, "expect-sha256", "", "authorize replacing one file only if its destination has this SHA-256")
		}
	case "send", "publish":
		f.StringVar(&req.Name, "name", "", "delivery name (required for publish)")
		if action == "send" {
			f.StringVar(&req.SessionID, "to", "", "recipient session ID")
		}
	case "inbox":
	default:
		return errors.New(usage)
	}
	if action == "list" || action == "diff" || action == "inbox" {
		f.IntVar(&req.Offset, "offset", 0, "first entry index")
		f.IntVar(&req.Limit, "limit", 500, "maximum entries to display (1..1000)")
	}
	optionalPath := action == "list" || action == "diff"
	f.Usage = func() {
		arg := " PATH"
		if optionalPath {
			arg = " [PATH]"
		} else if action == "inbox" {
			arg = ""
		}
		fmt.Fprintln(out, "Usage: "+f.Name()+arg+" [flags]")
		if action != "inbox" {
			fmt.Fprintln(out, "Paths are relative to the workspace root. Directories are recursive. Use . for the whole workspace.")
		}
		f.PrintDefaults()
	}
	var paths []string
	if len(args) > 0 && !strings.HasPrefix(args[0], "-") {
		paths, args = args[:1:1], args[1:]
	}
	if err := f.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return nil
		}
		return err
	}
	paths = append(paths, f.Args()...)
	if action == "inbox" {
		if len(paths) != 0 {
			return errors.New("files inbox takes no path")
		}
	} else {
		if len(paths) == 0 && optionalPath {
			paths = []string{"."}
		}
		if len(paths) != 1 {
			return errors.New("provide one file or directory path relative to the workspace")
		}
		var err error
		if req.Path, err = workspaceFilePath(paths[0]); err != nil {
			return err
		}
	}
	if *format != "compact" && *format != "json" {
		return errors.New("format must be compact or json")
	}
	if req.Offset < 0 || f.Lookup("limit") != nil && (req.Limit < 1 || req.Limit > 1000) {
		return errors.New("offset must be non-negative and limit must be within 1..1000")
	}
	var invalid string
	f.Visit(func(opt *flag.Flag) {
		switch opt.Name {
		case "workspace", "against", "to":
			if !safeID.MatchString(opt.Value.String()) {
				invalid = "--" + opt.Name + " requires a valid ID"
			}
		case "expect-sha256":
			if _, err := hex.DecodeString(req.ExpectedSHA256); len(req.ExpectedSHA256) != 64 || err != nil {
				invalid = "--expect-sha256 requires a 64-digit hexadecimal destination hash"
			}
			req.ExpectedSHA256 = strings.ToLower(req.ExpectedSHA256)
		}
	})
	if invalid != "" {
		return errors.New(invalid)
	}
	peer := req.MachineID != "" || req.WorkspaceID != ""
	if req.Against != "" && peer {
		return errors.New("--against cannot be combined with --machine or --workspace")
	}
	if compare && !peer && req.Against == "" {
		return errors.New("select a peer with --machine or --workspace, or use --against for diff and pull")
	}
	req.Name = strings.TrimSpace(req.Name)
	if action == "publish" && req.Name == "" || len(req.Name) > 160 || !utf8.ValidString(req.Name) || strings.ContainsFunc(req.Name, unicode.IsControl) {
		return errors.New("provide a valid delivery name with --name")
	}
	if action == "send" && req.SessionID == "" {
		return errors.New("files send requires --to SESSION_ID")
	}
	creds, ok := injectedAIBCredentials()
	if !ok {
		return errors.New("files requires an active ForkSelf session")
	}
	client, err := newAIBClient(creds)
	if err != nil {
		return err
	}
	client.http.Timeout = 6 * time.Minute
	raw, _, err := client.requestWithLimit(ctx, http.MethodPost, "/runtime/files/"+action, req, 8<<20)
	if err != nil {
		return err
	}
	return printAIBFiles(out, raw, action, *format, req.Details)
}

type aibFilesDelivery struct {
	ID, Name     string
	Count, Bytes int64
}

type aibFilesHash struct {
	SHA256 string
	Size   int64
}

type aibFilesSummary struct {
	Total, Equal, LocalOnly, RemoteOnly, LocalChanged, RemoteChanged, Conflict, Unknown int64
	LocalBytes, RemoteBytes, Transferred, BytesTransferred, Skipped                     int64
}

func printAIBFiles(out io.Writer, raw json.RawMessage, action, format string, details bool) error {
	var result struct {
		aibFilesDelivery
		Total, Offset, Excluded int64
		Summary                 *aibFilesSummary
		Entries                 []struct {
			aibFilesHash
			Path, Status         string
			Local, Remote        *aibFilesHash
			Skipped, Transferred bool
		}
		Items []aibFilesDelivery
	}
	if err := json.Unmarshal(raw, &result); err != nil {
		return err
	}
	s := result.Summary
	transfer := action == "push" || action == "pull"
	if (transfer || action == "diff") && s == nil {
		return errors.New("workspace file response is missing the comparison summary")
	}
	if format == "json" {
		if err := printAIB(out, raw, format); err != nil {
			return err
		}
	} else {
		var text strings.Builder
		printDelivery := func(d aibFilesDelivery) {
			fmt.Fprintf(&text, "%s  %s  files=%d bytes=%d\n", aibTerminalText(d.ID), aibTerminalText(d.Name), d.Count, d.Bytes)
		}
		switch action {
		case "inbox":
			for _, item := range result.Items {
				printDelivery(item)
			}
		case "send", "publish":
			printDelivery(result.aibFilesDelivery)
		case "list":
			for _, e := range result.Entries {
				fmt.Fprintf(&text, "%s  %d  %s\n", aibTerminalText(e.SHA256), e.Size, aibTerminalText(e.Path))
			}
		default:
			fmt.Fprintf(&text, "total=%d equal=%d localOnly=%d remoteOnly=%d localChanged=%d remoteChanged=%d conflict=%d unknown=%d\n", s.Total, s.Equal, s.LocalOnly, s.RemoteOnly, s.LocalChanged, s.RemoteChanged, s.Conflict, s.Unknown)
			fmt.Fprintf(&text, "localBytes=%d remoteBytes=%d\n", s.LocalBytes, s.RemoteBytes)
			if transfer {
				fmt.Fprintf(&text, "transferred=%d bytesTransferred=%d skipped=%d\n", s.Transferred, s.BytesTransferred, s.Skipped)
			}
			if details {
				for _, e := range result.Entries {
					fmt.Fprintf(&text, "%s  %s", aibTerminalText(e.Status), aibTerminalText(e.Path))
					if e.Local != nil {
						fmt.Fprintf(&text, "  local=%s", aibTerminalText(e.Local.SHA256))
					}
					if e.Remote != nil {
						fmt.Fprintf(&text, "  remote=%s", aibTerminalText(e.Remote.SHA256))
					}
					if e.Skipped {
						text.WriteString("  skipped")
					} else if e.Transferred {
						text.WriteString("  transferred")
					}
					text.WriteByte('\n')
				}
			}
		}
		if result.Excluded > 0 {
			fmt.Fprintf(&text, "excluded=%d\n", result.Excluded)
		}
		if action == "inbox" || action == "list" || details {
			fmt.Fprintf(&text, "offset=%d entries=%d\n", result.Offset, result.Total)
		}
		if _, err := io.WriteString(out, text.String()); err != nil {
			return err
		}
	}
	if transfer && s.Skipped > 0 {
		return errors.New("transfer incomplete: inspect files diff --details before retrying a conflicting destination")
	}
	return nil
}
