package platform

import (
	"context"
	"errors"
	"flag"
	"io"
	"strings"
)

func runAIBResident(ctx context.Context, action string, args []string, out io.Writer) error {
	f := flag.NewFlagSet("forkself resident "+action, flag.ContinueOnError)
	f.SetOutput(out)
	format := f.String("format", "compact", "compact or json output")
	var name, instructions, id string
	if action == "promote" {
		id = "self"
	}
	if (action == "promote" || action == "ensure") && len(args) != 0 && !strings.HasPrefix(args[0], "-") {
		id, args = args[0], args[1:]
	}
	switch action {
	case "list", "ensure":
	case "create", "promote":
		f.StringVar(&name, "name", "", "resident name (up to 128 bytes)")
		f.StringVar(&instructions, "instructions", "", "assignment sent when opening a new session (up to 16000 bytes)")
	default:
		return errors.New("unknown resident subcommand; run forkself resident --help")
	}
	f.Usage = func() {
		usage := "forkself resident " + action
		switch action {
		case "promote":
			usage += " [SESSION_ID|self]"
		case "ensure":
			usage += " ID"
		}
		io.WriteString(out, "Usage: "+usage+" [flags]\n")
		switch action {
		case "promote":
			io.WriteString(out, "Requires the owner's resident management grant on this session. Omit SESSION_ID or use self to bind this conversation. A top-level session can also bind a direct child it started in the same scope. No new session is opened.\n")
		case "list":
			io.WriteString(out, "List residents visible to this authorized session. Check canEnsure before using ensure.\n")
		case "create", "ensure":
			io.WriteString(out, "For authorized project managers in a ready workspace. Only restricted specialists support ensure.\n")
		}
		f.PrintDefaults()
	}
	if err := f.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return nil
		}
		return err
	}
	if f.NArg() != 0 || (*format != "compact" && *format != "json") {
		return errors.New("unexpected arguments or format; run this command with --help")
	}
	method, path := "GET", "/runtime/resident-agents"
	var body any
	switch action {
	case "create", "promote":
		name, instructions = strings.TrimSpace(name), strings.TrimSpace(instructions)
		if name == "" || len(name) > 128 || instructions == "" || len(instructions) > 16000 {
			return errors.New("provide --name (1–128 bytes) and --instructions (1–16000 bytes)")
		}
		data := map[string]string{"name": name, "instructions": instructions}
		if action == "promote" {
			path += "/promote"
			if id != "self" {
				if !strings.HasPrefix(id, "session_") || id == "session_" || !safeID.MatchString(id) {
					return errors.New("provide a session ID or self")
				}
				data["sessionId"] = id
			}
		}
		method, body = "POST", data
	case "ensure":
		if !strings.HasPrefix(id, "agt_") || !safeID.MatchString(id) {
			return errors.New("provide a resident ID from forkself resident list")
		}
		method, path, body = "POST", path+"/"+id+"/ensure-session", struct{}{}
	}
	credentials, ok := injectedAIBCredentials()
	if !ok {
		return errors.New("resident commands require an authorized ForkSelf session")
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
