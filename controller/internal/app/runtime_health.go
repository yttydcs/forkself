package app

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"log/slog"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/capabilities/messaging"
	"github.com/yttydcs/forkself/controller/internal/control/sessions"
)

// Only the internal outbox carries command identity. Never copy the source
// session, project, diagnostics or automation grants into a resource alert.
func (m *messagePorts) projectRuntimeFault(ctx context.Context, tx pgx.Tx, row sessions.MessageOutboxRow, item messaging.OutboxItem) error {
	var in struct {
		Fault        sessions.RuntimeFault
		FaultCommand string
	}
	if err := json.Unmarshal(row.Payload, &in); err != nil {
		return err
	}
	if in.Fault.Category == "" || in.Fault.Category == sessions.ResidentWakeTimeout && row.ResidentID == "" {
		return nil
	}
	e := messaging.HealthEvent{Scope: row.Scope, Kind: row.Scope + "_health", EventType: "runtime.fault", Severity: "error", SubjectKind: "runtime", SubjectID: in.Fault.Category, Scopes: item.AllowedScopes}
	if row.ResidentID != "" {
		var guardian bool
		err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT FROM aib_route_targets t JOIN aib_route_sources r ON r.route_id=t.route_id
 JOIN aib_message_routes route ON route.id=t.route_id AND route.enabled
 WHERE t.target_kind='resident_agent' AND t.target_id=$1 AND t.enabled AND NOT t.paused_auth
 AND 'runtime.fault'=ANY(r.event_types))
 OR EXISTS(SELECT FROM aib_cp_resident_agents WHERE id=$1 AND record->>'roleKind'='healer')`, row.ResidentID).Scan(&guardian)
		if err != nil {
			return err
		}
		if guardian {
			if in.Fault.Category != sessions.ResidentWakeTimeout || row.Scope != "personal" && row.Scope != "project" {
				slog.Warn("Guardian execution failed; inspect session failures", "category", in.Fault.Category)
				return nil
			}
			// A failed guardian wake can only go up to the system. An empty
			// scope list grants no modules, while nil retains account authority.
			e.Scope, e.Kind, e.Scopes = "system", "system_health", []string{}
		}
	}
	resource := row.SessionID
	switch in.Fault.Category {
	case "authentication", "quota", "rate_limit", "network", "exit":
		// Default account bindings belong to the execution machine's owner.
		// If it has since changed, do not attribute the error to the new account.
		var owner, machine, account string
		err := tx.QueryRow(ctx, `SELECT m.owner_id,m.id,coalesce(b.account_id,'')
 FROM aib_cp_commands c JOIN aib_cp_sessions s ON s.id=c.session_id
 JOIN aib_cp_machines m ON m.id=c.machine_id AND m.instance_id=c.instance_id AND NOT m.revoked
 LEFT JOIN aib_cp_account_bindings b ON b.machine_id=m.id AND b.owner_id=m.owner_id AND b.harness_id=s.harness_id AND b.purpose='default'
 AND b.updated_at<=(c.record#>>'{command,createdAt}')::timestamptz
 WHERE c.id=$1 AND c.session_id=$2 AND c.session_epoch=s.execution_epoch`, in.FaultCommand, row.SessionID).Scan(&owner, &machine, &account)
		if err == pgx.ErrNoRows {
			return nil
		}
		if err != nil {
			return err
		}
		if owner == "" {
			return nil
		}
		e.Scope, e.Kind, e.Owner, e.Ref = "personal", "personal_health", owner, "self"
		resource = machine
		if account != "" && in.Fault.Category != "network" && in.Fault.Category != "exit" {
			resource = account
		}
	case "runtime", sessions.ResidentWakeTimeout:
		switch e.Scope {
		case "project":
			e.Project, e.Ref = row.ProjectID, row.ProjectID
		case "system":
			e.Ref = "platform"
		case "personal":
			e.Owner, e.Ref = row.OwnerID, "self"
		default:
			return nil
		}
	default:
		return nil
	}
	// A stable window and the event source's unique dedup key also cover
	// concurrent pumps and restarts. The resource is never a public subject.
	window := item.CreatedAt.UTC().Truncate(15 * time.Minute)
	e.Dedup = fmt.Sprintf("fault_%x", sha256.Sum256([]byte(fmt.Sprintf("%s/%s/%d", resource, e.SubjectID, window.Unix()))))
	e.Details = map[string]any{"category": e.SubjectID}
	return m.store.EmitHealthTx(ctx, tx, e)
}
