package platform

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net/http"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/google/uuid"
)

type sessionQuestion struct {
	Question string   `json:"question"`
	Options  []string `json:"options"`
	Multiple bool     `json:"is_multi_select,omitempty"`
}

type sessionQuestionRequest struct {
	Questions []sessionQuestion `json:"questions"`
}

// A struct decode alone accepts case-insensitive keys and treats null as false.
// Reject both so a malformed file cannot silently change the selection mode.
func parseAskFile(raw []byte) ([]sessionQuestion, error) {
	if !utf8.Valid(raw) || syncUniqueJSON(raw) != nil {
		return nil, errors.New("--file requires a single UTF-8 JSON object with unique fields")
	}
	var fields map[string][]map[string]json.RawMessage
	if json.Unmarshal(raw, &fields) != nil || len(fields) != 1 || fields["questions"] == nil {
		return nil, errors.New("--file requires a JSON object containing only a questions array")
	}
	questions := make([]sessionQuestion, len(fields["questions"]))
	for i, item := range fields["questions"] {
		q := &questions[i]
		for name, value := range item {
			var target any
			switch name {
			case "question":
				target = &q.Question
			case "options":
				target = &q.Options
			case "is_multi_select":
				target = &q.Multiple
			default:
				return nil, fmt.Errorf("question %d has unknown field %q", i+1, name)
			}
			if string(value) == "null" || json.Unmarshal(value, target) != nil {
				return nil, fmt.Errorf("question %d has invalid field %q", i+1, name)
			}
		}
	}
	return questions, nil
}

// Keep the same UTF-8 byte budget for native requests and CLI question cards.
func validateSessionQuestions(questions []sessionQuestion) error {
	if len(questions) < 1 || len(questions) > 16 {
		return errors.New("provide 1 to 16 questions")
	}
	remaining := 6500
	validate := func(value string) error {
		if !utf8.ValidString(value) || strings.TrimSpace(value) == "" || strings.ContainsFunc(value, unicode.IsControl) {
			return errors.New("provide nonempty UTF-8 text without control characters")
		}
		if len(value) > 4096 {
			return errors.New("text exceeds 4096 bytes")
		}
		remaining -= len(value)
		if remaining < 0 {
			return errors.New("questions and options together exceed 6500 bytes")
		}
		return nil
	}
	for i, q := range questions {
		if err := validate(q.Question); err != nil {
			return fmt.Errorf("question %d: %w", i+1, err)
		}
		if q.Options == nil || len(q.Options) > 32 {
			return fmt.Errorf("question %d needs an options array with 0 to 32 entries", i+1)
		}
		seen := make(map[string]bool, len(q.Options))
		for j, option := range q.Options {
			if err := validate(option); err != nil {
				return fmt.Errorf("question %d option %d: %w", i+1, j+1, err)
			}
			key := strings.TrimSpace(option)
			if seen[key] {
				return fmt.Errorf("question %d option %d is a duplicate", i+1, j+1)
			}
			seen[key] = true
		}
	}
	return nil
}

func runAIBAsk(ctx context.Context, args []string, in io.Reader, out io.Writer) error {
	f := flag.NewFlagSet("forkself ask", flag.ContinueOnError)
	f.SetOutput(out)
	var mode, value string
	source := func(name, help string) {
		f.Func(name, help, func(input string) error {
			if mode != "" || input == "" {
				return errors.New("provide exactly one --text QUESTION or --file PATH")
			}
			mode, value = name, input
			return nil
		})
	}
	source("text", "single question")
	source("file", "JSON question set, or - for stdin")
	options := aibStringList{}
	f.Var(&options, "option", "selectable label (repeat up to 32 times, omit for free text)")
	multiple := f.Bool("multiple", false, "allow multiple selections")
	format := f.String("format", "compact", "compact or json output")
	f.Usage = func() {
		fmt.Fprintln(out, "forkself ask --text QUESTION [--option LABEL]... [--multiple]")
		fmt.Fprintln(out, "forkself ask --file PATH|-")
		fmt.Fprintln(out, "Provide 1 to 16 questions and up to 32 unique options each. Limit each field to 4096 UTF-8 bytes and all text to 6500 bytes.")
		fmt.Fprintln(out, `{"questions":[{"question":"Which targets?","options":["Desktop","Mobile"],"is_multi_select":true},{"question":"Any constraints?","options":[]}]}`)
		fmt.Fprintln(out, "Use the injected Session credential. No Case is required. An answer cannot grant permission.")
		fmt.Fprintln(out, "Once queued, end this turn and wait for the reply. Do not poll or repeat the question.")
		f.PrintDefaults()
	}
	if err := f.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return nil
		}
		return err
	}
	if f.NArg() != 0 || (*format != "compact" && *format != "json") {
		return errors.New("unexpected arguments or output format. Run forkself ask --help")
	}
	credentials, ok := injectedAIBCredentials()
	session := runtimeEnvValue("SESSION_ID")
	if !ok || !credentials.isSession() || !aibScriptID(session, "session_") {
		return errors.New("ask requires an injected Session credential and session ID")
	}
	client, err := newAIBClient(credentials)
	if err != nil {
		return err
	}

	var body sessionQuestionRequest
	switch mode {
	case "file":
		if len(options) > 0 || *multiple {
			return errors.New("use --file alone or --text with optional --option and --multiple")
		}
		if value == "-" && in == nil {
			return errors.New("provide JSON on stdin")
		}
		raw, err := aibScriptFile(value, in)
		if err != nil {
			return err
		}
		body.Questions, err = parseAskFile(raw)
		if err != nil {
			return err
		}
	case "text":
		body.Questions = []sessionQuestion{{Question: value, Options: options, Multiple: *multiple}}
	default:
		return errors.New("provide --text QUESTION or --file PATH")
	}
	if err := validateSessionQuestions(body.Questions); err != nil {
		return err
	}

	path := "/sessions/" + session + "/messages/ask"
	client.idempotencyKey = uuid.NewString()
	raw, response, err := client.request(ctx, http.MethodPost, path, body)
	if aibResponseLost(err) && ctx.Err() == nil {
		// The first request may have committed before the connection closed.
		raw, response, err = client.request(ctx, http.MethodPost, path, body)
	}
	if err != nil {
		var failure *aibHTTPError
		if response != nil || aibResponseLost(err) || errors.As(err, &failure) && failure.status >= 500 {
			return fmt.Errorf("question outcome unknown. Check the session before asking again (%w)", err)
		}
		return err
	}
	var receipt struct {
		RequestID string `json:"requestId"`
		Queued    bool   `json:"queued"`
	}
	if json.Unmarshal(raw, &receipt) != nil || !receipt.Queued || !aibScriptID(receipt.RequestID, "ask_") {
		return errors.New("invalid ask receipt. Check the session before asking again")
	}
	return printAIB(out, raw, *format)
}
