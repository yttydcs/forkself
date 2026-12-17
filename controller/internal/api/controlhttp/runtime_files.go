package controlhttp

import (
	"context"
	"fmt"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/api"
	"github.com/yttydcs/forkself/controller/internal/control"
	"github.com/yttydcs/forkself/controller/internal/control/sessions"
	"github.com/yttydcs/forkself/controller/internal/pgutil"
)

func (h *Handler) registerWorkspaceFiles(reg api.Registrar) {
	for _, action := range []string{"list", "diff", "push", "pull", "send", "publish", "inbox"} {
		reg.Handle("POST /api/v1/runtime/files/"+action, controlJSON, func(w http.ResponseWriter, req *http.Request, raw []byte) {
			var in control.FileRequest
			if err := decode(raw, &in); err != nil {
				api.WriteError(w, err)
				return
			}
			if err := in.Validate(action); err != nil {
				api.WriteError(w, err)
				return
			}
			ctx, cancel := context.WithTimeout(req.Context(), 5*time.Minute)
			defer cancel()
			_ = http.NewResponseController(w).SetWriteDeadline(time.Now().Add(5*time.Minute + 5*time.Second))
			req = req.WithContext(ctx)
			secret := bearer(req)
			initial, err := h.Control.Sessions.Runtime(ctx, secret)
			if err != nil {
				api.WriteError(w, err)
				return
			}
			if h.WorkspaceFiles == nil || h.FileAssets == nil {
				api.WriteError(w, problem(503, "STORAGE_DISABLED", "Workspace exchange requires the Node storage relay."))
				return
			}
			write := action == "push" || action == "pull" || action == "send" || action == "publish"
			x := control.FileExchange{Relay: h.WorkspaceFiles, Cipher: h.FileCipher}
			authorize := func(ctx context.Context, tx pgx.Tx) error {
				// Do not hold a machine lock across a live transfer (heartbeats also update it).
				s, err := h.Control.Sessions.RuntimeTx(ctx, tx, secret, false)
				if err != nil {
					return err
				}
				if s.ID != initial.ID || s.ProjectID == "" || s.WorkspaceID == "" || s.ResidentScope == "system" || s.AutomationScopes != nil || s.CaseExecution != nil || write && s.CaseRole == "reviewer" {
					return problem(403, "RUNTIME_SCOPE_DENIED", "Use a project session with an authorized workspace.")
				}
				if write {
					var allowed bool
					if err = tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM aib_cp_project_members WHERE project_id=$1 AND user_id=$2 AND role<>'viewer' FOR SHARE)`, s.ProjectID, s.OwnerID).Scan(&allowed); err != nil {
						return err
					}
					if !allowed {
						return problem(403, "PROJECT_READ_ONLY", "The project role does not permit file transfers.")
					}
				}
				if in.SessionID != "" {
					if action != "send" || in.SessionID == s.ID {
						return invalid("Choose another session as the delivery recipient.")
					}
					target, err := h.Control.Sessions.RuntimeTargetTx(ctx, tx, s, in.SessionID)
					if err != nil {
						return err
					}
					if target.ArchivedAt != nil {
						return missing()
					}
				}
				x.Tx, x.Source = tx, s
				return nil
			}
			if !write {
				var result any
				err = pgutil.WithTransaction(ctx, h.mutation.Pool, func(ctx context.Context, tx pgx.Tx) error {
					if e := authorize(ctx, tx); e != nil {
						return e
					}
					var e error
					result, e = h.exchangeFiles(req.WithContext(ctx), x, action, in, nil)
					return e
				})
				respond(w, 200, result, err)
				return
			}
			if action == "publish" || action == "send" {
				if !h.FileAssets.AcquireWriteSlot() {
					api.WriteError(w, problem(429, "RESOURCE_BUSY", "Retry the file delivery after the other uploads finish."))
					return
				}
				defer h.FileAssets.ReleaseWriteSlot()
			}
			locked := false
			defer func() {
				if locked {
					h.FileAssets.Unlock()
				}
			}()
			out, err := h.mutation.Execute(ctx, req, "runtime:"+initial.ID, raw, h.now(), authorize, func(ctx context.Context) (int, any, error) {
				result, e := h.exchangeFiles(req.WithContext(ctx), x, action, in, func() { h.FileAssets.Lock(); locked = true })
				return 200, result, e
			})
			if locked {
				h.FileAssets.Unlock()
				locked = false
			}
			respond(w, out.Status, out.Body, err)
		})
	}
}

func (h *Handler) exchangeFiles(req *http.Request, x control.FileExchange, action string, in control.FileRequest, acquire func()) (any, error) {
	ctx := req.Context()
	now := h.now()
	if action == "inbox" {
		return x.Inbox(ctx, in, now)
	}
	source := x.Source
	var peer control.FileReplica
	if in.Against != "" {
		d, err := x.Delivery(ctx, in.Against, now)
		if err != nil {
			return nil, err
		}
		peer = d
		x.ReadAsset = func(ctx context.Context, id string) ([]byte, error) {
			asset, data, err := h.Assets(ctx, id, true)
			if err != nil {
				return nil, err
			}
			if asset.ProjectID != source.ProjectID {
				return nil, missing()
			}
			return data, nil
		}
	} else if in.MachineID != "" || in.WorkspaceID != "" {
		w, err := h.resolveRuntimeWorkspace(ctx, x.Tx, source, in.MachineID, in.WorkspaceID, "", false)
		if err != nil {
			return nil, err
		}
		if w.ProjectID != source.ProjectID {
			return nil, missing()
		}
		peer, err = control.ResolveFileReplica(ctx, x.Tx, w, nil)
		if err != nil {
			return nil, err
		}
	}
	if action == "list" && peer.ID != "" {
		return x.List(ctx, peer, in)
	}
	w, err := h.resolveRuntimeWorkspace(ctx, x.Tx, source, source.MachineID, source.WorkspaceID, "", false)
	if err != nil {
		return nil, err
	}
	local, err := control.ResolveFileReplica(ctx, x.Tx, w, &source)
	if err != nil {
		return nil, err
	}
	switch action {
	case "list":
		return x.List(ctx, local, in)
	case "send", "publish":
		d, err := x.Deliver(ctx, local, in, now, h.FileAssets, acquire)
		if err != nil {
			return nil, err
		}
		if action == "send" {
			msg := sessions.InboxEntry{Kind: "message", Source: "runtime", SenderSessionID: source.ID, SenderUserID: source.OwnerID,
				Text: fmt.Sprintf("File delivery %s is available (%d files, %d bytes). Inspect with forkself files list --against %s. Nothing has been copied into your workspace.", d.ID, d.Count, d.Bytes, d.ID)}
			_, changes, err := h.Control.Sessions.EnqueueInboxTx(ctx, x.Tx, in.SessionID, d.ID, msg, now)
			if err != nil {
				return nil, err
			}
			h.changes(req, changes)
		}
		return d, nil
	default:
		return x.Compare(ctx, action, in, local, peer)
	}
}
