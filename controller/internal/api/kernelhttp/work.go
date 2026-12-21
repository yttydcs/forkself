package kernelhttp

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/api"
	"github.com/yttydcs/forkself/controller/internal/contract"
	"github.com/yttydcs/forkself/controller/internal/control/sessions"
	k "github.com/yttydcs/forkself/controller/internal/kernel"
	"github.com/yttydcs/forkself/controller/internal/pgutil"
)

type WorkHandler struct {
	Collaboration *k.Collaboration
	Sessions      *sessions.Repository
	Mutation      api.Mutation
	Authorize     Authorize
	Overview      func(context.Context, string, time.Time, time.Time) (json.RawMessage, error)
	Reauthorize   func(context.Context, pgx.Tx, *http.Request, k.Actor, string, bool) (bool, error)
	Publish       func(contract.CommittedChanges)
	Now           func() time.Time
}

type limitChange struct {
	Scope             string `json:"scope"`
	Reset             bool   `json:"reset,omitempty"`
	MaxSessions       *int   `json:"maxSessions,omitempty"`
	ForegroundReserve int    `json:"foregroundReserve,omitempty"`
	MaxPerAccount     int    `json:"maxPerAccount,omitempty"`
}

type boardResponse struct {
	Partial bool                  `json:"partial,omitempty"`
	Next    string                `json:"next,omitempty"`
	Cases   []k.BoardCase         `json:"cases"`
	Recent  []k.BoardActivity     `json:"recent,omitzero"`
	Budget  sessions.BudgetStatus `json:"budget"`
}

func RegisterWork(r api.Registrar, h WorkHandler) {
	for pattern, op := range map[string]string{
		"GET /work-overview":                                 "overview",
		"GET /usage":                                         "usage",
		"GET /projects/{projectId}/case-board":               "board",
		"POST /projects/{projectId}/session-budget":          "budget",
		"POST /work-cases":                                   "create",
		"GET /work-cases/{id}":                               "detail",
		"GET /work-cases/{id}/focus":                         "focus",
		"GET /work-cases/{id}/work":                          "detail",
		"POST /work-cases/{id}/manage":                       "manage",
		"POST /work-cases/{id}/tasks":                        "task",
		"POST /work-cases/{id}/tasks/{taskId}/manage":        "task-manage",
		"POST /work-cases/{id}/tasks/{taskId}/submissions":   "submit",
		"POST /work-cases/{id}/reviews/{reviewId}/decisions": "decide",
		"POST /work-cases/{id}/reviews/{reviewId}/reassign":  "reassign",
	} {
		method, path, _ := strings.Cut(pattern, " ")
		policy := api.BodyPolicy{}
		if method == "POST" {
			policy = api.AutomationJSON
		}
		handle := func(w http.ResponseWriter, r *http.Request, b []byte) {
			status, out, err := h.dispatchWork(r, op, b)
			if err != nil {
				var problem *contract.Problem
				if !errors.As(err, &problem) {
					err = contract.NewProblem(503, "WORK_STORE_UNAVAILABLE", "Could not load or save the project work.")
				}
				api.WriteError(w, err)
				return
			}
			api.WriteJSON(w, status, out)
		}
		r.Handle(method+" /api/v1"+path, policy, handle)
		if op != "overview" {
			r.Handle(method+" /api/v1/runtime"+path, policy, handle)
		}
	}
}

func (h WorkHandler) usage(ctx context.Context, project string, cases []k.BoardCase) error {
	if len(cases) == 0 {
		return nil
	}
	var filter string
	if len(cases) == 1 {
		filter = cases[0].ID
	}
	stats, err := h.Sessions.CaseStatsFor(ctx, project, filter)
	if err != nil {
		return err
	}
	for i := range cases {
		u := stats[cases[i].ID]
		cases[i].Running = u.Running
		cases[i].Queued = u.Queued
		cases[i].QueueReason = u.QueueReason
	}
	return nil
}

func (h WorkHandler) dispatchWork(r *http.Request, op string, b []byte) (int, any, error) {
	a, err := h.Authorize(r)
	if err != nil {
		return 0, nil, err
	}
	if a.Runtime != RuntimeRoute(r.Pattern) || a.Execution != nil || a.Runtime && (a.Scope.Scope != "project" || op == "budget") {
		return 0, nil, denied()
	}
	ctx := r.Context()
	if op == "usage" {
		return h.readUsage(r, a)
	}
	if op == "overview" {
		if a.Runtime || a.SessionID != "" || a.UserID == "" || a.Via != "web" {
			return 0, nil, denied()
		}
		q, err := url.ParseQuery(r.URL.RawQuery)
		if err != nil || len(q) != 1 || len(q["since"]) != 1 {
			return 0, nil, invalid("Provide a single RFC3339 since timestamp.")
		}
		now := h.Now()
		since, err := time.Parse(time.RFC3339, q.Get("since"))
		if err != nil || since.Before(now.Add(-26*time.Hour)) || since.After(now.Add(5*time.Minute)) {
			return 0, nil, invalid("Use an RFC3339 day start within the last 26 hours.")
		}
		result, err := h.Overview(ctx, a.UserID, since, now)
		return http.StatusOK, result, err
	}
	project, id := r.PathValue("projectId"), r.PathValue("id")
	work := *h.Collaboration
	if r.Method == http.MethodPost {
		switch r.URL.Query().Get("result") {
		case "compact":
			work.Compact = true
		case "":
		default:
			return 0, nil, invalid("Unknown result format")
		}
	}
	if r.Method == http.MethodGet {
		var out any
		err = pgutil.WithTransaction(ctx, h.Mutation.Pool, func(ctx context.Context, tx pgx.Tx) error {
			if op == "board" {
				var cases []k.BoardCase
				var recent []k.BoardActivity
				var next string
				var e error
				q := r.URL.Query()
				switch q.Get("view") {
				case "budget":
					_, e = work.Access.AuthorizeWorkTx(ctx, tx, a, project, false)
				case "list":
					limit, err := strconv.Atoi(q.Get("limit"))
					if err != nil {
						return invalid("Use a numeric limit from 1 to 100")
					}
					cases, next, e = work.BoardPageTx(ctx, tx, a, project, q.Get("after"), q.Get("status"), q.Get("query"), limit)
				case "":
					if q.Get("include") == "recent" {
						cases, recent, e = work.ProjectBoardTx(ctx, tx, a, project)
					} else {
						cases, e = work.BoardTx(ctx, tx, a, project)
					}
				default:
					return invalid("Use list or budget")
				}
				if e != nil {
					return e
				}
				if cases == nil {
					cases = []k.BoardCase{}
				}
				if e = h.usage(ctx, project, cases); e != nil {
					return e
				}
				budget, e := h.Sessions.Budget(ctx, a.UserID, project)
				out = boardResponse{Cases: cases, Recent: recent, Budget: budget, Partial: q.Get("view") != "", Next: next}
				return e
			}
			var d k.BoardDetail
			var e error
			if op == "focus" {
				query := r.URL.Query()
				q := k.FocusQuery{View: query.Get("view"), TaskID: query.Get("task"), After: query.Get("after"), Limit: 25}
				for key, values := range query {
					if len(values) != 1 || (key != "view" && key != "task" && key != "after" && key != "limit") {
						return invalid("Invalid focus query")
					}
				}
				if query.Has("limit") {
					q.Limit, e = strconv.Atoi(query.Get("limit"))
					if e != nil {
						return invalid("Use a numeric limit from 1 to 100")
					}
				}
				d, e = work.FocusTx(ctx, tx, a, id, q)
			} else {
				d, e = work.DetailTx(ctx, tx, a, id)
			}
			if e != nil {
				return e
			}
			e = h.detailUsage(ctx, &d)
			out = d
			return e
		})
		return 200, out, err
	}
	var input any
	switch op {
	case "budget":
		input = &limitChange{}
	case "create":
		input = &k.WorkCreate{}
	case "manage":
		input = &k.WorkManage{}
	case "task":
		input = &k.WorkTaskCreate{}
	case "task-manage":
		input = &k.WorkTaskManage{}
	case "submit":
		input = &k.WorkSubmit{}
	case "decide":
		input = &k.WorkDecide{}
	case "reassign":
		input = &k.WorkReassign{}
	default:
		return 0, nil, invalid("Unknown work action")
	}
	if err = k.Decode(b, input); err != nil {
		return 0, nil, err
	}
	if in, ok := input.(*k.WorkCreate); ok {
		if a.Runtime && in.ProjectID == "" {
			in.ProjectID = a.Scope.ID
		}
		project = in.ProjectID
	}
	auth := func(ctx context.Context, tx pgx.Tx) error {
		if id != "" {
			e := tx.QueryRow(ctx, "SELECT project_id FROM aib_work_cases WHERE id=$1", id).Scan(&project)
			if errors.Is(e, pgx.ErrNoRows) {
				return contract.NewProblem(404, "NOT_FOUND", "Case not found.")
			}
			if e != nil {
				return e
			}
		}
		ch, isBudget := input.(*limitChange)
		admin, e := h.Reauthorize(ctx, tx, r, a, project, !isBudget || ch.Scope != "user")
		if e != nil {
			return e
		}
		if isBudget {
			if ch.Reset && (ch.MaxSessions != nil || ch.MaxPerAccount != 0 || ch.ForegroundReserve != 0) {
				return invalid("Reset the budget without specifying limits.")
			}
			if !ch.Reset && ch.MaxSessions == nil {
				return invalid("Specify maxSessions explicitly. Use zero for unlimited.")
			}
			if ch.Scope != "user" && ch.Scope != "project" {
				return invalid("Budget scope must be user or project.")
			}
			if ch.Scope == "project" && !admin {
				return denied()
			}
		}
		return nil
	}
	res, err := h.Mutation.Execute(ctx, r, a.UserID+"|"+a.SessionID, b, h.Now(), auth, func(ctx context.Context) (int, any, error) {
		tx := pgutil.CurrentTransaction(ctx, h.Mutation.Pool)
		if tx == nil {
			return 0, nil, errors.New("work mutation requires the controller transaction")
		}
		var detail k.BoardDetail
		var e error
		status := http.StatusOK
		switch x := input.(type) {
		case *limitChange:
			scope := project
			if x.Scope == "user" {
				scope = ""
			}
			if x.Reset {
				e = h.Sessions.ResetBudgetTx(ctx, tx, a.UserID, scope)
			} else {
				e = h.Sessions.SetBudgetTx(ctx, tx, a.UserID, scope, sessions.Budget{MaxSessions: *x.MaxSessions, ForegroundReserve: x.ForegroundReserve, MaxPerAccount: x.MaxPerAccount})
			}
			if e != nil {
				return 0, nil, e
			}
			budget, e := h.Sessions.Budget(ctx, a.UserID, project)
			if e == nil {
				h.changed(ctx, "work_project", project)
			}
			return status, budget, e
		case *k.WorkCreate:
			detail, e = work.CreateTx(ctx, tx, a, *x)
			status = http.StatusCreated
		case *k.WorkManage:
			detail, e = work.ManageTx(ctx, tx, a, id, *x)
		case *k.WorkTaskCreate:
			detail, e = work.TaskTx(ctx, tx, a, id, *x)
		case *k.WorkTaskManage:
			detail, e = work.ManageTaskTx(ctx, tx, a, id, r.PathValue("taskId"), *x)
		case *k.WorkSubmit:
			detail, e = work.SubmitTx(ctx, tx, a, id, r.PathValue("taskId"), *x)
		case *k.WorkDecide:
			detail, e = work.DecideTx(ctx, tx, a, id, r.PathValue("reviewId"), *x)
		case *k.WorkReassign:
			detail, e = work.ReassignTx(ctx, tx, a, id, r.PathValue("reviewId"), *x)
		}
		if e != nil {
			return 0, nil, e
		}
		if detail.Case.Status == "succeeded" || detail.Case.Status == "canceled" {
			if e = h.Sessions.ClearWorkInboxTx(ctx, tx, detail.Case.ID); e != nil {
				return 0, nil, e
			}
		} else if op != "create" && op != "task" {
			if e = h.Sessions.PruneWorkInboxTx(ctx, tx, detail.Case.ID); e != nil {
				return 0, nil, e
			}
		}
		if a.Runtime && startsWorkTurn(input, a.SessionID, detail.Case.OwnerSessionID) {
			if e = h.Sessions.AttachWorkTurnTx(ctx, tx, a.SessionID, detail.Case.ID); e != nil {
				return 0, nil, e
			}
		}
		if e = h.detailUsage(ctx, &detail); e != nil {
			return 0, nil, e
		}
		h.changed(ctx, "work_case", detail.Case.ID)
		return status, detail, nil
	})
	return res.Status, res.Body, err
}

// A foreground conversation can begin work without first receiving a Case
// notification. Charge its turn before it can delegate to another session.
func startsWorkTurn(input any, session, ownerSession string) bool {
	switch x := input.(type) {
	case *k.WorkCreate:
		return true
	case *k.WorkManage:
		return x.Action == "join" || x.Action == "assign_owner" && ownerSession == session
	case *k.WorkTaskCreate:
		return x.AssigneeSessionID == session
	case *k.WorkTaskManage:
		return x.Action == "claim" || x.Action == "assign" && x.SessionID == session
	}
	return false
}

func (h WorkHandler) detailUsage(ctx context.Context, d *k.BoardDetail) error {
	cases := []k.BoardCase{d.Case}
	if err := h.usage(ctx, d.Case.ProjectID, cases); err != nil {
		return err
	}
	d.Case = cases[0]
	return nil
}

func (h WorkHandler) changed(ctx context.Context, kind, id string) {
	pgutil.AfterCommit(ctx, func() { h.Publish(contract.CommittedChanges{{Kind: kind, ID: contract.EntityID(id)}}) })
}
