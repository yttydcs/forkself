package platform

import (
	"context"
	"errors"
	"flag"
	"io"
	"regexp"
	"strconv"
	"strings"
)

type sessionAdminCommand struct{ method, path string }

var sessionAdminCommands = map[string]sessionAdminCommand{
	"permissions":     {"GET", "/runtime/automation/permissions"},
	"grants":          {"GET", "/session-grants"},
	"grant":           {"PUT", "/session-grants"},
	"revoke":          {"PUT", "/session-grants"},
	"settings":        {"GET", "/system-settings"},
	"settings-update": {"PUT", "/system-settings"},
	"releases":        {"GET", "/node-releases"},
	"release-sync":    {"POST", "/node-releases/sync"},
	"update-batch":    {"POST", "/machines/update-batch"},
}

var scriptCapability = regexp.MustCompile(`^scripts\.(?:run|cancel):scr_[0-9a-f]{32}:([1-9][0-9]*)$`)

func validSessionCapability(value string) bool {
	switch value {
	case "automation_config", "projects.manage", "messages.inspect", "messages.reply", "messages.send", "messages.route", "platform.inspect", "platform.settings", "platform.devices", "platform.admin":
		return true
	}
	m := scriptCapability.FindStringSubmatch(value)
	if m == nil {
		return false
	}
	_, err := strconv.ParseInt(m[1], 10, 64)
	return err == nil
}

func runSessionAdmin(ctx context.Context, action string, op sessionAdminCommand, args []string, in io.Reader, out io.Writer) error {
	f := flag.NewFlagSet("forkself automation "+action, flag.ContinueOnError)
	f.SetOutput(out)
	format := f.String("format", "compact", "compact or json")
	var session, resident, capability, duration, file string
	field := func(name, help string, dest *string) {
		f.Func(name, help, func(value string) error {
			if *dest != "" || value == "" {
				return errors.New("provide a single, non-empty value")
			}
			*dest = value
			return nil
		})
	}
	grant := action == "grant" || action == "revoke"
	if grant {
		field("session", "session ID", &session)
		field("resident", "resident ID", &resident)
		field("capability", "capability from forkself automation permissions", &capability)
		if action == "grant" {
			field("duration", "hour or always", &duration)
		}
	} else if op.method != "GET" {
		field("file", "full JSON request or -", &file)
	}
	if err := f.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return nil
		}
		return err
	}
	if f.NArg() != 0 || *format != "compact" && *format != "json" {
		return errors.New("invalid arguments or format")
	}
	cred, err := loadAIBCredentials()
	if err != nil {
		return err
	}
	if !strings.HasPrefix(cred.Token, "asess_") {
		return errors.New("this action requires a Session credential")
	}
	client, err := newAIBClient(cred)
	if err != nil {
		return err
	}
	var body any
	if grant {
		if (session == "") == (resident == "") || !validSessionCapability(capability) {
			return errors.New("provide exactly one --session or --resident and a valid --capability")
		}
		kind, id := "session", session
		if resident != "" {
			kind, id = "resident", resident
		}
		if !safeID.MatchString(id) {
			return errors.New("invalid grant target ID")
		}
		if action == "revoke" {
			duration = "revoke"
		} else if duration != "hour" && duration != "always" {
			return errors.New("specify --duration hour or always")
		}
		body = map[string]string{"kind": kind, "id": id, "capability": capability, "mode": duration}
	} else if op.method != "GET" {
		body, err = requestObject(file, in)
		if err != nil {
			return err
		}
	}
	raw, _, err := client.requestWithLimit(ctx, op.method, op.path, body, aibResponseLimit)
	if err != nil {
		return err
	}
	return printAIB(out, raw, *format)
}
