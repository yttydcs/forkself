package controlhttp

import (
	"context"
	"fmt"
	"net/http"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/api"
	"github.com/yttydcs/forkself/controller/internal/pgutil"
)

const settingsCapability = "platform.settings"
const devicesCapability = "platform.devices"
const projectsCapability = "projects.manage"

type platformEndpoint func(*http.Request, runtimeActor, []byte) (int, any, error)

// Only explicitly registered platform routes accept a session. A runtime
// credential never becomes a browser principal, including for replay.
func (h *Handler) platformAccount(r api.Registrar, pattern string, scope Scope, write bool, capability string, endpoint platformEndpoint) {
	policy := api.BodyPolicy{}
	if write {
		policy = controlJSON
	}
	browser := h.accountHandler(scope, write, nil, func(req *http.Request, a Actor, raw []byte) (int, any, error) {
		return endpoint(req, runtimeActor{account: a}, raw)
	})
	r.Handle(pattern, policy, func(w http.ResponseWriter, req *http.Request, raw []byte) {
		if !strings.HasPrefix(bearer(req), "asess_") {
			browser(w, req, raw)
			return
		}
		a, err := h.runtimeActor(req)
		if err != nil {
			api.WriteError(w, err)
			return
		}
		reauthorize := h.runtimeAdminCheck(a, capability, write)
		if !write {
			if err := pgutil.Transact(req.Context(), h.mutation.Pool, func(tx pgx.Tx) error {
				return reauthorize(req.Context(), tx)
			}); err != nil {
				api.WriteError(w, err)
				return
			}
			status, value, err := endpoint(req, a, raw)
			respond(w, status, value, err)
			return
		}
		key := fmt.Sprintf("platform:%s:%s:%d", a.source.ID, a.source.ResidentID, a.source.ResidentEpoch)
		response, err := h.mutation.Execute(req.Context(), req, key, raw, h.now(), reauthorize,
			func(ctx context.Context) (int, any, error) { return endpoint(req.WithContext(ctx), a, raw) })
		respond(w, response.Status, response.Body, err)
	})
}

func (h *Handler) runtimeAdminCheck(a runtimeActor, capability string, write bool) api.Reauthorize {
	return func(ctx context.Context, tx pgx.Tx) error {
		if a.secret == "" || h.RuntimeAdmin == nil {
			return adminRequired()
		}
		s, err := h.Control.Sessions.RuntimeTx(ctx, tx, a.secret, write)
		if err != nil {
			return err
		}
		initial := a.source
		if s.ID != initial.ID || s.OwnerID != initial.OwnerID || s.ProjectID != initial.ProjectID ||
			s.ResidentID != initial.ResidentID || s.ResidentEpoch != initial.ResidentEpoch {
			return adminRequired()
		}
		return h.RuntimeAdmin(ctx, tx, s, capability, h.now())
	}
}

// Release transfers can run for minutes. Authorize before staging and again
// inside the publication transaction, after the final byte arrives.
func (h *Handler) authorizeRelease(req *http.Request) (api.Reauthorize, error) {
	a, err := h.runtimeActor(req)
	if err != nil {
		return nil, err
	}
	if a.secret == "" {
		if !a.account.SiteAdmin {
			return nil, adminRequired()
		}
		return func(ctx context.Context, tx pgx.Tx) error {
			return h.Control.Identity.RequireSiteAdmin(ctx, tx, a.account.Principal, h.now())
		}, nil
	}
	authorize := h.runtimeAdminCheck(a, devicesCapability, true)
	return authorize, pgutil.Transact(req.Context(), h.mutation.Pool, func(tx pgx.Tx) error {
		return authorize(req.Context(), tx)
	})
}
