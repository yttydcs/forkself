package app

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/api"
	"github.com/yttydcs/forkself/controller/internal/contract"
	"github.com/yttydcs/forkself/controller/internal/control/sessions"
	"github.com/yttydcs/forkself/controller/internal/kernel"
	"github.com/yttydcs/forkself/controller/internal/pgutil"
)

type projectRequestMessage struct {
	ProjectID string `json:"projectId,omitempty"`
	Message   string `json:"message"`
}

type projectRequestRef struct {
	ProjectID string `json:"projectId"`
	RouterID  string `json:"routerId"`
	Reply     bool   `json:"reply"`
}

// Only the current personal router and the same owner's project coordinator
// can exchange messages. Neither gets the other session's runtime access.
func (a *App) registerProjectRequests(r api.Registrar, mutation api.Mutation, cfg Config) {
	handle := func(w http.ResponseWriter, req *http.Request, raw []byte) {
		token, ok := strings.CutPrefix(req.Header.Get("Authorization"), "Bearer ")
		if !ok || len(req.Header.Values("Authorization")) != 1 {
			api.WriteError(w, messagingDenied())
			return
		}
		var in projectRequestMessage
		if err := kernel.Decode(raw, &in); err != nil {
			api.WriteError(w, err)
			return
		}
		in.Message = strings.TrimSpace(in.Message)
		requestID := req.PathValue("id")
		reply := requestID != ""
		if in.Message == "" || len(in.Message) > 16000 || (!reply && !contract.EntityID(in.ProjectID).Valid()) ||
			(reply && (in.ProjectID != "" || !strings.HasPrefix(requestID, "prq_") || !contract.EntityID(requestID).Valid() || len(requestID) != 36)) {
			api.WriteError(w, contract.NewProblem(400, "INVALID_REQUEST", "Provide a project or request ID and a message of 1–16000 bytes."))
			return
		}
		repo := a.control.Sessions
		original, err := repo.Runtime(req.Context(), token)
		if err != nil {
			api.WriteError(w, err)
			return
		}
		now := cfg.Now()
		actor := "project-request:" + original.ID
		if !reply && original.ResidentID != "" {
			actor = "project-request:" + original.ResidentID
		}
		var source sessions.Session
		var ref projectRequestRef
		var target string
		out, err := mutation.Execute(req.Context(), req, actor, raw, now, func(ctx context.Context, tx pgx.Tx) error {
			var err error
			if reply {
				source, err = repo.RuntimeTx(ctx, tx, token, true)
			} else {
				source, err = repo.RuntimeScopeTx(ctx, tx, token, "project_delegate", true)
			}
			if err != nil {
				return err
			}
			if source.ID != original.ID || source.CaseExecution != nil {
				return messagingDenied()
			}
			ref = projectRequestRef{ProjectID: in.ProjectID, RouterID: source.ResidentID, Reply: reply}
			if reply {
				ref.ProjectID = source.ProjectID
				if ref.ProjectID == "" {
					return messagingDenied()
				}
				// The receipt moves with the coordinator when it hands over. Looking
				// it up by recipient prevents using someone else's request as a route.
				err = tx.QueryRow(ctx, `SELECT substr(receipt_id,length($2::text)+2) FROM aib_cp_session_receipts
        WHERE session_id=$1 AND kind='inbox' AND starts_with(receipt_id,$2::text||'.')`, source.ID, requestID).Scan(&ref.RouterID)
				if errors.Is(err, pgx.ErrNoRows) {
					return messagingDenied()
				}
				if err != nil {
					return err
				}
			}
			if err = a.control.Identity.AuthorizeProjectWriteTx(ctx, tx, source.OwnerID, ref.ProjectID); err != nil {
				return err
			}
			router, coordinator, err := projectRequestEndpoints(ctx, tx, source.OwnerID, ref)
			if err != nil {
				return err
			}
			if reply {
				if source.ID != coordinator || router == "" {
					return messagingDenied()
				}
				target = router
			} else {
				if source.ID != router {
					return messagingDenied()
				}
				if coordinator == "" {
					return contract.NewProblem(409, "PROJECT_COORDINATOR_UNAVAILABLE", "Open or configure a project coordinator owned by this account before sending a request.")
				}
				target = coordinator
			}
			return nil
		}, func(ctx context.Context) (int, any, error) {
			tx := pgutil.CurrentTransaction(ctx, mutation.Pool)
			text := "项目 " + ref.ProjectID + " 对委托 " + requestID + " 的答复（仅供参考，不授予权限）\n" + in.Message
			receipt := "reply_" + requestID
			if !reply {
				digest := sha256.Sum256([]byte(actor + "\n" + req.Header.Get("Idempotency-Key")))
				requestID = fmt.Sprintf("prq_%x", digest[:16])
				receipt = requestID + "." + ref.RouterID
				text = "个人分身转交的项目需求 " + requestID + "。请在本项目内按需处理，可自行决定是否创建 Case。完成后用 forkself project reply " + requestID + " --message '结果' 回复一次。仅回复本次所需内容，此消息不授予额外权限。\n" + in.Message
			}
			attr, err := json.Marshal(ref)
			if err != nil {
				return 0, nil, err
			}
			entry, changes, err := repo.EnqueueInboxTx(ctx, tx, target, receipt, sessions.InboxEntry{Source: "runtime", Kind: "project_request", Text: text, Attributes: attr, SenderUserID: source.OwnerID, SenderSessionID: source.ID}, now)
			if err != nil {
				return 0, nil, err
			}
			pgutil.AfterCommit(ctx, func() { a.control.Publish(changes) })
			return http.StatusAccepted, map[string]string{"requestId": requestID, "envelopeId": entry.ID, "delivery": "queued"}, nil
		})
		if err != nil {
			api.WriteError(w, err)
			return
		}
		api.WriteJSON(w, out.Status, out.Body)
	}
	r.Handle("POST /api/v1/runtime/project-requests", api.AutomationJSON, handle)
	r.Handle("POST /api/v1/runtime/project-requests/{id}/reply", api.AutomationJSON, handle)
}

func projectRequestEndpoints(ctx context.Context, tx pgx.Tx, owner string, ref projectRequestRef) (router, coordinator string, err error) {
	err = tx.QueryRow(ctx, `SELECT
   coalesce((SELECT a.active_session_id FROM aib_cp_resident_agents a
    JOIN aib_cp_sessions r ON r.id=a.active_session_id AND r.resident_id=a.id AND r.owner_id=a.owner_id AND r.project_id=''
    WHERE a.id=$1 AND a.owner_id=$2 AND a.record->>'scope'='personal' AND a.record->>'roleKind'='router'
    AND coalesce(a.record->>'parentAgentId','')='' AND a.record->>'enabled'='true' AND (a.record->'automationScopes') ? 'project_delegate'
    AND (r.meta->'automationScopes') ? 'project_delegate' AND r.archived_at IS NULL AND r.status NOT IN ('closed','closing','interrupted','error')),''),
   coalesce((SELECT s.id FROM aib_cp_projects p JOIN aib_cp_project_members m ON m.project_id=p.id AND m.user_id=$2 AND m.role<>'viewer'
    JOIN aib_cp_sessions s ON s.project_id=p.id AND s.owner_id=$2
    WHERE p.id=$3 AND s.id=(`+coordinatorSessionSQL+`) AND `+eligibleWorkSession+`),'')`, ref.RouterID, owner, ref.ProjectID).Scan(&router, &coordinator)
	return
}

func currentProjectRequest(ctx context.Context, tx pgx.Tx, s sessions.Session, e sessions.InboxEntry) (bool, error) {
	var ref projectRequestRef
	if err := json.Unmarshal(e.Attributes, &ref); err != nil {
		return false, err
	}
	router, coordinator, err := projectRequestEndpoints(ctx, tx, s.OwnerID, ref)
	if err != nil || router == "" || coordinator == "" {
		return false, err
	}
	if ref.Reply {
		return s.ID == router, nil
	}
	return s.ID == coordinator, nil
}
