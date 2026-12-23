package sessions

import (
	"context"
	"encoding/json"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/contract"
	"github.com/yttydcs/forkself/controller/internal/pgutil"
)

func (r *Repository) ListResidents(ctx context.Context, viewer Viewer, project string) ([]Resident, error) {
	rows, err := pgutil.Executor(ctx, r.pool).Query(ctx, `SELECT `+residentColumns+` FROM aib_cp_resident_agents a WHERE
 ($2='' OR project_id=$2) AND (owner_id=$1 OR record->>'scope'='system' AND $3 OR
 (NOT (record ? 'boundSession') AND EXISTS(
 SELECT 1 FROM aib_cp_project_members p WHERE p.project_id=a.project_id AND p.user_id=$1))) ORDER BY id`, viewer.UserID, project, viewer.SiteAdmin)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (Resident, error) { return scanResident(row) })
}

type residentRecord struct {
	ResidentDetails
	Scope              string `json:"scope"`
	RuntimeWorkspaceID string `json:"runtimeWorkspaceId,omitempty"`
	BoundSession       bool   `json:"boundSession,omitempty"`
}

func (a Resident) record() residentRecord {
	return residentRecord{a.Details, a.Scope, a.RuntimeWorkspaceID, a.boundSession}
}

func scanResident(row pgx.Row) (Resident, error) {
	var a Resident
	var raw json.RawMessage
	if err := row.Scan(&a.ID, &a.OwnerID, &a.ProjectID, &a.MachineID, &a.Epoch, &a.ActiveSessionID, &raw); err != nil {
		return a, missingRow(err)
	}
	var body residentRecord
	if err := json.Unmarshal(raw, &body); err != nil {
		return a, err
	}
	a.Scope, a.Details, a.RuntimeWorkspaceID = body.Scope, body.ResidentDetails, body.RuntimeWorkspaceID
	a.boundSession = body.BoundSession
	return a, nil
}

func (r *Repository) ChangeResident(ctx context.Context, owner, id string, details *ResidentDetails, now time.Time) (Resident, contract.CommittedChanges, error) {
	var a Resident
	var changes contract.CommittedChanges
	err := pgutil.Transact(ctx, r.pool, func(tx pgx.Tx) error {
		var err error
		a, err = readResident(ctx, tx, id, true)
		if err != nil {
			return err
		}
		if a.OwnerID != owner {
			return missing()
		}
		if (details == nil || !details.Enabled) && a.Scope == "project" && r.TransferResidentWork != nil {
			if _, err := r.TransferResidentWork(ctx, tx, a.ProjectID, a.OwnerID, a.ID, a.ActiveSessionID, ""); err != nil {
				return err
			}
		}
		if details != nil {
			if len(details.Name) == 0 || len(details.Name) > 128 {
				return invalid("Invalid Resident name.")
			}
			if a.RuntimeWorkspaceID != "" && (details.AutomationScopes == nil || len(*details.AutomationScopes) != 0) {
				return invalid("Delegated specialists cannot acquire new runtime permissions.")
			}
			personal := a.Scope == "personal" && a.RuntimeWorkspaceID == ""
			clearCopiedGrant := a.Scope == "project" && a.RuntimeWorkspaceID == "" && configOnly(a.Details.AutomationScopes) && details.AutomationScopes == nil
			if a.ActiveSessionID != "" && (personal || clearCopiedGrant || !details.Enabled) {
				active, err := readSession(ctx, tx, a.ActiveSessionID, true)
				if err != nil {
					return err
				}
				if active.ResidentID != a.ID || active.ResidentEpoch != a.Epoch || active.OwnerID != a.OwnerID || active.ProjectID != a.ProjectID {
					return conflict("RESIDENT_SESSION_CHANGED", "Refresh the role and check its current conversation.")
				}
				if personal {
					changes, err = syncPersonalGrants(ctx, tx, active, details.AutomationScopes, now)
					if err != nil {
						return err
					}
				}
				if clearCopiedGrant && active.ResidentScope == "project" && active.ParentSessionID == "" &&
					active.DelegationDepth == 0 && configOnly(active.AutomationScopes) {
					// Only remove a legacy copy of this role's grant. Keep independent
					// restrictions and delegated sessions untouched.
					check := active
					check.AutomationScopes = nil
					if !restrictedBinding(check) {
						changes, err = syncSessionScopes(ctx, tx, active, nil, now)
						if err != nil {
							return err
						}
					}
				}
				if !details.Enabled {
					// Serialize with dispatch without canceling user messages or issued commands.
					removed, err := discardResidentIntro(ctx, tx, active.ID)
					if err != nil {
						return err
					}
					if removed && len(changes) == 0 {
						changes = sessionChanges(active)
					}
				}
			}
			a.Details = *details
			_, err = tx.Exec(ctx, `UPDATE aib_cp_resident_agents SET record=$2,updated_at=$3 WHERE id=$1`, id, a.record(), now)
			return err
		}
		if a.ActiveSessionID != "" {
			active, err := readSession(ctx, tx, a.ActiveSessionID, true)
			if err != nil {
				return err
			}
			if !terminal(active.Status) {
				return conflict("RESIDENT_ACTIVE", "Close the active session before deleting the Resident.")
			}
		}
		if err := putResidentChange(ctx, tx, ResidentChange{ID: "resident_deleted_" + id, AgentID: id, Epoch: a.Epoch, DeletedAgentID: id}); err != nil {
			return err
		}
		_, err = tx.Exec(ctx, `DELETE FROM aib_cp_resident_agents WHERE id=$1`, id)
		return err
	})
	if err != nil {
		return Resident{}, nil, err
	}
	return a, append(residentChanges(a), changes...), nil
}

// A permission edit must take effect on the existing credential. A missing
// scope list is distinct from an explicit empty list, which grants nothing.
func syncPersonalGrants(ctx context.Context, tx pgx.Tx, s Session, grants *[]string, now time.Time) (contract.CommittedChanges, error) {
	if s.ProjectID != "" || s.ResidentScope != "personal" ||
		s.CaseExecution != nil || s.CaseID != "" || s.AutomationTargetScope != "" {
		return nil, conflict("RESIDENT_SESSION_CHANGED", "Check the role's current conversation before updating permissions.")
	}
	return syncSessionScopes(ctx, tx, s, grants, now)
}

func syncSessionScopes(ctx context.Context, tx pgx.Tx, s Session, grants *[]string, now time.Time) (contract.CommittedChanges, error) {
	if terminal(s.Status) || s.ArchivedAt != nil || sameSessionScopes(s.AutomationScopes, grants) {
		return nil, nil
	}
	meta := map[string]any{}
	if grants != nil {
		meta["automationScopes"] = *grants
	}
	if _, err := tx.Exec(ctx, `UPDATE aib_cp_sessions SET meta=(meta-'automationScopes')||$2::jsonb,
		version=version+1,updated_at=$3 WHERE id=$1`, s.ID, meta, now); err != nil {
		return nil, err
	}
	return sessionChanges(s), nil
}
