package kernel

import (
	"context"

	"github.com/jackc/pgx/v5"
)

func (w *workChange) assignOwner(session, resident string) error {
	if err := w.exec(`UPDATE aib_work_notices SET status='superseded' WHERE case_id=$1
 AND kind IN ('owner_assigned','dependencies_ready','task_completed','task_turn_failed') AND status IN ('pending','sent')`, w.Case.ID); err != nil {
		return err
	}
	w.Case.OwnerSessionID, w.Case.OwnerResidentID = session, resident
	if w.Case.Status == "open" {
		w.Case.Status = "active"
	}
	return nil
}

// The caller holds the resident lock. Only explicit role assignments follow
// a rotation. Neither task assignments nor review identities are transferable.
func (s Collaboration) TransferResidentWorkTx(ctx context.Context, tx pgx.Tx, project, owner, resident, previous, next string) ([]string, error) {
	const bound = ` FROM aib_work_cases c WHERE c.owner_resident_id=$1 AND c.status IN ('open','active','paused')`
	if next == "" {
		var inUse bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1`+bound+`)`, resident).Scan(&inUse); err != nil {
			return nil, err
		}
		if inUse {
			return nil, conflict("Reassign or close the role's open and paused Cases before disabling or deleting it")
		}
		return nil, nil
	}
	cases, err := workRows[BoardCase](ctx, tx, lockedCaseFields+bound+` ORDER BY c.id FOR UPDATE`, resident)
	if err != nil || len(cases) == 0 {
		return nil, err
	}
	actor := Actor{UserID: owner}
	if _, err := s.authorize(ctx, tx, actor, project, []string{next}); err != nil {
		return nil, err
	}
	ids := make([]string, 0, len(cases))
	for _, c := range cases {
		if c.ProjectID != project || c.OwnerSessionID != previous {
			return nil, conflict("The Case owner changed while transferring this role")
		}
		w := workChange{ctx: ctx, tx: tx, actor: actor, publish: s.Publish, BoardDetail: BoardDetail{Case: c}}
		if err := w.join(next); err != nil {
			return nil, err
		}
		if err := w.assignOwner(next, resident); err != nil {
			return nil, err
		}
		input := WorkManage{Action: "assign_owner", ExpectedVersion: c.Version, SessionID: next, OwnerResidentID: resident, Reason: "resident_rollover"}
		if err := w.record("case.assign_owner", c.ID, input, map[string]workNotice{next: {kind: "owner_assigned", payload: input}}); err != nil {
			return nil, err
		}
		ids = append(ids, c.ID)
	}
	return ids, nil
}
