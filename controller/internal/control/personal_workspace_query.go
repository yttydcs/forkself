package control

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/contract"
	"github.com/yttydcs/forkself/controller/internal/control/identity"
	"github.com/yttydcs/forkself/controller/internal/control/sessions"
	"github.com/yttydcs/forkself/controller/internal/pgutil"
)

func (s *Service) PersonalWorkspaceQuery(ctx context.Context, user identity.Principal, machine, kind, cwd, search string, limit int, now time.Time) (json.RawMessage, error) {
	return s.workspaceQueryAuthorized(ctx, func(ctx context.Context, tx pgx.Tx) error {
		return s.Identity.RequireTx(ctx, tx, user, "", s.now())
	}, user.UserID, machine, kind, cwd, search, limit, now)
}

func (s *Service) RuntimeWorkspaceProbe(ctx context.Context, authorize func(context.Context, pgx.Tx) error, userID, machine, cwd string, now time.Time) (json.RawMessage, error) {
	return s.workspaceQueryAuthorized(ctx, authorize, userID, machine, "workspace_probe", cwd, "", 0, now)
}

func (s *Service) workspaceQueryAuthorized(ctx context.Context, authorizeUser func(context.Context, pgx.Tx) error, userID, machine, kind, cwd, search string, limit int, now time.Time) (json.RawMessage, error) {
	switch kind {
	case "workspace_probe":
		if search != "" || limit != 0 {
			return nil, contract.NewProblem(400, "INVALID_REQUEST", "query and limit require workspace-files.")
		}
	case "workspace_files":
		if cwd == "" || !utf8.ValidString(search) || utf8.RuneCountInString(search) > 256 || strings.ContainsFunc(search, unicode.IsControl) {
			return nil, contract.NewProblem(400, "INVALID_REQUEST", "Workspace files require cwd and a bounded query.")
		}
		if limit == 0 {
			limit = 1000
		}
		limit = max(1, min(2500, limit))
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	var op sessions.Operation
	authorize := func(ctx context.Context, tx pgx.Tx) error {
		if err := authorizeUser(ctx, tx); err != nil {
			return err
		}
		var owner string
		err := tx.QueryRow(ctx, `SELECT owner_id FROM aib_cp_machines WHERE id=$1 AND NOT revoked FOR SHARE`, machine).Scan(&owner)
		if errors.Is(err, pgx.ErrNoRows) || err == nil && owner != userID {
			return contract.NewProblem(404, "NOT_FOUND", "The Node was not found.")
		}
		return err
	}
	err := pgutil.WithTransaction(ctx, s.pool, func(ctx context.Context, tx pgx.Tx) error {
		if err := authorize(ctx, tx); err != nil {
			return err
		}
		m, err := s.Fleet.Machine(ctx, userID, machine, now)
		if err != nil {
			return err
		}
		if !m.WorkspaceProbe {
			return contract.NewProblem(422, "NODE_UPDATE_REQUIRED", "Update this Node before probing workspaces.")
		}
		if !m.Online {
			return contract.NewProblem(409, "MACHINE_OFFLINE", "The Node is offline.")
		}
		payload := map[string]any{}
		if cwd != "" {
			allowed := false
			for _, root := range m.Roots {
				allowed = allowed || contract.MachinePathWithin(cwd, root, m.OS == "windows")
			}
			if !allowed {
				return contract.NewProblem(403, "ROOT_DENIED", "Choose a directory within the machine roots.")
			}
			payload["cwd"] = cwd
		}
		if kind == "workspace_files" {
			payload["query"], payload["limit"] = search, limit
		}
		target := sessions.Instance{MachineID: machine, InstanceID: m.InstanceID}
		cmd, changes, err := s.Sessions.QueueTx(ctx, tx, target, sessions.Command{Type: kind, Payload: payload}, now)
		if err != nil {
			return err
		}
		var extra contract.CommittedChanges
		op, extra, err = s.Sessions.BindOperationTx(ctx, tx, target, cmd, sessions.Operation{OwnerID: userID, Kind: kind, ExpiresAt: now.Add(10 * time.Second)}, now)
		if err != nil {
			return err
		}
		s.publishAfter(ctx, append(changes, extra...))
		return nil
	})
	if err != nil {
		return nil, err
	}
	op, err = s.WaitOperation(ctx, userID, op.ID)
	if errors.Is(err, context.DeadlineExceeded) || err == nil && op.Status == "expired" {
		return nil, contract.NewProblem(504, "WORKSPACE_TIMEOUT", "The Node did not answer in time.")
	}
	if err != nil {
		return nil, err
	}
	if err := pgutil.Transact(ctx, s.pool, func(tx pgx.Tx) error { return authorize(ctx, tx) }); err != nil {
		return nil, err
	}
	if op.Status != "succeeded" {
		return nil, contract.NewProblem(409, "WORKSPACE_COMMAND_FAILED", op.Error)
	}
	return op.Result, nil
}
