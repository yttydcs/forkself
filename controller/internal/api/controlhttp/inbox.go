package controlhttp

import (
	"context"
	"errors"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/api"
	"github.com/yttydcs/forkself/controller/internal/contract"
	"github.com/yttydcs/forkself/controller/internal/control/sessions"
	"github.com/yttydcs/forkself/controller/internal/pgutil"
)

func (h *Handler) inboxHTTP(w http.ResponseWriter, req *http.Request, raw []byte) {
	actor, err := h.Actor(req, "")
	if err != nil {
		api.WriteError(w, err)
		return
	}
	ctx, user, id := req.Context(), actor.Principal.UserID, req.PathValue("id")
	repo := h.Control.Sessions
	authorize := func(ctx context.Context, tx pgx.Tx) error {
		err := h.requireScope(ctx, tx, req, actor, SessionOwner, raw)
		var denied *contract.Problem
		if errors.As(err, &denied) && denied.Status == 404 {
			return problem(403, "SESSION_OWNER_REQUIRED", "Only the session owner can manage queued messages.")
		}
		return err
	}
	list := func(ctx context.Context, tx pgx.Tx) ([]sessions.InboxItem, error) {
		items, err := repo.InboxItemsTx(ctx, tx, id, user)
		if err != nil {
			return nil, err
		}
		// Earlier API clients queued IDs without metadata. Resolve just those
		// against the same session scope, without fetching any file contents.
		var session sessions.Session
		for _, item := range items {
			for i, file := range item.Attachments {
				if file.Name != "" && file.MediaType != "" {
					continue
				}
				if session.ID == "" {
					session, err = repo.OwnedTx(ctx, tx, user, id)
					if err != nil {
						return nil, err
					}
				}
				resolved, err := h.resolveAttachments(ctx, user, session.ProjectID, []sessions.Attachment{file})
				var missing *contract.Problem
				if errors.As(err, &missing) && missing.Status == 404 {
					continue // Keep an unavailable file's ID so the user can still remove it.
				}
				if err != nil {
					return nil, err
				}
				item.Attachments[i] = resolved[0]
			}
		}
		return items, nil
	}
	if req.Method == http.MethodGet || req.Method == http.MethodHead {
		var items []sessions.InboxItem
		err := pgutil.WithTransaction(ctx, h.mutation.Pool, func(ctx context.Context, tx pgx.Tx) error {
			if err := authorize(ctx, tx); err != nil {
				return err
			}
			items, err = list(ctx, tx)
			return err
		})
		respond(w, 200, map[string]any{"items": items}, err)
		return
	}

	// Match messageHTTP: fetch external resources outside the transaction, then reauthorize and recheck the receipt.
	var staged *messageInput
	var sender string
	var stageErr error
	prefetch := errors.New("prefetch queued message resources")
	apply := func(ctx context.Context) (int, any, error) {
		tx := pgutil.CurrentTransaction(ctx, h.mutation.Pool)
		r := req.WithContext(ctx)
		if req.Method == http.MethodPut {
			var in struct {
				EnvelopeIDs []string `json:"envelopeIds"`
			}
			if err := decode(raw, &in); err != nil {
				return 0, nil, err
			}
			if err := repo.OrderInboxTx(ctx, tx, id, in.EnvelopeIDs); err != nil {
				return 0, nil, err
			}
			items, err := list(ctx, tx)
			if err == nil {
				h.changed(r, "session", id)
			}
			return 200, map[string]any{"items": items}, err
		}
		s, err := repo.OwnedTx(ctx, tx, user, id)
		if err != nil {
			return 0, nil, err
		}
		m, err := h.Control.Fleet.Machine(ctx, user, s.Target().MachineID, h.now())
		if err != nil {
			return 0, nil, err
		}
		if !m.Online {
			return 0, nil, problem(409, "MACHINE_OFFLINE", "The selected Node is offline.")
		}
		cmd, changes, err := repo.SteerInboxTx(ctx, tx, s, req.PathValue("envelopeId"), h.now(),
			func(ctx context.Context, current sessions.Session, entry sessions.InboxEntry, _ time.Time) (sessions.PreparedMessage, error) {
				if stageErr != nil {
					return sessions.PreparedMessage{}, stageErr
				}
				var in messageInput
				if err := decode(entry.Message, &in); err != nil {
					return sessions.PreparedMessage{}, err
				}
				if staged == nil && in.needsPrefetch() {
					sender, staged = entry.SenderUserID, &in
					return sessions.PreparedMessage{}, prefetch
				}
				return h.assembleMessage(ctx, current, m, entry.SenderUserID, entry.SenderName, &in)
			})
		if err != nil {
			return 0, nil, err
		}
		h.changes(r, changes)
		body := map[string]any{"ok": true, "mode": "deliver"}
		if cmd.ID != "" {
			body["commandId"], body["mode"] = cmd.ID, cmd.Type
			if cmd.Type == "interrupt" {
				body["mode"] = "interrupt_and_send"
			}
		}
		return 200, body, nil
	}
	execute := func(ctx context.Context) (api.Response, error) {
		if req.Method == http.MethodPost {
			defer h.MessageSkillsLock()()
		}
		return h.mutation.Execute(ctx, req, user, raw, h.now(), authorize, apply)
	}
	out, err := execute(ctx)
	if errors.Is(err, prefetch) {
		ctx, stageErr = h.prefetchMessage(ctx, sender, id, *staged)
		out, err = execute(ctx)
	}
	respond(w, out.Status, out.Body, err)
}
