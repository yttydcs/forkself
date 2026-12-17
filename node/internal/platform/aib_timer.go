package platform

import (
	"context"
	"errors"
	"flag"
	"io"
	"strings"
	"time"
)

func runAIBTimer(ctx context.Context, action string, args []string, out io.Writer) error {
	fs := flag.NewFlagSet("forkself timer "+action, flag.ContinueOnError)
	fs.SetOutput(out)
	format := fs.String("format", "compact", "compact or json output")
	var id, message, at, after, cron, tz string
	switch action {
	case "create":
		fs.StringVar(&message, "message", "", "message to send when due")
		fs.StringVar(&at, "at", "", "one-time RFC3339 timestamp")
		fs.StringVar(&after, "after", "", "one-time delay, e.g. 30m")
		fs.StringVar(&cron, "cron", "", "recurring five-field cron expression")
		fs.StringVar(&tz, "tz", "", "IANA time zone for cron (default UTC)")
	case "list":
	case "pause", "resume", "cancel":
		if len(args) > 0 && !strings.HasPrefix(args[0], "-") {
			id, args = args[0], args[1:]
		}
	default:
		return errors.New("timer requires create, list, pause, resume or cancel")
	}
	if err := fs.Parse(args); err != nil {
		return err
	}
	if fs.NArg() != 0 || (*format != "compact" && *format != "json") {
		return errors.New("unexpected timer argument or invalid format")
	}
	method, path := "POST", "/runtime/timers"
	var body any
	switch action {
	case "create":
		input := map[string]string{"message": strings.TrimSpace(message)}
		for k, v := range map[string]string{"at": at, "after": after, "cron": cron} {
			if v = strings.TrimSpace(v); v != "" {
				input[k] = v
			}
		}
		if input["message"] == "" || len(input) != 2 || (tz != "" && input["cron"] == "") {
			return errors.New("provide --message and exactly one of --at, --after, or --cron [--tz]")
		}
		if input["after"] != "" {
			if d, err := time.ParseDuration(input["after"]); err != nil || d <= 0 {
				return errors.New("--after requires a positive duration, e.g. 30m")
			}
		}
		if input["at"] != "" {
			if _, err := time.Parse(time.RFC3339, input["at"]); err != nil {
				return errors.New("--at requires an RFC3339 timestamp")
			}
		}
		if tz != "" {
			input["tz"] = tz
		}
		body = input
	case "list":
		method = "GET"
	default:
		if !aibScriptID(id, "timer_") {
			return errors.New("a timer ID is required")
		}
		path += "/" + id + "/" + action
		body = struct{}{}
	}
	cred, err := loadAIBCredentials()
	if err != nil {
		return err
	}
	if !strings.HasPrefix(cred.Token, "asess_") {
		return errors.New("timers require a project Session credential")
	}
	client, err := newAIBClient(cred)
	if err != nil {
		return err
	}
	raw, _, err := client.request(ctx, method, path, body)
	if err != nil {
		return err
	}
	return printAIB(out, raw, *format)
}
