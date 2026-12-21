package sessions

import (
	"context"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/contract"
	"github.com/yttydcs/forkself/controller/internal/pgutil"
)

func (r *Repository) RequestDeviceApproval(ctx context.Context, secret, title string, details map[string]any, expires, now time.Time) (string, contract.CommittedChanges, error) {
	id := newID("devperm_")
	var out contract.CommittedChanges
	err := pgutil.Transact(ctx, r.pool, func(tx pgx.Tx) error {
		source, err := r.RuntimeTx(ctx, tx, secret, true)
		if err != nil {
			return err
		}
		s, err := readSession(ctx, tx, source.ID, true)
		if err != nil {
			return err
		}
		if s.ExecutionEpoch != source.ExecutionEpoch {
			return staleACK()
		}
		// Overlapping approvals from an idle session must return to idle
		// whichever request is answered last.
		previous := s.Status
		if previous == "waiting_permission" && !s.turnStarted {
			var wasIdle bool
			err = tx.QueryRow(ctx, `SELECT EXISTS(SELECT FROM aib_cp_device_approvals
				WHERE session_id=$1 AND epoch=$2 AND status='pending' AND previous_status='idle')`, s.ID, s.ExecutionEpoch).Scan(&wasIdle)
			if err != nil {
				return err
			}
			if wasIdle {
				previous = "idle"
			}
		}
		_, err = tx.Exec(ctx, `INSERT INTO aib_cp_device_approvals(id,session_id,epoch,previous_status,status,expires_at)
			VALUES($1,$2,$3,$4,'pending',$5)`, id, s.ID, s.ExecutionEpoch, previous, expires)
		if err != nil {
			return err
		}
		batch, err := prepareEvents(Ingest{Events: []contract.IncomingEvent{{EventID: newID("event_"), Type: "permission_request", Data: map[string]any{
			"requestId": id, "title": title, "details": details, "options": []any{
				map[string]any{"id": "allow", "name": "允许本次", "kind": "allow_once"},
				map[string]any{"id": "deny", "name": "拒绝", "kind": "reject_once"},
			},
		}}}})
		if err != nil {
			return err
		}
		change, err := appendTx(ctx, tx, &s, batch, nil, now)
		out = change.Changes
		return err
	})
	return id, out, err
}

func (r *Repository) DeviceApproval(ctx context.Context, session, id string, now time.Time) (string, error) {
	var status string
	err := r.pool.QueryRow(ctx, `SELECT CASE WHEN d.epoch=s.execution_epoch AND d.expires_at>$3
		AND s.archived_at IS NULL AND s.status IN('idle','running','waiting_permission','opening')
		THEN d.status ELSE 'deny' END FROM aib_cp_device_approvals d JOIN aib_cp_sessions s ON s.id=d.session_id
		WHERE d.id=$1 AND s.id=$2`, id, session, now).Scan(&status)
	if errors.Is(err, pgx.ErrNoRows) {
		return "deny", nil
	}
	return status, err
}

// Recover requests left behind when the Controller exited before the HTTP
// handler could run its deferred denial. A late human response or another
// cleanup is serialized by ResolveDeviceApproval on the current session.
func (r *Repository) ExpireDeviceApprovals(ctx context.Context, now time.Time) (contract.CommittedChanges, error) {
	type expiredApproval struct{ Owner, Session, ID string }
	rows, err := r.pool.Query(ctx, `SELECT s.owner_id,d.session_id,d.id
		FROM aib_cp_session_permissions p
		JOIN aib_cp_device_approvals d ON d.id=p.request_id AND d.session_id=p.session_id
		JOIN aib_cp_sessions s ON s.id=d.session_id AND s.execution_epoch=d.epoch
		WHERE d.status='pending' AND d.expires_at<=$1 AND s.archived_at IS NULL
			AND s.status IN ('opening','idle','running','waiting_permission')
		ORDER BY d.expires_at,d.id LIMIT 64`, now)
	if err != nil {
		return nil, err
	}
	pending, err := pgx.CollectRows(rows, pgx.RowToStructByPos[expiredApproval])
	if err != nil {
		return nil, err
	}
	var changes contract.CommittedChanges
	var failures error
	for _, a := range pending {
		committed, err := r.ResolveDeviceApproval(ctx, a.Owner, a.Session, a.ID, "deny", true, now)
		if err != nil {
			failures = errors.Join(failures, err)
			continue
		}
		changes = append(changes, committed...)
	}
	return changes, failures
}

func (r *Repository) ResolveDeviceApproval(ctx context.Context, owner, session, id, option string, expired bool, now time.Time) (contract.CommittedChanges, error) {
	if option != "allow" && option != "deny" {
		return nil, invalid("Choose allow or deny.")
	}
	var out contract.CommittedChanges
	err := pgutil.Transact(ctx, r.pool, func(tx pgx.Tx) error {
		s, err := readSession(ctx, tx, session, true)
		if err != nil {
			return err
		}
		if owner != s.OwnerID {
			return missing()
		}
		q := `UPDATE aib_cp_device_approvals SET status=$4 WHERE id=$1 AND session_id=$2 AND epoch=$3 AND status='pending'
			AND (expires_at>$5 OR $6 AND $4='deny') RETURNING previous_status`
		var previous string
		err = tx.QueryRow(ctx, q, id, s.ID, s.ExecutionEpoch, option, now, expired).Scan(&previous)
		if errors.Is(err, pgx.ErrNoRows) {
			if expired {
				return nil
			}
			return conflict("PERMISSION_NOT_PENDING", "The device operation is no longer awaiting approval.")
		}
		if err != nil {
			return err
		}
		restoreIdle := previous == "idle" && !s.turnStarted
		if option == "allow" && !restoreIdle {
			if err := admitTurn(ctx, tx, Command{SessionID: s.ID, continuation: true}); err != nil {
				return err
			}
		}
		batch, err := prepareEvents(Ingest{Events: []contract.IncomingEvent{{EventID: newID("event_"), Type: "permission_resolved", Data: map[string]any{"requestId": id, "optionId": option}}}})
		if err != nil {
			return err
		}
		change, err := appendTx(ctx, tx, &s, batch, nil, now)
		if err != nil {
			return err
		}
		if restoreIdle && s.Status == "running" {
			s.Status = "idle"
			if err := saveSession(ctx, tx, s, now); err != nil {
				return err
			}
		}
		out = append(change.Changes, contract.Change{Kind: "device_approval", ID: contract.EntityID(id)})
		return nil
	})
	return out, err
}
