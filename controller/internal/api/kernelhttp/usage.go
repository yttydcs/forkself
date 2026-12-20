package kernelhttp

import (
	"context"
	"net/http"
	"net/url"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/contract"
	"github.com/yttydcs/forkself/controller/internal/control/sessions"
	"github.com/yttydcs/forkself/controller/internal/kernel"
)

type usagePage struct {
	sessions.UsageQuery
	sessions.UsageStats
	kernel.TaskUsagePage
}

func usageQuery(raw string, now time.Time) (sessions.UsageQuery, error) {
	q := sessions.UsageQuery{Until: now.UTC(), Limit: 50, View: "summary", Sort: "tokens"}
	values, err := url.ParseQuery(raw)
	if err != nil {
		return q, invalid("Invalid usage query string.")
	}
	for k, v := range values {
		if len(v) != 1 || v[0] == "" {
			return q, invalid("Each usage parameter requires one non-empty value.")
		}
		s := v[0]
		switch k {
		case "projectId":
			q.ProjectID = s
		case "caseId":
			q.CaseID = s
		case "since":
			q.Since, err = time.Parse(time.RFC3339, s)
		case "until":
			q.Until, err = time.Parse(time.RFC3339, s)
		case "limit":
			q.Limit, err = strconv.Atoi(s)
		case "offset":
			q.Offset, err = strconv.Atoi(s)
		case "view":
			q.View = s
		case "sort":
			q.Sort = s
		default:
			return q, invalid("Unknown usage parameter.")
		}
		if err != nil {
			return q, invalid("Use RFC3339 times and numeric pagination.")
		}
	}
	if !contract.EntityID(q.ProjectID).Valid() || q.CaseID != "" && !contract.EntityID(q.CaseID).Valid() {
		return q, invalid("Supply a valid projectId and optional caseId.")
	}
	switch q.View {
	case "summary", "sessions", "cases", "models", "residents", "days", "tasks":
	default:
		return q, invalid("Unknown usage view.")
	}
	if q.View == "tasks" && !values.Has("sort") {
		q.Sort = "duration"
	}
	if q.Sort != "tokens" && q.Sort != "duration" || q.View == "tasks" && q.Sort != "duration" {
		return q, invalid("Sort by tokens or duration. Tasks support duration only.")
	}
	if !values.Has("since") {
		q.Since = q.Until.Add(-7 * 24 * time.Hour)
	}
	q.Since, q.Until = q.Since.UTC(), q.Until.UTC()
	if q.Since.Year() < 1 || q.Until.After(now.Add(5*time.Minute)) || !q.Since.Before(q.Until) || q.Until.Sub(q.Since) > 93*24*time.Hour {
		return q, invalid("Select an increasing time range of up to 93 days ending no later than now.")
	}
	if q.Limit < 1 || q.Limit > 100 || q.Offset < 0 || q.Offset > 1000000 {
		return q, invalid("Usage limit must be 1..100 and offset 0..1000000.")
	}
	return q, nil
}

func (h WorkHandler) readUsage(r *http.Request, a kernel.Actor) (int, any, error) {
	now := h.Now()
	q, err := usageQuery(r.URL.RawQuery, now)
	if err != nil {
		return 0, nil, err
	}
	result := usagePage{UsageQuery: q}
	ctx := r.Context()
	err = pgx.BeginTxFunc(ctx, h.Mutation.Pool, pgx.TxOptions{IsoLevel: pgx.RepeatableRead}, func(tx pgx.Tx) error {
		if _, err := h.Reauthorize(ctx, tx, r, a, q.ProjectID, false); err != nil {
			return err
		}
		return result.fill(ctx, tx, a.UserID, now)
	})
	if err != nil {
		return 0, nil, err
	}
	return http.StatusOK, result, nil
}

func (p *usagePage) fill(ctx context.Context, tx pgx.Tx, user string, now time.Time) error {
	if p.CaseID != "" {
		var ok bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM aib_work_cases WHERE project_id=$1 AND id=$2)`, p.ProjectID, p.CaseID).Scan(&ok); err != nil {
			return err
		}
		if !ok {
			return contract.NewProblem(404, "NOT_FOUND", "Case not found in this project.")
		}
	}
	n := 0
	if p.View == "tasks" {
		n = p.Limit
	}
	tasks, err := kernel.ReadTaskUsage(ctx, tx, p.ProjectID, p.CaseID, p.Since, p.Until, n, p.Offset)
	if err != nil {
		return err
	}
	p.TaskUsagePage = tasks
	if p.Tasks == nil {
		p.Tasks = []kernel.TaskUsageRow{}
	}
	completed := map[string]int{}
	if p.View == "cases" || p.View == "days" {
		completed, err = kernel.ReadCompletionCounts(ctx, tx, p.ProjectID, p.CaseID, p.Since, p.Until, p.View)
		if err != nil {
			return err
		}
	}
	p.UsageStats, err = sessions.ReadUsage(ctx, tx, p.UsageQuery, user, now, completed)
	if p.View == "tasks" {
		p.Total = p.TaskCount
	}
	return err
}
