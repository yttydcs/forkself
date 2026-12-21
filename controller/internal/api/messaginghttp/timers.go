package messaginghttp

import (
	"context"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/api"
	"github.com/yttydcs/forkself/controller/internal/capabilities/messaging"
	"github.com/yttydcs/forkself/controller/internal/contract"
	"github.com/yttydcs/forkself/controller/internal/pgutil"
)

type TimerHandler struct {
	Timers    messaging.Timers
	Mutation  api.Mutation
	Now       func() time.Time
	Authorize func(*http.Request) (messaging.TimerScope, api.Reauthorize, error)
}

func RegisterTimers(r api.Registrar, h TimerHandler) {
	for _, pattern := range []string{
		"GET /api/v1/runtime/timers", "POST /api/v1/runtime/timers",
		"POST /api/v1/runtime/timers/{timerId}/{action}",
		"GET /api/v1/my/timers", "POST /api/v1/my/timers/{timerId}/{action}",
		"GET /api/v1/projects/{projectId}/timers", "POST /api/v1/projects/{projectId}/timers/{timerId}/{action}",
	} {
		policy := api.BodyPolicy{}
		if strings.HasPrefix(pattern, "POST ") {
			policy = api.AutomationJSON
		}
		r.Handle(pattern, policy, func(w http.ResponseWriter, r *http.Request, b []byte) {
			status, out, err := h.execute(r, b)
			if err != nil {
				api.WriteError(w, messaging.DBError(err))
				return
			}
			api.WriteJSON(w, status, out)
		})
	}
}

func (h TimerHandler) execute(r *http.Request, b []byte) (int, any, error) {
	scope, auth, err := h.Authorize(r)
	if err != nil {
		return 0, nil, err
	}
	ctx := r.Context()
	if r.Method == http.MethodGet {
		var timers []messaging.Timer
		err = pgutil.WithTransaction(ctx, h.Mutation.Pool, func(ctx context.Context, tx pgx.Tx) error {
			if err := auth(ctx, tx); err != nil {
				return err
			}
			var err error
			timers, err = messaging.ListTimersTx(ctx, tx, scope)
			return err
		})
		if timers == nil {
			timers = []messaging.Timer{}
		}
		return 200, map[string]any{"timers": timers}, err
	}
	id, action := r.PathValue("timerId"), r.PathValue("action")
	var in messaging.TimerInput
	var input any = &in
	if id != "" {
		if action != "pause" && action != "resume" && action != "cancel" {
			return 0, nil, missing()
		}
		input = &struct{}{}
	}
	if err := api.DecodeJSON(b, input); err != nil {
		return 0, nil, contract.NewProblem(400, "INVALID_ARGUMENT", "Provide a valid timer request without unknown fields.")
	}
	res, err := h.Mutation.Execute(ctx, r, scope.OwnerID+"|"+scope.TargetID, b, h.Now(), auth, func(ctx context.Context) (int, any, error) {
		tx := pgutil.CurrentTransaction(ctx, h.Mutation.Pool)
		if id == "" {
			t, err := h.Timers.CreateTx(ctx, tx, scope, in)
			return 201, map[string]any{"timer": t}, err
		}
		t, err := h.Timers.ChangeTx(ctx, tx, scope, id, action)
		return 200, map[string]any{"timer": t}, err
	})
	return res.Status, res.Body, err
}
