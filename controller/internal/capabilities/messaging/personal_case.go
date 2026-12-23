package messaging

import (
	"context"
	"errors"
	"github.com/jackc/pgx/v5"
	"slices"

	"github.com/yttydcs/forkself/controller/internal/pgutil"
)

const personalCaseSource = "my_case_interactions"

func caseReminderEvent(kind string) bool {
	return kind == "agent.question" || kind == "session.permission.requested"
}

// A personal opt-in follows only this account's project Case interactions.
// Re-read the source on delivery: editing a route may keep its target ID.
func (s *Store) personalCaseDelivery(ctx context.Context, db pgutil.DB, r MessageRoute, sub EventSubscription, src EventSource, e PlatformEvent, item MessageInteraction) (bool, error) {
	if src.Scope != "project" || src.ProjectID == "" || src.OwnerID == "" || src.OriginKind != "session" ||
		e.SubjectKind != "session" || e.SubjectID != src.OriginRef || !caseReminderEvent(e.EventType) ||
		r.Scope != "personal" || r.ProjectID != "" || r.OwnerID != src.OwnerID || r.DeliveryClass != "interaction" ||
		sub.AuthorizedBy != src.OwnerID || sub.TargetKind != "channel" || item.WorkCaseID == "" || item.OwnerID != src.OwnerID ||
		item.ProjectID != src.ProjectID || item.Scope != src.Scope || item.SubjectKind != e.SubjectKind || item.SubjectID != e.SubjectID {
		return false, nil
	}
	bindings, err := s.LoadRouteSources(ctx, db, r.ID)
	if err != nil {
		return false, err
	}
	for _, b := range bindings {
		if b.SourceKind == personalCaseSource && b.SourceRef == "self" &&
			(len(b.EventTypes) == 0 || slices.Contains(b.EventTypes, e.EventType)) &&
			(len(b.Severities) == 0 || slices.Contains(b.Severities, e.Severity)) && MatchesEvent(b.Filter, e) {
			return true, nil
		}
	}
	return false, nil
}

// Forward the original event. No future recipient is enqueued until this
// transition commits, and each route target remains unique for that event.
func (s *Store) ForwardCaseTx(ctx context.Context, tx pgx.Tx, item MessageInteraction) error {
	if item.CaseStage != "project_coordinator" && item.CaseStage != "human" && !(item.IsHarnessQuestion() && item.CaseStage == "case_owner") {
		return invalid("Unsupported Case handoff stage.")
	}
	e, err := interactionEvent(ctx, tx, item)
	if err != nil {
		return err
	}
	if e.ID == "" || e.SubjectID != item.SubjectID || e.EventType != "agent.question" || e.ProjectID != item.ProjectID {
		return errors.New("missing original Case question event")
	}
	src, err := LoadSource(ctx, tx, e.SourceID)
	if err != nil {
		return err
	}
	if src.OwnerID != item.OwnerID || src.Scope != "project" || src.ProjectID != item.ProjectID || src.OriginRef != item.SubjectID {
		return Forbidden()
	}
	in := EventInput{InteractionID: item.ID, SubjectKind: item.SubjectKind, SubjectID: item.SubjectID, workCaseID: item.WorkCaseID, caseStage: item.CaseStage}
	batch := &pgx.Batch{}
	if err := enqueueRouteDeliveriesTx(ctx, tx, batch, src, e, in, s.now()); err != nil {
		return err
	}
	return tx.SendBatch(ctx, batch).Close()
}
