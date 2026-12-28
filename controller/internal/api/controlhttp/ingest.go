package controlhttp

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/api"
	"github.com/yttydcs/forkself/controller/internal/contract"
	"github.com/yttydcs/forkself/controller/internal/control/identity"
	"github.com/yttydcs/forkself/controller/internal/control/sessions"
)

func (h *Handler) registerIngest(r api.Registrar) {
	r.Handle("POST /api/v1/projects/{id}/events/ingest", controlJSON, h.ingestEvents(true))
	r.Handle("POST /api/v1/sessions/{id}/events/ingest", controlJSON, h.ingestEvents(false))
	r.Handle("POST /api/v1/public-shares/messages", controlJSON, h.publicShareMessage)
}

func (h *Handler) ingestEvents(project bool) func(http.ResponseWriter, *http.Request, []byte) {
	return func(w http.ResponseWriter, req *http.Request, raw []byte) {
		actor, err := h.Actor(req, "")
		if err != nil {
			api.WriteError(w, err)
			return
		}
		var in struct {
			ExpiresAt  *time.Time `json:"expiresAt"`
			Kind       string     `json:"kind"`
			Source     string     `json:"source"`
			SenderName string     `json:"senderName"`
			Summary    string     `json:"summary"`
			DedupKey   string     `json:"dedupKey"`
		}
		if err := decode(raw, &in); err != nil {
			api.WriteError(w, err)
			return
		}
		if in.Kind != "schedule" && in.Kind != "connector" || strings.TrimSpace(in.Source) == "" || len(in.Source) > 256 || len(in.SenderName) > 256 ||
			strings.TrimSpace(in.Summary) == "" || len(in.Summary) > 100000 || strings.TrimSpace(in.DedupKey) == "" || len(in.DedupKey) > 512 {
			api.WriteError(w, invalid("kind (schedule/connector), source, summary and dedupKey are required."))
			return
		}
		id, user, ctx := req.PathValue("id"), actor.Principal.UserID, req.Context()
		var tx pgx.Tx
		authorize := func(ctx context.Context, x pgx.Tx) error {
			tx = x
			if err := h.requireScope(ctx, tx, req, actor, Account, raw); err != nil {
				return err
			}
			if project {
				p, err := h.Control.Identity.Project(ctx, actor.Principal, id, h.now())
				if err != nil {
					return err
				}
				id = p.SuperAgentSessionID
				if id == "" {
					return problem(409, "SUPERAGENT_UNCONFIGURED", "Configure a SuperAgent session for this project first.")
				}
				if _, err := h.Control.Identity.AuthorizeProjectWrite(ctx, tx, actor.Principal, p.ID, identity.Editor, h.now()); err != nil {
					return err
				}
				var matched bool
				if err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM aib_cp_sessions WHERE id=$1 AND project_id=$2)`, id, p.ID).Scan(&matched); err != nil {
					return err
				}
				if !matched {
					return problem(409, "SUPERAGENT_UNCONFIGURED", "Configure a SuperAgent session for this project first.")
				}
			}
			return h.Control.Sessions.RequireInboxAccess(ctx, tx, id, user, req.Header.Get("X-Share-View-Token"), actor.SiteAdmin, h.now())
		}
		out, err := h.mutation.Execute(ctx, req, user, raw, h.now(), authorize, func(ctx context.Context) (int, any, error) {
			entry, changes, err := h.Control.Sessions.EnqueueInboxTx(ctx, tx, id, digest([]byte(in.Source+"\n"+in.DedupKey)), sessions.InboxEntry{
				Kind: in.Kind, ExpiresAt: in.ExpiresAt, Source: in.Source, SenderName: in.SenderName, SenderUserID: user, Text: in.Summary}, h.now())
			if err != nil {
				return 0, nil, err
			}
			if len(changes) == 0 {
				return 200, map[string]any{"ok": true, "envelopeId": entry.ID, "deduplicated": true}, nil
			}
			h.changes(req.WithContext(ctx), changes)
			return 202, map[string]any{"ok": true, "envelopeId": entry.ID, "delivery": "queued"}, nil
		})
		respond(w, out.Status, out.Body, err)
	}
}

func (h *Handler) publicShareMessage(w http.ResponseWriter, r *http.Request, raw []byte) {
	if err := h.BrowserRequest(r, true, false); err != nil {
		api.WriteError(w, err)
		return
	}
	var in struct {
		publicViewer
		Text        string `json:"text"`
		QueueIfBusy bool   `json:"queueIfBusy"`
	}
	if err := decode(raw, &in); err != nil {
		api.WriteError(w, err)
		return
	}
	if !contract.EntityID(in.VisitorID).Valid() || strings.TrimSpace(in.Text) == "" || len(in.Text) > 100000 || len([]rune(in.VisitorName)) > 128 {
		api.WriteError(w, invalid("Provide a visitor ID, a name of at most 128 characters and a message of 1..100000 bytes."))
		return
	}
	var target sessions.Share
	var tx pgx.Tx
	user := "public:" + in.VisitorID
	out, err := h.mutation.Execute(r.Context(), r, "share:"+digest([]byte(in.ShareToken+"\n"+user)), raw, h.now(),
		func(ctx context.Context, x pgx.Tx) error {
			tx = x
			var err error
			target, err = h.Control.Sessions.PublicInboxTarget(ctx, tx, in.ShareToken, in.ViewToken, user, h.now())
			return err
		}, func(ctx context.Context) (int, any, error) {
			if !in.QueueIfBusy {
				var status string
				err := tx.QueryRow(ctx, `SELECT status FROM aib_cp_sessions WHERE id=$1 FOR UPDATE`, target.SessionID).Scan(&status)
				if errors.Is(err, pgx.ErrNoRows) {
					return 0, nil, missing()
				}
				if err != nil {
					return 0, nil, err
				}
				if status != "idle" {
					return 0, nil, problem(409, "SESSION_BUSY", "The session is busy.")
				}
			}
			entry, changes, err := h.Control.Sessions.EnqueueInboxTx(ctx, tx, target.SessionID, digest([]byte(user+"\n"+r.Header.Get("Idempotency-Key"))),
				sessions.InboxEntry{Kind: "message", Source: "public_share", SenderShareID: target.ID, SenderUserID: user, SenderName: strings.TrimSpace(in.VisitorName), Text: in.Text}, h.now())
			if err == nil {
				h.changes(r.WithContext(ctx), changes)
			}
			return 202, map[string]any{"ok": true, "queued": true, "envelopeId": entry.ID, "delivery": "queued"}, err
		})
	respond(w, out.Status, out.Body, err)
}
