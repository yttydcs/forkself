package app

import (
	"testing"
	"time"

	"github.com/yttydcs/forkself/controller/internal/capabilities/messaging"
	"github.com/yttydcs/forkself/controller/internal/contract"
	"github.com/yttydcs/forkself/controller/internal/testkit"
)

func TestAppPostgresPermissionProjectionIsolatedFromSessionDecisions(t *testing.T) {
	ctx := t.Context()
	a, _ := serveApp(t, appTestConfig(t, testkit.Postgres(t)))
	tx, err := a.data.Begin(ctx)
	require(t, err)
	defer tx.Rollback(ctx)
	snapshot := messaging.OutboxSnapshot{SessionID: "ses_route", OwnerID: "user_route"}
	project := func(ref, kind, title string) {
		t.Helper()
		require(t, a.messageStore.ProjectOutboxItem(ctx, tx, snapshot, "personal", messaging.OutboxItem{
			Kind: kind, RequestID: ref, Title: title, CreatedAt: time.Now().UTC(),
			ActorUserID: snapshot.OwnerID, Via: "web", OptionID: "allow",
			Options: []contract.PermissionOption{{ID: "allow", Name: "Allow"}},
		}))
	}
	record := func(ref string) string {
		t.Helper()
		var value string
		require(t, tx.QueryRow(ctx, "SELECT to_jsonb(i)::text FROM aib_interactions i WHERE subject_id=$1 AND request_ref=$2",
			snapshot.SessionID, ref).Scan(&value))
		return value
	}
	for _, tc := range []struct{ ref, kind, event, status string }{
		{"cfg_pending", "decision", "session.configuration.requested", "open"},
		{"cfg_approved", "decision", "session.configuration.requested", "resolved"},
		{"ask_user", "agent", "agent.question", "open"},
	} {
		_, err := tx.Exec(ctx, `INSERT INTO aib_interactions
		 (id,scope,owner_id,subject_kind,subject_id,request_ref,title,details,created_at,updated_at,interaction_kind,event_type,status)
		 VALUES ($1,'personal',$2,'session',$3,$1,'Original','{"reason":"original"}',now(),now(),$4,$5,$6)`,
			tc.ref, snapshot.OwnerID, snapshot.SessionID, tc.kind, tc.event, tc.status)
		require(t, err)
		before := record(tc.ref)
		for _, kind := range []string{"permission_open", "permission_resolved", "permission_canceled"} {
			project(tc.ref, kind, "Replacement")
			if got := record(tc.ref); got != before {
				t.Fatalf("%s changed the %s interaction", kind, tc.ref)
			}
		}
	}
	for _, tc := range []struct{ ref, kind, status string }{
		{"tool_request", "permission_resolved", "resolved"},
		{"tool_canceled", "permission_canceled", "canceled"},
		{"devperm_machine", "permission_resolved", "resolved"},
	} {
		project(tc.ref, "permission_open", "First")
		project(tc.ref, "permission_open", "Updated")
		project(tc.ref, tc.kind, "")
		item, err := messaging.ScanMessageInteraction(tx.QueryRow(ctx,
			"SELECT "+messaging.InteractionFields+" FROM aib_interactions WHERE subject_id=$1 AND request_ref=$2", snapshot.SessionID, tc.ref))
		require(t, err)
		if item.Title != "Updated" || item.Status != tc.status || item.InteractionKind != "permission" {
			t.Fatalf("unexpected permission projection for %s: %+v", tc.ref, item)
		}
	}
}
