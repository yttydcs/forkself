package app

import (
	"context"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/pgutil"
)

// Project creation and startup backfill share the same transactional claim.
// A later edit, disable or deletion never starts initialization again.
func (m *messagePorts) initializeProjectMessages(ctx context.Context, projectID string) error {
	return pgutil.WithTransaction(ctx, m.app.state, func(ctx context.Context, tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `UPDATE aib_cp_projects SET case_route_initialized=true
 WHERE NOT case_route_initialized AND ($1='' OR id=$1) RETURNING id,owner_id`, projectID)
		if err != nil {
			return err
		}
		type project struct{ ID, Owner string }
		projects, err := pgx.CollectRows(rows, pgx.RowToStructByPos[project])
		if err != nil {
			return err
		}
		for _, p := range projects {
			if err := m.store.InitializeCaseRouteTx(ctx, tx, p.ID, p.Owner); err != nil {
				return err
			}
		}
		if len(projects) > 0 {
			pgutil.AfterCommit(ctx, func() { m.store.RefreshConsumerIndexAfterWrite(ctx) })
		}
		return nil
	})
}
