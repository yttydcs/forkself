package platform

import (
	"context"
	"errors"
	"flag"
	"io"
	"net/url"
	"strings"
)

func runAIBProject(ctx context.Context, action string, args []string, out io.Writer) error {
	f := flag.NewFlagSet("forkself project "+action, flag.ContinueOnError)
	f.SetOutput(out)
	format := f.String("format", "compact", "compact or json")
	var id, message, query string
	switch action {
	case "list":
		f.StringVar(&query, "query", "", "exact project name, ID or alias")
	case "send", "reply":
		if len(args) > 0 && !strings.HasPrefix(args[0], "-") {
			id, args = args[0], args[1:]
		}
		f.StringVar(&message, "message", "", "only content needed for this project request (up to 16000 bytes)")
	default:
		return errors.New("use forkself project list, send or reply")
	}
	if err := f.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return nil
		}
		return err
	}
	if f.NArg() != 0 || *format != "compact" && *format != "json" {
		return errors.New("unexpected arguments or format; run forkself project " + action + " --help")
	}
	method, path := "GET", "/runtime/my/projects"
	var body any
	if action == "list" {
		if query != "" {
			path += "?query=" + url.QueryEscape(strings.TrimSpace(query))
		}
	} else {
		message = strings.TrimSpace(message)
		if message == "" || len(message) > 16000 || !safeID.MatchString(id) {
			return errors.New("provide an ID and --message (1–16000 bytes)")
		}
		method, path = "POST", "/runtime/project-requests"
		data := map[string]string{"message": message}
		if action == "send" {
			if !strings.HasPrefix(id, "project_") {
				return errors.New("use a project ID from forkself project list")
			}
			data["projectId"] = id
		} else {
			if !strings.HasPrefix(id, "prq_") || len(id) != 36 {
				return errors.New("use a request ID from a received project request")
			}
			path += "/" + id + "/reply"
		}
		body = data
	}
	credentials, ok := injectedAIBCredentials()
	if !ok {
		return errors.New("project messages require an authorized router or a project coordinator session")
	}
	client, err := newAIBClient(credentials)
	if err != nil {
		return err
	}
	raw, _, err := client.request(ctx, method, path, body)
	if err != nil {
		return err
	}
	return printAIB(out, raw, *format)
}
