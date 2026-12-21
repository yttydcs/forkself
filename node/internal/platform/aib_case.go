package platform

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net"
	"net/url"
	"os"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf8"
)

const budgetReadOnly = "Session budgets are read-only here. Use the Dashboard to change user or project limits."

// Match the compact and hyphenated UUIDs accepted by the controller's ValidUUIDKey.
var submissionKey = regexp.MustCompile(`(?i)^(?:[0-9a-f]{32}|[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})$`)

type caseCommand struct {
	required                                  []string
	objectiveFile, findingsFile, review, test string
	reviewers                                 aibStringList
	maxSessions                               int
	assignmentRev                             int64

	project, caseID, id   string
	path, status, query   string
	after, view           string
	limit                 int
	body                  map[string]any
	budgetRead, versioned bool
	version               int64
	idempotencyKey        string
}

func runAIBCase(ctx context.Context, domain, action string, args []string, in io.Reader, out io.Writer) error {
	cmd := caseCommand{body: make(map[string]any)}
	f := flag.NewFlagSet("forkself "+domain+" "+action, flag.ContinueOnError)
	f.SetOutput(out)
	format := f.String("format", "compact", "compact or json output")
	op := domain + " " + action
	needsID := action != "create" && op != "case list" && op != "case budget"
	if needsID && len(args) > 0 && !strings.HasPrefix(args[0], "-") {
		cmd.id, args = args[0], args[1:]
	}
	if err := cmd.registerFlags(f, domain, action, needsID); err != nil {
		return err
	}
	if err := f.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return nil
		}
		if op == "case budget" {
			return fmt.Errorf("%w. %s", err, budgetReadOnly)
		}
		return err
	}
	if needsID && cmd.id == "" && f.NArg() == 1 {
		cmd.id = f.Arg(0)
	} else if f.NArg() != 0 {
		return errors.New("unexpected arguments; use --help")
	}
	if *format != "compact" && *format != "json" {
		return errors.New("--format must be compact or json")
	}
	seen := map[string]bool{}
	f.Visit(func(opt *flag.Flag) { seen[opt.Name] = true })
	for _, name := range cmd.required {
		if !seen[name] {
			return fmt.Errorf("--%s is required", name)
		}
	}
	if needsID && !safeID.MatchString(cmd.id) {
		return fmt.Errorf("a valid %s ID is required", domain)
	}
	if domain == "case" {
		cmd.caseID = cmd.id
	} else if !safeID.MatchString(cmd.caseID) {
		return errors.New("provide a valid --case or AIB_CASE_ID")
	}
	if (cmd.project != "" || seen["project"] || op == "case list" || op == "case budget") && !safeID.MatchString(cmd.project) {
		return errors.New("provide a valid --project or AIB_PROJECT_ID")
	}
	if seen["expected-version"] && cmd.version < 1 {
		return errors.New("--expected-version must be positive")
	}
	if seen["idempotency-key"] && (!submissionKey.MatchString(cmd.idempotencyKey) || !seen["expected-version"]) {
		return errors.New("provide --idempotency-key UUID with --expected-version N and reuse both for identical retries")
	}
	if err := cmd.prepare(domain, op, seen, in); err != nil {
		return err
	}
	return cmd.execute(ctx, domain, *format, out)
}

func (cmd *caseCommand) registerFlags(f *flag.FlagSet, domain, action string, needsID bool) error {
	op := domain + " " + action
	field := func(name, key, usage string, id, requiredField bool) {
		if requiredField {
			cmd.required = append(cmd.required, name)
		}
		f.Func(name, usage, func(value string) error {
			if strings.TrimSpace(value) == "" || !utf8.ValidString(value) || id && !safeID.MatchString(value) {
				return fmt.Errorf("invalid %s", name)
			}
			if _, ok := cmd.body[key]; ok {
				return fmt.Errorf("duplicate --%s", name)
			}
			cmd.body[key] = value
			return nil
		})
	}
	session := func() { field("session", "sessionId", "target session ID", true, true) }
	if domain != "case" {
		f.StringVar(&cmd.caseID, "case", os.Getenv("AIB_CASE_ID"), "case ID from the work notice (or explicit AIB_CASE_ID)")
	} else if !needsID {
		f.StringVar(&cmd.project, "project", os.Getenv("AIB_PROJECT_ID"), "project ID (defaults to AIB_PROJECT_ID)")
	}
	if op == "case create" || op == "case configure" {
		field("priority", "priority", "P0, P1, P2 or P3", false, false)
		f.IntVar(&cmd.maxSessions, "max-sessions", 0, "case session cap (0..128, 0 for unlimited, new cases default to 5)")
	}
	if domain == "review" {
		f.Int64Var(&cmd.assignmentRev, "assignment-rev", 0, "required review assignment revision")
	}
	switch op {
	case "case list":
		f.StringVar(&cmd.after, "after", "", "case ID from next")
		f.IntVar(&cmd.limit, "limit", 25, "request a page of 1..100 cases")
		f.StringVar(&cmd.status, "status", "", "open, active, paused, succeeded or canceled")
		f.StringVar(&cmd.query, "query", "", "search case ID, title or objective")
	case "case budget":
		f.Usage = func() {
			fmt.Fprintln(f.Output(), "Usage: forkself case budget [--project ID] [--format compact|json]")
			fmt.Fprintln(f.Output(), budgetReadOnly)
		}
	case "case create":
		field("title", "title", "required case title", false, true)
		field("objective", "objective", "objective text", false, false)
		f.StringVar(&cmd.objectiveFile, "objective-file", "", "objective text file or -")
		field("workspace", "workspaceId", "workspace ID", true, false)
		field("owner-session", "ownerSessionId", "owner session ID", true, false)
		field("owner-resident", "ownerResidentId", "follow a project resident across handovers", true, false)
		field("parent-case", "parentCaseId", "parent case ID", true, false)
	case "case ask":
		field("text", "summary", "business question for the current Case owner", false, true)
	case "case answer":
		field("text", "answerText", "answer a delegated business question", false, true)
	case "case escalate":
		field("text", "reason", "reason the next decision maker must handle this business question", false, true)
	case "case show", "case work", "case summary":
	case "case focus", "task show":
		if domain == "case" {
			f.StringVar(&cmd.view, "view", "mine", "mine, ready or tasks")
		}
		f.StringVar(&cmd.after, "after", "", "task ID from next")
		f.IntVar(&cmd.limit, "limit", 25, "page size (1..100)")
	case "case join", "case configure", "case pause", "case resume", "case cancel", "case finalize", "case add-session", "case assign-owner", "task claim", "task assign", "task cancel":
		cmd.versioned = true
		cmd.body["action"] = strings.ReplaceAll(action, "-", "_")
		field("reason", "reason", "reason for the action", false, false)
		if action == "assign-owner" {
			field("session", "sessionId", "pin owner session ID", true, false)
			field("owner-resident", "ownerResidentId", "follow a project resident across handovers", true, false)
		} else if action == "add-session" || action == "assign" {
			session()
		}
	case "task create":
		field("title", "title", "required task title", false, true)
		field("acceptance", "acceptance", "acceptance criteria", false, false)
		field("assign", "assigneeSessionId", "assignee session ID", true, false)
		f.StringVar(&cmd.review, "review", "", "code_review session ID")
		f.StringVar(&cmd.test, "test", "", "functional_test session ID")
		f.Var(&cmd.reviewers, "reviewer", "review key=session ID (repeatable)")
		field("depends-on", "dependsOn", "comma-separated task IDs", false, false)
	case "task submit":
		cmd.versioned = true
		field("artifact-ref", "artifactRef", "required immutable artifact reference (e.g. full commit SHA)", false, true)
		field("summary", "summary", "required submission summary", false, true)
		field("resolves", "resolves", "comma-separated resolved task IDs", false, false)
		f.StringVar(&cmd.idempotencyKey, "idempotency-key", "", "optional UUID override for exact replay with --expected-version (default: generated automatically)")
	case "review approve", "review request-changes":
		cmd.body["decision"] = "approve"
		field("submission", "submissionId", "required immutable submission ID", true, true)
		field("summary", "summary", "required review summary", false, true)
		if action == "request-changes" {
			cmd.body["decision"] = "changes_requested"
			f.StringVar(&cmd.findingsFile, "findings-file", "", "JSON array of {title, acceptance?, taskId?} or -")
		}
	case "review reassign":
		session()
		field("reason", "reason", "required reassignment reason", false, true)
	default:
		return fmt.Errorf("unknown %s subcommand; run forkself --help", domain)
	}
	if cmd.versioned {
		f.Int64Var(&cmd.version, "expected-version", 0, "expected "+domain+" version (default: read current version)")
	}
	return nil
}

func (cmd *caseCommand) prepare(domain, op string, seen map[string]bool, in io.Reader) error {
	if domain == "review" {
		if cmd.assignmentRev < 1 {
			return errors.New("provide a positive --assignment-rev")
		}
		cmd.body["assignmentRev"] = cmd.assignmentRev
	}
	if op == "case create" && seen["owner-session"] && seen["owner-resident"] {
		return errors.New("choose --owner-session or --owner-resident")
	}
	if op == "case assign-owner" && seen["owner-resident"] == seen["session"] {
		return errors.New("provide exactly one of --session or --owner-resident")
	}
	if seen["priority"] {
		switch cmd.body["priority"] {
		case "P0", "P1", "P2", "P3":
		default:
			return errors.New("--priority must be P0, P1, P2 or P3")
		}
	}
	if seen["max-sessions"] {
		if cmd.maxSessions < 0 || cmd.maxSessions > 128 {
			return errors.New("case --max-sessions must be 0..128, 0 for unlimited")
		}
		cmd.body["maxSessions"] = cmd.maxSessions
	}
	base := "/work-cases/" + cmd.caseID
	switch op {
	case "case list", "case budget":
		cmd.path = "/projects/" + cmd.project + "/case-board"
		if op == "case list" {
			switch cmd.status {
			case "", "open", "active", "paused", "succeeded", "canceled":
			default:
				return errors.New("invalid --status; use --help")
			}
			if seen["limit"] || seen["after"] {
				if cmd.limit < 1 || cmd.limit > 100 || cmd.after != "" && !safeID.MatchString(cmd.after) {
					return errors.New("use --limit 1..100 and a valid --after case ID")
				}
				q := url.Values{"view": {"list"}, "limit": {strconv.Itoa(cmd.limit)}}
				if cmd.after != "" {
					q.Set("after", cmd.after)
				}
				if cmd.query != "" {
					q.Set("query", cmd.query)
				}
				if cmd.status != "" {
					q.Set("status", cmd.status)
				}
				cmd.path += "?" + q.Encode()
				// The server searches the full objective before it shortens the page.
				cmd.status, cmd.query = "", ""
			}
		} else {
			cmd.budgetRead = true
			cmd.path += "?view=budget"
		}
	case "case create":
		cmd.path = "/work-cases"
		if cmd.project != "" {
			cmd.body["projectId"] = cmd.project
		}
		if seen["objective"] == seen["objective-file"] {
			return errors.New("provide exactly one of --objective or --objective-file")
		}
		if seen["objective-file"] {
			data, err := aibScriptFile(cmd.objectiveFile, in)
			if err != nil {
				return err
			}
			if !utf8.Valid(data) || len(bytes.TrimSpace(data)) == 0 {
				return errors.New("expected nonempty UTF-8 objective")
			}
			cmd.body["objective"] = string(data)
		}
	case "case ask", "case answer", "case escalate":
		session := os.Getenv("AIB_SESSION_ID")
		if !aibScriptID(session, "session_") {
			return errors.New("run this command inside a Case session")
		}
		cmd.path = "/sessions/" + session + "/messages/"
		if op == "case ask" {
			cmd.path += "emit"
			cmd.body["eventType"], cmd.body["title"] = "agent.question", "Case 业务决策"
			cmd.body["workCaseId"], cmd.body["caseOwnerReply"] = cmd.id, true
		} else {
			if !aibScriptID(cmd.id, "intr_") {
				return errors.New("provide a valid interaction ID")
			}
			cmd.path += strings.TrimPrefix(op, "case ")
			cmd.body["interactionId"] = cmd.id
		}
	case "case summary":
		cmd.path = base + "/focus?view=summary"
	case "case focus":
		if (cmd.view != "mine" && cmd.view != "ready" && cmd.view != "tasks") || cmd.limit < 1 || cmd.limit > 100 || (cmd.after != "" && !safeID.MatchString(cmd.after)) {
			return errors.New("use --view mine|ready|tasks, --limit 1..100 and a valid --after cursor")
		}
		query := url.Values{"view": {cmd.view}, "limit": {strconv.Itoa(cmd.limit)}}
		if cmd.after != "" {
			query.Set("after", cmd.after)
		}
		cmd.path = base + "/focus?" + query.Encode()
	case "task show":
		if cmd.limit < 1 || cmd.limit > 100 || (cmd.after != "" && !safeID.MatchString(cmd.after)) {
			return errors.New("use --limit 1..100 and a valid --after cursor for findings")
		}
		cmd.path = base + "/focus?view=task&task=" + url.QueryEscape(cmd.id)
		if cmd.limit != 25 {
			cmd.path += "&limit=" + strconv.Itoa(cmd.limit)
		}
		if cmd.after != "" {
			cmd.path += "&after=" + url.QueryEscape(cmd.after)
		}
	case "case show":
		cmd.path = base
	case "case work":
		cmd.path = base + "/work"
	case "task create":
		cmd.path = base + "/tasks"
		if seen["review"] {
			cmd.reviewers = append(cmd.reviewers, "code_review="+cmd.review)
		}
		if seen["test"] {
			cmd.reviewers = append(cmd.reviewers, "functional_test="+cmd.test)
		}
		if err := cmd.setReviewers(cmd.reviewers); err != nil {
			return err
		}
	case "task submit":
		cmd.path = base + "/tasks/" + cmd.id + "/submissions"
		if strings.EqualFold(strings.TrimSpace(cmd.body["artifactRef"].(string)), "HEAD") {
			return errors.New("--artifact-ref must identify an immutable artifact, not HEAD")
		}
		if cmd.idempotencyKey == "" {
			cmd.idempotencyKey = randomID()
		}
	case "review approve", "review request-changes":
		cmd.path = base + "/reviews/" + cmd.id + "/decisions"
		if seen["findings-file"] {
			findings, err := readCaseFindings(cmd.findingsFile, in)
			if err != nil {
				return err
			}
			cmd.body["findings"] = findings
		}
	case "review reassign":
		cmd.path = base + "/reviews/" + cmd.id + "/reassign"
	default:
		if op == "case configure" && !seen["priority"] && !seen["max-sessions"] {
			return errors.New("configure requires --priority or --max-sessions")
		}
		if domain == "task" {
			base += "/tasks/" + cmd.id
		}
		cmd.path = base + "/manage"
	}
	for _, key := range []string{"resolves", "dependsOn"} {
		if value, ok := cmd.body[key].(string); ok {
			ids := strings.Split(value, ",")
			used := map[string]bool{}
			for i, id := range ids {
				id = strings.TrimSpace(id)
				if !safeID.MatchString(id) || used[id] {
					return fmt.Errorf("invalid or duplicate task ID in %s", key)
				}
				used[id] = true
				ids[i] = id
			}
			cmd.body[key] = ids
		}
	}
	return nil
}

func (cmd *caseCommand) setReviewers(specs []string) error {
	if len(specs) == 0 {
		return nil
	}
	keys := map[string]bool{}
	reviewers := make([]map[string]string, 0, len(specs))
	for _, spec := range specs {
		key, id, ok := strings.Cut(spec, "=")
		if !ok || !safeID.MatchString(key) || !safeID.MatchString(id) || keys[key] {
			return errors.New("expected unique reviewer key=session ID")
		}
		keys[key] = true
		reviewers = append(reviewers, map[string]string{"key": key, "sessionId": id})
	}
	cmd.body["reviewers"] = reviewers
	return nil
}

type reviewFinding struct {
	Title      string `json:"title"`
	Acceptance string `json:"acceptance,omitempty"`
	TaskID     string `json:"taskId,omitempty"`
}

func readCaseFindings(file string, in io.Reader) ([]reviewFinding, error) {
	data, err := aibScriptFile(file, in)
	if err != nil {
		return nil, err
	}
	var items []reviewFinding
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.DisallowUnknownFields()
	if !utf8.Valid(data) || !json.Valid(data) || dec.Decode(&items) != nil || len(items) == 0 {
		return nil, errors.New("expected nonempty JSON findings array of {title, acceptance?, taskId?}")
	}
	for i, v := range items {
		if strings.TrimSpace(v.Title) == "" || v.TaskID != "" && !safeID.MatchString(v.TaskID) {
			return nil, fmt.Errorf("invalid finding %d: check title and taskId", i+1)
		}
	}
	return items, nil
}

const caseResponseLimit = 8 << 20

func submissionResponseLost(err error) bool {
	var networkError net.Error
	return errors.Is(err, errAIBTransport) || errors.Is(err, io.ErrUnexpectedEOF) || errors.As(err, &networkError)
}

func (cmd *caseCommand) execute(ctx context.Context, domain, format string, out io.Writer) error {
	cred, err := loadAIBCredentials()
	if err != nil {
		return err
	}
	client, err := newAIBClient(cred)
	if err != nil {
		return err
	}
	prefix := ""
	if strings.HasPrefix(cmd.path, "/sessions/") {
		if !strings.HasPrefix(cred.Token, "asess_") {
			return errors.New("a session runtime credential is required")
		}
	} else if strings.HasPrefix(cred.Token, "asess_") {
		prefix = "/runtime"
	}
	client.idempotencyKey = cmd.idempotencyKey
	if cmd.versioned {
		if cmd.version == 0 {
			path := prefix + "/work-cases/" + cmd.caseID + "/focus?view=summary"
			if domain == "task" {
				path = prefix + "/work-cases/" + cmd.caseID + "/focus?view=task&task=" + url.QueryEscape(cmd.id)
			}
			raw, _, err := client.requestWithLimit(ctx, "GET", path, nil, caseResponseLimit)
			if err != nil {
				return err
			}
			cmd.version, err = cmd.currentVersion(domain, raw)
			if err != nil {
				return err
			}
		}
		cmd.body["expectedVersion"] = cmd.version
	}
	method := "GET"
	var body any
	if len(cmd.body) > 0 {
		method, body = "POST", cmd.body
		if strings.HasPrefix(cmd.path, "/work-cases") {
			cmd.path += "?result=compact"
		}
	}
	raw, _, err := client.requestWithLimit(ctx, method, prefix+cmd.path, body, caseResponseLimit)
	if cmd.idempotencyKey != "" && submissionResponseLost(err) && ctx.Err() == nil {
		// The first submit may already have committed. Replay the exact request
		// without re-reading the task or superseding a newer review.
		raw, _, err = client.requestWithLimit(ctx, method, prefix+cmd.path, body, caseResponseLimit)
		if submissionResponseLost(err) {
			return fmt.Errorf("submission outcome unknown; check forkself task show %s --case %s before resubmitting: %w", cmd.id, cmd.caseID, err)
		}
	}
	if err != nil {
		if method == "GET" && strings.Contains(err.Error(), "API response exceeds") {
			if strings.HasSuffix(cmd.path, "/case-board") {
				return fmt.Errorf("%w. Use forkself case list --limit 25 and follow next with --after", err)
			}
			if cmd.caseID != "" {
				return fmt.Errorf("%w. Use forkself case summary %s or forkself case focus %s --view tasks", err, cmd.caseID, cmd.caseID)
			}
		}
		return err
	}
	if cmd.budgetRead || cmd.status != "" || cmd.query != "" {
		raw, err = cmd.selectBoard(raw)
		if err != nil {
			return err
		}
	}
	return printAIB(out, raw, format)
}

func (cmd *caseCommand) currentVersion(domain string, raw json.RawMessage) (int64, error) {
	type item struct {
		ID      string
		Version int64
	}
	var detail struct {
		Case  item
		Tasks []item
	}
	if err := json.Unmarshal(raw, &detail); err != nil {
		return 0, err
	}
	if detail.Case.ID != cmd.caseID {
		return 0, errors.New("unexpected case ID in board detail")
	}
	if domain == "case" && detail.Case.Version > 0 {
		return detail.Case.Version, nil
	}
	if domain == "task" {
		for _, task := range detail.Tasks {
			if task.ID == cmd.id && task.Version > 0 {
				return task.Version, nil
			}
		}
	}
	return 0, fmt.Errorf("missing %s %s or invalid version", domain, cmd.id)
}

func (cmd *caseCommand) selectBoard(raw json.RawMessage) (json.RawMessage, error) {
	var board map[string]json.RawMessage
	if err := json.Unmarshal(raw, &board); err != nil {
		return nil, err
	}
	if cmd.budgetRead {
		budget := board["budget"]
		if len(budget) == 0 || budget[0] != '{' {
			return nil, errors.New("missing project board budget")
		}
		return budget, nil
	}
	var cases []json.RawMessage
	if err := json.Unmarshal(board["cases"], &cases); err != nil {
		return nil, fmt.Errorf("invalid board cases: %w", err)
	}
	matches := make([]json.RawMessage, 0, len(cases))
	query := strings.ToLower(strings.TrimSpace(cmd.query))
	for _, entry := range cases {
		var c struct{ ID, Title, Objective, Status string }
		if err := json.Unmarshal(entry, &c); err != nil {
			return nil, err
		}
		if cmd.status != "" && c.Status != cmd.status {
			continue
		}
		if query == "" || strings.Contains(strings.ToLower(c.ID+" "+c.Title+" "+c.Objective), query) {
			matches = append(matches, entry)
		}
	}
	filtered, err := json.Marshal(matches)
	if err != nil {
		return nil, err
	}
	board["cases"] = filtered
	return json.Marshal(board)
}
