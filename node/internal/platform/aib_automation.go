package platform

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"io"
	"net/url"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"
)

func requestObject(file string, in io.Reader) (map[string]any, error) {
	if file == "" {
		return nil, errors.New("--file JSON or - is required")
	}
	data, err := aibScriptFile(file, in)
	if err != nil {
		return nil, err
	}
	var obj map[string]any
	dec := json.NewDecoder(strings.NewReader(string(data)))
	dec.UseNumber()
	if !json.Valid(data) || dec.Decode(&obj) != nil || obj == nil {
		return nil, errors.New("expected JSON object")
	}
	return obj, nil
}

func runAIBAutomation(ctx context.Context, action string, args []string, in io.Reader, out io.Writer) error {
	if op, ok := sessionAdminCommands[action]; ok {
		return runSessionAdmin(ctx, action, op, args, in, out)
	}
	f := flag.NewFlagSet("forkself automation "+action, flag.ContinueOnError)
	f.SetOutput(out)
	format := f.String("format", "compact", "compact or json")
	var project, file, kind, cursor string
	var source, resident, chatID, reason string
	var capability, duration string
	var target, expected int64
	var limit int
	var personal, system bool
	switch action {
	case "request-access", "route-preview", "route-request":
		if action == "request-access" {
			f.Func("capability", "capability from forkself automation permissions", func(value string) error {
				if capability != "" || !validSessionCapability(value) {
					return errors.New("choose one capability from forkself automation permissions")
				}
				capability = value
				return nil
			})
			f.Func("duration", "request hour or always, subject to approval", func(value string) error {
				if duration != "" || value != "hour" && value != "always" {
					return errors.New("choose one of hour or always")
				}
				duration = value
				return nil
			})
		} else {
			f.StringVar(&source, "source", "", "required event source ID")
			f.StringVar(&resident, "resident", "", "required resident ID")
			f.Func("chat-id", "Feishu chat ID (oc_...). Omit only for an explicitly requested whole-channel route", func(value string) error {
				if !strings.HasPrefix(value, "oc_") || len(value) <= 3 || len(value) > 128 || !utf8.ValidString(value) || strings.ContainsFunc(value, unicode.IsSpace) || strings.ContainsFunc(value, unicode.IsControl) {
					return errors.New("expected a Feishu chat ID (oc_...) without whitespace")
				}
				chatID = value
				return nil
			})
		}
		if action != "route-preview" {
			f.StringVar(&reason, "reason", "", "reason for the user (up to 500 characters)")
		}
		f.Usage = func() {
			io.WriteString(out, "Usage: "+f.Name()+" [flags]\n"+aibAutomationGuidance)
			f.PrintDefaults()
		}
	case "discover", "rollback":
		f.StringVar(&project, "project", "", "project ID")
		f.BoolVar(&personal, "personal", false, "personal scope")
		f.BoolVar(&system, "system", false, "system scope")
		if action == "discover" {
			f.StringVar(&kind, "kind", "", "inventory kind, including channels, event_sources, residents and message_routes with permission")
			f.StringVar(&cursor, "cursor", "", "page cursor")
			f.IntVar(&limit, "limit", 0, "page size")
		} else {
			f.Int64Var(&target, "target-version", -1, "release to restore")
			f.Int64Var(&expected, "expected-version", -1, "current release")
		}
	case "validate", "dry-run", "apply":
		f.StringVar(&file, "file", "", "full JSON request or -")
	default:
		return errors.New("unknown automation subcommand")
	}
	if err := f.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return nil
		}
		return err
	}
	if f.NArg() != 0 || *format != "compact" && *format != "json" || personal && system || project != "" && (system || personal || !safeID.MatchString(project)) || limit < 0 {
		return errors.New("invalid arguments or conflicting scopes")
	}
	cred, err := loadAIBCredentials()
	if err != nil {
		return err
	}
	client, err := newAIBClient(cred)
	if err != nil {
		return err
	}
	path, method := "/automation/"+action, "POST"
	runtime := strings.HasPrefix(cred.Token, "asess_")
	if runtime {
		if action == "rollback" {
			return errors.New("rollback requires human authorization")
		}
		path = "/runtime" + path
	}
	scope := "personal"
	if system {
		scope = "system"
	} else if project != "" {
		scope = "project"
	} else if runtime && !personal {
		scope = ""
	}
	var body any
	switch action {
	case "request-access", "route-preview", "route-request":
		if !runtime {
			return errors.New("automation access and route requests require a Session credential")
		}
		request := map[string]string{}
		if action == "request-access" {
			if capability != "" {
				request["capability"] = capability
			}
			if duration != "" {
				request["duration"] = duration
			}
		} else {
			if !safeID.MatchString(source) || !safeID.MatchString(resident) {
				return errors.New("valid --source and --resident IDs are required")
			}
			request["sourceId"], request["residentId"] = source, resident
			if chatID != "" {
				request["chatId"] = chatID
			}
		}
		if !utf8.ValidString(reason) || utf8.RuneCountInString(reason) > 500 || strings.ContainsRune(reason, 0) {
			return errors.New("--reason must be valid UTF-8 text of at most 500 characters without NUL")
		}
		if reason = strings.TrimSpace(reason); reason != "" {
			request["reason"] = reason
		}
		body = request
	case "discover":
		method = "GET"
		q := url.Values{}
		for k, v := range map[string]string{"scope": scope, "scopeId": project, "kind": kind, "cursor": cursor} {
			if v != "" {
				q.Set(k, v)
			}
		}
		if limit > 0 {
			q.Set("limit", strconv.Itoa(limit))
		}
		if len(q) > 0 {
			path += "?" + q.Encode()
		}
	case "rollback":
		if target < 0 || expected < 0 || target > 1<<53-1 || expected > 1<<53-1 {
			return errors.New("valid --target-version and --expected-version required")
		}
		ref := map[string]string{"scope": scope}
		if project != "" {
			ref["id"] = project
		}
		body = map[string]any{"scope": ref, "targetVersion": target, "expectedVersion": expected}
	default:
		if file == "" {
			return errors.New("--file is required")
		}
		raw, err := aibScriptFile(file, in)
		if err != nil {
			return err
		}
		if !json.Valid(raw) || !strings.HasPrefix(strings.TrimSpace(string(raw)), "{") {
			return errors.New("expected full JSON request object")
		}
		body = json.RawMessage(raw)
	}
	raw, _, err := client.requestWithLimit(ctx, method, path, body, aibResponseLimit)
	if err != nil {
		return err
	}
	return printAIB(out, raw, *format)
}
