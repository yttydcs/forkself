package messaging

import (
	"context"
	"crypto/sha256"
	"fmt"

	"github.com/jackc/pgx/v5"
)

// One source per project keeps subscriptions stable across Cases. The dynamic
// targets are derived from the actual assignment in the Case transaction.
// A normal session subscription to this source must not wake that assignee twice.
func (s *Store) EmitWorkEventTx(ctx context.Context, tx pgx.Tx, project, owner string, input EventInput, recipients []string) (map[string]string, error) {
	now := s.now().UTC()
	sum := sha256.Sum256([]byte("work_case/" + project))
	id := fmt.Sprintf("evsrc_%x", sum[:16])
	_, err := tx.Exec(ctx, `INSERT INTO aib_event_sources
 (id,scope,project_id,owner_id,name,kind,origin_kind,origin_ref,emitter_mode,created_at,updated_at)
 VALUES($1,'project',$2,$3,'Case','system','work_case',$2,'lifecycle',$4,$4) ON CONFLICT(id) DO NOTHING`, id, project, owner, now)
	if err != nil {
		return nil, err
	}
	src, err := LoadSource(ctx, tx, id)
	if err != nil {
		return nil, err
	}
	if src.Kind != "system" || src.Scope != "project" || src.ProjectID != project || src.OriginKind != "work_case" || src.OriginRef != project || input.SubjectKind != "work_case" {
		return nil, Forbidden()
	}
	input.workRecipients = make(map[string]bool, len(recipients))
	for _, r := range recipients {
		input.workRecipients[r] = true
	}
	event, duplicate, err := s.EmitEventTx(ctx, tx, src, input, 0, "", now)
	if err != nil || duplicate {
		return nil, err
	}
	jobs := make(map[string]string, len(recipients))
	batch := &pgx.Batch{}
	for _, r := range recipients {
		delivery, err := newID("dlv_")
		if err != nil {
			return nil, err
		}
		jobs[r] = delivery
		batch.Queue(`INSERT INTO aib_event_deliveries(id,event_id,source_id,target_kind,target_id,lane,status,next_retry_at,created_at,updated_at)
  VALUES ($1,$2,$3,'work_notice',$4,'realtime','pending',$5,$5,$5)`, delivery, event.ID, src.ID, r, now)
	}
	if batch.Len() == 0 {
		return jobs, nil
	}
	return jobs, tx.SendBatch(ctx, batch).Close()
}
