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
	switch action {
	case "list":
	case "create":
		f.StringVar(&name, "name", "", "project specialist name (up to 128 bytes)")
		f.StringVar(&instructions, "instructions", "", "assignment sent when opening a new session (up to 16000 bytes)")
	case "ensure":
		if len(args) != 0 && !strings.HasPrefix(args[0], "-") {
			id, args = args[0], args[1:]
		}
	default:
		return errors.New("unknown resident subcommand; run forkself resident --help")
	}
	f.Usage = func() {
		usage := "forkself resident " + action
		if action == "ensure" {
			usage += " ID"
		}
		io.WriteString(out, "Usage: "+usage+" [flags]\nRequires a project administrator's project automation configuration session.\n")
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
	case "create":
		name, instructions = strings.TrimSpace(name), strings.TrimSpace(instructions)
		if name == "" || len(name) > 128 || instructions == "" || len(instructions) > 16000 {
			return errors.New("provide --name (1–128 bytes) and --instructions (1–16000 bytes)")
		}
		method, body = "POST", map[string]string{"name": name, "instructions": instructions}
	case "ensure":
		if !strings.HasPrefix(id, "agt_") || !safeID.MatchString(id) {
			return errors.New("provide a resident ID from forkself resident list")
		}
		method, path, body = "POST", path+"/"+id+"/ensure-session", struct{}{}
	}
	credentials, ok := injectedAIBCredentials()
	if !ok {
		return errors.New("resident commands require an authorized project session")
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
