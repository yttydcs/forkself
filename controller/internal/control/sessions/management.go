package sessions

import (
	"context"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/contract"
)

// A response may arrive after the originating runtime credential has rotated.
// Bind it to the same live conversation, never to a successor of its role.
func (r *Repository) LockConfigurationSessionTx(ctx context.Context, tx pgx.Tx, id, owner, project string) (Session, error) {
	s, err := readSession(ctx, tx, id, true)
	if err != nil {
		return Session{}, err
	}
	if s.OwnerID != owner || s.ProjectID != project || s.ArchivedAt != nil || terminal(s.Status) || s.Status == "closing" {
		return Session{}, conflict("SESSION_CHANGED", "This conversation is no longer available for configuration.")
	}
	return s, nil
}

// Management belongs to exactly one interactive conversation. It is neither an
// automation credential nor a property of the role that survives a rollover.
func (r *Repository) SetResidentManagementTx(ctx context.Context, tx pgx.Tx, s Session, enabled bool, now time.Time) (Session, contract.CommittedChanges, error) {
	var current Session
	var err error
	if enabled {
		current, err = r.LockResidentManagerTx(ctx, tx, s)
	} else {
		// Revocation must still be possible after the workspace or role is disabled.
		current, err = readSession(ctx, tx, s.ID, true)
	}
	if err != nil {
		return Session{}, nil, err
	}
	if current.OwnerID != s.OwnerID {
		return Session{}, nil, missing()
	}
	if current.ResidentManagement == enabled {
		return current, nil, nil
	}
	current.ResidentManagement = enabled
	if err = saveSession(ctx, tx, current, now); err != nil {
		return Session{}, nil, err
	}
	current.UpdatedAt = now
	return current, sessionChanges(current), nil
}

// Lock the assignment before the session, in the same order as a handoff.
// Callers must check the grant on the returned (locked) version for runtime use.
func (r *Repository) LockResidentManagerTx(ctx context.Context, tx pgx.Tx, source Session) (Session, error) {
	denied := contract.NewProblem(403, "RESIDENT_MANAGEMENT_DENIED", "Use an eligible session owned by a project administrator or a personal session.")
	if source.ProjectID != "" {
		var allowed bool
		err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT FROM aib_cp_project_members WHERE project_id=$1 AND user_id=$2 AND role IN ('owner','admin') FOR SHARE)`, source.ProjectID, source.OwnerID).Scan(&allowed)
		if err != nil {
			return Session{}, err
		}
		if !allowed {
			return Session{}, denied
		}
	}
	if source.ResidentID != "" {
		if _, err := tx.Exec(ctx, `SELECT id FROM aib_cp_machines WHERE id=$1 FOR SHARE`, source.MachineID); err != nil {
			return Session{}, err
		}
		var active bool
		err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT FROM aib_cp_resident_agents WHERE id=$1 AND active_session_id=$2 AND owner_id=$3 AND epoch=$4 AND record->>'enabled'='true' FOR SHARE)`, source.ResidentID, source.ID, source.OwnerID, source.ResidentEpoch).Scan(&active)
		if err != nil {
			return Session{}, err
		}
		if !active {
			return Session{}, denied
		}
	}
	current, err := lockResidentBinding(ctx, tx, source.ID, source.OwnerID, source.ProjectID)
	if err != nil {
		return Session{}, err
	}
	if current.ResidentID != source.ResidentID || current.ResidentEpoch != source.ResidentEpoch || current.ExecutionEpoch != source.ExecutionEpoch {
		return Session{}, conflict("RESIDENT_SESSION_CHANGED", "Refresh the conversation after the assignment or execution changed.")
	}
	return current, nil
}
