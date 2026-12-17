package app

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/capabilities/messaging"
	"github.com/yttydcs/forkself/controller/internal/kernel"
	"github.com/yttydcs/forkself/controller/internal/pgutil"
)

type workEventRef struct {
	CaseID    string `json:"workCaseId"`
	Seq       int64  `json:"workSeq"`
	SubjectID string `json:"subjectId"`
}

func (p *casePorts) publishWorkEvent(ctx context.Context, tx pgx.Tx, change kernel.WorkEvent) error {
	if p.app.messageStore == nil {
		return nil
	}
	if change.Kind == "case.resume" || change.Kind == "case.cancel" || change.Kind == "case.finalize" {
		_, err := tx.Exec(ctx, `UPDATE aib_event_deliveries d SET next_retry_at=now()
 FROM aib_work_notices n WHERE n.case_id=$1 AND n.delivery_id=d.id AND d.status='pending' AND d.next_retry_at='infinity'`, change.CaseID)
		if err != nil {
			return err
		}
	}
	// Publish only references. Task bodies, submissions and review details require
	// an independent, current project authorization when read.
	data, err := json.Marshal(workEventRef{change.CaseID, change.Seq, change.SubjectID})
	if err != nil {
		return err
	}
	jobs, err := p.app.messageStore.EmitWorkEventTx(ctx, tx, change.ProjectID, change.CreatorID, messaging.EventInput{
		EventType: "work_case." + strings.TrimPrefix(change.Kind, "case."), SubjectKind: "work_case", SubjectID: change.CaseID,
		Summary: fmt.Sprintf("Case %s · %s", change.CaseID, change.Kind), Payload: data,
		DedupKey: fmt.Sprintf("%s/%d/%s", change.CaseID, change.Seq, change.Kind),
	}, change.Recipients)
	if err != nil {
		return err
	}
	pgutil.AfterCommit(ctx, p.app.messageStore.Signal)
	if len(jobs) == 0 {
		return nil
	}
	ids := make([]string, 0, len(jobs))
	targets := make([]string, 0, len(jobs))
	for target, id := range jobs {
		ids = append(ids, id)
		targets = append(targets, target)
	}
	tag, err := tx.Exec(ctx, `UPDATE aib_work_notices n SET delivery_id=j.id
 FROM unnest($3::text[],$4::text[]) j(id,recipient)
 WHERE n.case_id=$1 AND n.seq=$2 AND n.recipient_session_id=j.recipient AND n.delivery_id=''`, change.CaseID, change.Seq, ids, targets)
	if err == nil && int(tag.RowsAffected()) != len(jobs) {
		return errors.New("Case delivery does not match its assignment")
	}
	return err
}

func (m *messagePorts) deliverWorkNotice(ctx context.Context, in messaging.DeliveryInput) (string, bool, error) {
	var ref workEventRef
	if err := json.Unmarshal(in.Event.Payload, &ref); err != nil {
		return "", false, err
	}
	if ref.CaseID != in.Event.SubjectID || ref.Seq < 1 || in.Delivery.TargetID == "" {
		return "", false, messaging.Forbidden()
	}
	key := workNoticeKey{CaseID: ref.CaseID, Seq: ref.Seq, SessionID: in.Delivery.TargetID}
	p := &casePorts{app: m.app, cfg: m.config}
	var skipped string
	var parked bool
	err := pgutil.WithTransaction(ctx, m.app.state, func(ctx context.Context, tx pgx.Tx) error {
		var status string
		err := tx.QueryRow(ctx, `SELECT status FROM aib_work_cases WHERE id=$1 AND project_id=$2 FOR SHARE`, key.CaseID, in.Event.ProjectID).Scan(&status)
		if err != nil {
			return err
		}
		var state string
		err = tx.QueryRow(ctx, `SELECT status FROM aib_work_notices WHERE case_id=$1 AND seq=$2 AND recipient_session_id=$3 AND delivery_id=$4 FOR UPDATE`, key.CaseID, key.Seq, key.SessionID, in.Delivery.ID).Scan(&state)
		if errors.Is(err, pgx.ErrNoRows) {
			return messaging.Forbidden()
		}
		if err != nil {
			return err
		}
		if state == "sent" {
			return nil
		}
		if state != "pending" {
			skipped = "Case notification was superseded."
			return nil
		}
		if status == "paused" {
			// Park it until the resume mutation releases this job.
			_, err = tx.Exec(ctx, `UPDATE aib_event_deliveries SET status='pending',next_retry_at='infinity' WHERE id=$1 AND attempts=$2 AND status='delivering'`, in.Delivery.ID, in.Delivery.Attempts)
			parked = true
			return err
		}
		if err = p.queueWorkNotice(ctx, tx, key); err != nil {
			return err
		}
		return tx.QueryRow(ctx, `SELECT last_error FROM aib_work_notices WHERE case_id=$1 AND seq=$2 AND recipient_session_id=$3`, key.CaseID, key.Seq, key.SessionID).Scan(&skipped)
	})
	if err != nil {
		return "", false, err
	}
	if parked {
		return "", true, nil
	}
	if skipped != "" {
		return "", true, m.store.SkipEventDelivery(ctx, in.Delivery, skipped)
	}
	return workNoticeReceipt(key), false, nil
}
