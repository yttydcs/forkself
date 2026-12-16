package control

import (
	"context"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/contract"
	"github.com/yttydcs/forkself/controller/internal/control/sessions"
	"github.com/yttydcs/forkself/controller/internal/pgutil"
)

// StartAutomation starts a persisted resident or case execution. The caller
// supplies the recorded owner and target of the automation, never request actor
// overrides. A project role must still permit execution when the worker runs.
func (s *Service) StartAutomation(ctx context.Context, in sessions.Start, now time.Time) (sessions.Session, error) {
	var result sessions.Session
	var changes contract.CommittedChanges
	err := pgutil.Transact(ctx, s.pool, func(tx pgx.Tx) error {
		if in.ProjectID != "" {
			var role string
			err := tx.QueryRow(ctx, `SELECT role FROM aib_cp_project_members WHERE project_id=$1 AND user_id=$2 FOR SHARE`, in.ProjectID, in.OwnerID).Scan(&role)
			if errors.Is(err, pgx.ErrNoRows) || err == nil && role == "viewer" {
				return contract.NewProblem(403, "PROJECT_READ_ONLY", "The automation owner cannot run sessions in this project.")
			}
			if err != nil {
				return err
			}
		}
		if err := authorizeSessionTarget(ctx, tx, in); err != nil {
			return err
		}
		var err error
		result, changes, err = s.Sessions.StartTx(ctx, tx, in, now)
		return err
	})
	if err == nil {
		s.publishAfter(ctx, changes)
	}
	return result, err
}

// AuthorizeDeferredOpenTx repeats the same workspace and machine checks as
// StartAutomation against the target resolved at dispatch time.
func (s *Service) AuthorizeDeferredOpenTx(ctx context.Context, tx pgx.Tx, in sessions.Start) error {
	return authorizeSessionTarget(ctx, tx, in)
}
