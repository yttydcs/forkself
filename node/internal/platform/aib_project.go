package platform

import (
	"context"
	"errors"
	"flag"
	"io"
	"net/url"
	"strings"
)

func runAIBProject(ctx context.Context, action string, args []string, in io.Reader, out io.Writer) error {
	f := flag.NewFlagSet("forkself project "+action, flag.ContinueOnError)
	f.SetOutput(out)
	format := f.String("format", "compact", "compact or json")
	var id, message, query, confirmName string
	var name, description, machine, cwd, mode, locName, remote, branch, file string
	var clearRepo bool
	switch action {
	case "list":
		f.StringVar(&query, "query", "", "exact project name, ID or alias")
	case "send", "reply":
		if len(args) > 0 && !strings.HasPrefix(args[0], "-") {
			id, args = args[0], args[1:]
		}
		f.StringVar(&message, "message", "", "only content needed for this project request (up to 16000 bytes)")
	case "machines":
	case "probe":
		f.StringVar(&machine, "machine", "", "machine ID or exact machine name")
		f.StringVar(&cwd, "cwd", "", "optional directory within the machine's allowed roots")
	case "create":
		f.StringVar(&name, "name", "", "project name")
		f.StringVar(&description, "description", "", "optional project description")
		f.StringVar(&machine, "machine", "", "optional machine ID or name to bind initially")
		f.StringVar(&cwd, "cwd", "", "optional directory within machine roots (attached mode)")
		f.StringVar(&mode, "mode", "", "location mode: attached or managed")
		f.StringVar(&locName, "location-name", "", "optional bound location label")
		f.StringVar(&remote, "remote", "", "optional primary Git remote URL")
		f.StringVar(&branch, "branch", "", "optional default Git branch")
		f.StringVar(&file, "file", "", "optional full JSON request file or -")
	case "add-location":
		if len(args) > 0 && !strings.HasPrefix(args[0], "-") {
			id, args = args[0], args[1:]
		}
		f.StringVar(&machine, "machine", "", "machine ID or exact machine name")
		f.StringVar(&cwd, "cwd", "", "directory within machine roots (attached mode)")
		f.StringVar(&mode, "mode", "", "attached or managed")
		f.StringVar(&locName, "name", "", "optional location label")
	case "set-repo":
		if len(args) > 0 && !strings.HasPrefix(args[0], "-") {
			id, args = args[0], args[1:]
		}
		f.StringVar(&remote, "remote", "", "primary Git remote URL")
		f.StringVar(&branch, "branch", "", "default Git branch")
		f.StringVar(&description, "description", "", "project description")
		f.BoolVar(&clearRepo, "clear-repo", false, "clear repository manifest")
		f.StringVar(&file, "file", "", "optional full JSON request file or -")
	case "delete":
		if len(args) > 0 && !strings.HasPrefix(args[0], "-") {
			id, args = args[0], args[1:]
		}
		f.StringVar(&confirmName, "confirm-name", "", "exact project name to confirm permanent deletion")
	default:
		return errors.New("use forkself project list, send, reply, machines, probe, create, add-location, set-repo or delete")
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

	var method, path string
	var body any
	switch action {
	case "list":
		method, path = "GET", "/runtime/my/projects"
		if query != "" {
			path += "?query=" + url.QueryEscape(strings.TrimSpace(query))
		}
	case "send", "reply":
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
	case "machines":
		method, path = "GET", "/runtime/projects/machines"
	case "probe":
		machine = strings.TrimSpace(machine)
		if machine == "" {
			return errors.New("provide --machine NAME_OR_ID")
		}
		method, path = "POST", "/runtime/projects/probe"
		payload := map[string]string{"machine": machine}
		if cleanCwd := strings.TrimSpace(cwd); cleanCwd != "" {
			payload["cwd"] = cleanCwd
		}
		body = payload
	case "create":
		method, path = "POST", "/runtime/projects"
		if file != "" {
			if name != "" || description != "" || machine != "" || cwd != "" || mode != "" || locName != "" || remote != "" || branch != "" {
				return errors.New("do not combine --file with inline flags")
			}
			obj, err := requestObject(file, in)
			if err != nil {
				return err
			}
			body = obj
		} else {
			name = strings.TrimSpace(name)
			if name == "" {
				return errors.New("provide --name or --file")
			}
			mode = strings.TrimSpace(mode)
			if mode != "" && mode != "attached" && mode != "managed" {
				return errors.New("--mode must be attached or managed")
			}
			machine = strings.TrimSpace(machine)
			cwd = strings.TrimSpace(cwd)
			if machine == "" && (cwd != "" || mode != "" || strings.TrimSpace(locName) != "") {
				return errors.New("--cwd, --mode and --location-name require --machine")
			}
			payload := map[string]any{"name": name}
			if cleanDesc := strings.TrimSpace(description); cleanDesc != "" {
				payload["description"] = cleanDesc
			}
			remote = strings.TrimSpace(remote)
			branch = strings.TrimSpace(branch)
			if remote != "" || branch != "" {
				manifest := map[string]any{}
				if remote != "" {
					manifest["primaryRemoteUrl"] = remote
				}
				if branch != "" {
					manifest["defaultBranch"] = branch
				}
				payload["repoManifest"] = manifest
			}
			if machine != "" {
				effectiveMode := mode
				if effectiveMode == "" {
					if cwd != "" {
						effectiveMode = "attached"
					} else {
						effectiveMode = "managed"
					}
				}
				if effectiveMode == "attached" && cwd == "" {
					return errors.New("attached mode requires --cwd")
				}
				if effectiveMode == "managed" && remote == "" {
					return errors.New("managed mode without --cwd requires --remote")
				}
				loc := map[string]any{"machineId": machine, "mode": effectiveMode}
				if cwd != "" {
					loc["cwd"] = cwd
				}
				if cleanLocName := strings.TrimSpace(locName); cleanLocName != "" {
					loc["name"] = cleanLocName
				}
				payload["initialLocations"] = []any{loc}
			}
			body = payload
		}
	case "add-location":
		if !strings.HasPrefix(id, "project_") || !safeID.MatchString(id) {
			return errors.New("provide a valid project ID (project_...)")
		}
		machine = strings.TrimSpace(machine)
		if machine == "" {
			return errors.New("provide --machine NAME_OR_ID")
		}
		mode = strings.TrimSpace(mode)
		if mode != "" && mode != "attached" && mode != "managed" {
			return errors.New("--mode must be attached or managed")
		}
		cwd = strings.TrimSpace(cwd)
		effectiveMode := mode
		if effectiveMode == "" {
			if cwd != "" {
				effectiveMode = "attached"
			} else {
				effectiveMode = "managed"
			}
		}
		if effectiveMode == "attached" && cwd == "" {
			return errors.New("attached mode requires --cwd")
		}
		method, path = "POST", "/runtime/projects/"+id+"/locations"
		loc := map[string]any{"machineId": machine, "mode": effectiveMode}
		if cwd != "" {
			loc["cwd"] = cwd
		}
		if cleanName := strings.TrimSpace(locName); cleanName != "" {
			loc["name"] = cleanName
		}
		body = loc
	case "set-repo":
		if !strings.HasPrefix(id, "project_") || !safeID.MatchString(id) {
			return errors.New("provide a valid project ID (project_...)")
		}
		method, path = "PATCH", "/runtime/projects/"+id+"/repo"
		if file != "" {
			if remote != "" || branch != "" || description != "" || clearRepo {
				return errors.New("do not combine --file with inline flags")
			}
			obj, err := requestObject(file, in)
			if err != nil {
				return err
			}
			body = obj
		} else {
			hasDesc := false
			for _, a := range args {
				if a == "--description" || strings.HasPrefix(a, "--description=") || a == "-description" || strings.HasPrefix(a, "-description=") {
					hasDesc = true
					break
				}
			}
			remote = strings.TrimSpace(remote)
			branch = strings.TrimSpace(branch)
			if clearRepo && (remote != "" || branch != "") {
				return errors.New("do not combine --clear-repo with --remote or --branch")
			}
			if !clearRepo && remote == "" && branch == "" && !hasDesc {
				return errors.New("provide --remote, --branch, --description, --clear-repo or --file")
			}
			payload := map[string]any{}
			if clearRepo {
				payload["clearRepo"] = true
			} else if remote != "" || branch != "" {
				manifest := map[string]any{}
				if remote != "" {
					manifest["primaryRemoteUrl"] = remote
				}
				if branch != "" {
					manifest["defaultBranch"] = branch
				}
				payload["repoManifest"] = manifest
			}
			if hasDesc {
				payload["description"] = strings.TrimSpace(description)
			}
			body = payload
		}
	case "delete":
		if !strings.HasPrefix(id, "project_") || !safeID.MatchString(id) {
			return errors.New("provide a valid project ID (project_...)")
		}
		confirmName = strings.TrimSpace(confirmName)
		if confirmName == "" {
			return errors.New("provide --confirm-name EXACT_PROJECT_NAME to confirm deletion")
		}
		method, path = "POST", "/runtime/projects/"+id+"/delete"
		body = map[string]string{"confirmName": confirmName}
	}

	credentials, ok := injectedAIBCredentials()
	if !ok {
		return errors.New("project commands require an active ForkSelf session")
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
