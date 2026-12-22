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
	"time"
)

func runAIBUsage(ctx context.Context, view string, args []string, out io.Writer) error {
	defaultSort := "tokens"
	switch view {
	case "summary", "sessions", "cases", "models", "days", "residents":
	case "tasks":
		defaultSort = "duration"
	default:
		return errors.New("unknown usage view. Run forkself usage --help")
	}
	f := flag.NewFlagSet("forkself usage "+view, flag.ContinueOnError)
	f.SetOutput(out)
	project := f.String("project", "current", "project ID or current for FORKSELF_PROJECT_ID")
	f.String("case", "", "restrict to one Case ID")
	f.String("since", "", "inclusive RFC3339 timestamp or days before --until, e.g. 7d (default 7d, maximum 93d)")
	f.String("until", "", "exclusive RFC3339 timestamp (defaults to now)")
	sort := f.String("sort", defaultSort, "tokens or duration (tasks support duration only)")
	limit := f.Int("limit", 50, "page size (1..100)")
	offset := f.Int("offset", 0, "rows to skip (0..1000000)")
	format := f.String("format", "compact", "compact or json")
	if err := f.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return nil
		}
		return err
	}
	if f.NArg() != 0 || *format != "compact" && *format != "json" {
		return errors.New("unexpected arguments or format. Use --help")
	}
	if *project == "current" {
		*project = runtimeEnvValue("PROJECT_ID")
	}
	if !safeID.MatchString(*project) {
		return errors.New("provide a valid --project or FORKSELF_PROJECT_ID")
	}
	if *sort != "tokens" && *sort != "duration" || view == "tasks" && *sort != "duration" {
		return errors.New("--sort must be tokens or duration (tasks support duration only)")
	}
	if *limit < 1 || *limit > 100 || *offset < 0 || *offset > 1000000 {
		return errors.New("use --limit 1..100 and --offset 0..1000000")
	}
	q := url.Values{"projectId": {*project}, "view": {view}}
	f.Visit(func(opt *flag.Flag) {
		switch opt.Name {
		case "case":
			q.Set("caseId", opt.Value.String())
		case "sort":
			// The HTTP credential guard rejects "token" anywhere in a query.
			if *sort != "tokens" {
				q.Set("sort", *sort)
			}
		case "since", "until", "limit", "offset":
			q.Set(opt.Name, opt.Value.String())
		}
	})
	if q.Has("caseId") && !safeID.MatchString(q.Get("caseId")) {
		return errors.New("provide a valid --case ID")
	}
	if err := usageTimeRange(q, time.Now().UTC()); err != nil {
		return err
	}
	cred, err := loadAIBCredentials()
	if err != nil {
		return err
	}
	client, err := newAIBClient(cred)
	if err != nil {
		return err
	}
	path := "/usage?" + q.Encode()
	if strings.HasPrefix(cred.Token, "asess_") {
		path = "/runtime" + path
	}
	raw, _, err := client.request(ctx, "GET", path, nil)
	if err != nil {
		return err
	}
	// Preserve integer totals even when the sum exceeds float64 precision.
	enc := json.NewEncoder(out)
	enc.SetEscapeHTML(false)
	if *format == "json" {
		enc.SetIndent("", "  ")
	}
	return enc.Encode(raw)
}

func usageTimeRange(q url.Values, now time.Time) error {
	until := now
	if q.Has("until") {
		at, err := time.Parse(time.RFC3339, q.Get("until"))
		if err != nil || at.After(now.Add(5*time.Minute)) {
			return errors.New("--until must be an RFC3339 timestamp no later than now")
		}
		until = at.UTC()
	}
	since := until.Add(-7 * 24 * time.Hour)
	if q.Has("since") {
		value := q.Get("since")
		if days, ok := strings.CutSuffix(value, "d"); ok {
			n, err := strconv.ParseUint(days, 10, 8)
			if err != nil || n < 1 || n > 93 {
				return errors.New("--since must be 1d..93d or an RFC3339 timestamp")
			}
			since = until.Add(-time.Duration(n) * 24 * time.Hour)
			// Pin both ends so request latency cannot push 93d over the limit.
			q.Set("since", since.Format(time.RFC3339Nano))
			q.Set("until", until.Format(time.RFC3339Nano))
		} else {
			at, err := time.Parse(time.RFC3339, value)
			if err != nil {
				return errors.New("--since must be 1d..93d or an RFC3339 timestamp")
			}
			since = at.UTC()
		}
	}
	if since.Year() < 1 || !since.Before(until) || until.Sub(since) > 93*24*time.Hour {
		return errors.New("choose an increasing usage time range of up to 93 days")
	}
	return nil
}
