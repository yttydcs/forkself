package control

import (
	"context"
	"errors"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/api/stream"
	"github.com/yttydcs/forkself/controller/internal/contract"
	"github.com/yttydcs/forkself/controller/internal/control/sessions"
)

func (s *Service) viewer(ctx context.Context, tx pgx.Tx, actor stream.Actor) (sessions.Viewer, error) {
	c, err := s.Identity.BrowserTx(ctx, tx, actor.CredentialID, s.now())
	if err != nil {
		return sessions.Viewer{}, err
	}
	if c.UserID != actor.UserID {
		return sessions.Viewer{}, contract.NewProblem(401, "UNAUTHORIZED", "The stream credential is no longer current.")
	}
	return sessions.Viewer{UserID: c.UserID, SiteAdmin: c.SiteAdmin}, nil
}

func (s *Service) ReadEvents(ctx context.Context, actor stream.Actor, id, viewToken string, after int64, limit int) (contract.EventPage, error) {
	return s.Sessions.Events(ctx, func(ctx context.Context, tx pgx.Tx) (sessions.Viewer, error) {
		v, err := s.viewer(ctx, tx, actor)
		v.ViewToken = viewToken
		return v, err
	}, id, after, limit, s.now())
}

func (s *Service) ReadOverview(ctx context.Context, actor stream.Actor, changes contract.CommittedChanges) (stream.Overview, error) {
	var out stream.Overview
	err := pgx.BeginTxFunc(ctx, s.pool, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly}, func(tx pgx.Tx) error {
		viewer, err := s.viewer(ctx, tx, actor)
		if err != nil {
			return err
		}
		var machines []string
		for _, change := range changes {
			switch change.Kind {
			case "workspace_layout", "question", "preview_session_personal":
				if string(change.ID) == viewer.UserID {
					out.Hints = append(out.Hints, stream.Hint{Kind: change.Kind, ID: viewer.UserID, Seq: change.LastSequence})
				}
			case "work_case", "work_project", "preview_session_project":
				var ok bool
				if err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT FROM aib_cp_project_members m
					WHERE m.user_id=$1 AND m.project_id=CASE WHEN $2::text IN ('work_project','preview_session_project') THEN $3::text
					ELSE (SELECT project_id FROM aib_work_cases WHERE id=$3) END)`, viewer.UserID, change.Kind, change.ID).Scan(&ok); err != nil {
					return err
				}
				if ok {
					out.Hints = append(out.Hints, stream.Hint{Kind: change.Kind, ID: string(change.ID), Seq: change.LastSequence})
				}
			case "case", "draft":
				table := "aib_cases"
				if change.Kind == "draft" {
					table = "aib_automation_drafts"
				}
				var ok bool
				if err := tx.QueryRow(ctx, "select exists(select from "+table+" where id=$1 and ((scope='personal' and scope_id=$2) or (scope='system' and $3) or (scope='project' and exists(select from aib_cp_project_members where user_id=$2 and project_id=scope_id))))", change.ID, viewer.UserID, viewer.SiteAdmin).Scan(&ok); err != nil {
					return err
				}
				if ok {
					out.Hints = append(out.Hints, stream.Hint{Kind: change.Kind, ID: string(change.ID), Seq: change.LastSequence})
				}
			case "machine":
				machines = append(machines, string(change.ID))
			case "session":
				if out.Sessions {
					continue
				}
				err := s.Sessions.VisibleTx(ctx, tx, string(change.ID), viewer, s.now())
				if err == nil {
					out.Sessions = true
					continue
				}
				var p *contract.Problem
				if !errors.As(err, &p) || p.Status != 404 && p.Status != 403 && p.Status != 410 {
					return err
				}
			}
		}
		if len(machines) == 0 {
			return nil
		}
		return tx.QueryRow(ctx, `SELECT EXISTS(
            SELECT 1 FROM aib_cp_machines m WHERE id=ANY($1) AND owner_id=$2
            UNION ALL SELECT 1 FROM aib_cp_project_members p JOIN aib_cp_workspaces w ON w.project_id=p.project_id
                WHERE p.user_id=$2 AND w.machine_id=ANY($1) AND NOT w.deleted
            UNION ALL SELECT 1 FROM aib_cp_project_members p JOIN aib_cp_bound_locations l ON l.project_id=p.project_id
                WHERE p.user_id=$2 AND l.machine_id=ANY($1))`, machines, actor.UserID).Scan(&out.Machines)
	})
	return out, err
}
