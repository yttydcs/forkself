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
 ($2='' OR project_id=$2) AND (owner_id=$1 OR record->>'scope'='system' AND $3 OR EXISTS(
 SELECT 1 FROM aib_cp_project_members p WHERE p.project_id=a.project_id AND p.user_id=$1)) ORDER BY id`, viewer.UserID, project, viewer.SiteAdmin)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (Resident, error) { return scanResident(row) })
}

type residentRecord struct {
	ResidentDetails
	Scope              string `json:"scope"`
	RuntimeWorkspaceID string `json:"runtimeWorkspaceId,omitempty"`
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
	return a, nil
}

func (r *Repository) ChangeResident(ctx context.Context, owner, id string, details *ResidentDetails, now time.Time) (Resident, contract.CommittedChanges, error) {
	var a Resident
	err := pgutil.Transact(ctx, r.pool, func(tx pgx.Tx) error {
		var err error
		a, err = readResident(ctx, tx, id, true)
		if err != nil {
			return err
		}
		if a.OwnerID != owner {
			return missing()
		}
		if details != nil {
			if len(details.Name) == 0 || len(details.Name) > 128 {
				return invalid("Invalid Resident name.")
			}
			a.Details = *details
			_, err = tx.Exec(ctx, `UPDATE aib_cp_resident_agents SET record=$2,updated_at=$3 WHERE id=$1`, id, residentRecord{a.Details, a.Scope, a.RuntimeWorkspaceID}, now)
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
	return a, residentChanges(a), nil
}
