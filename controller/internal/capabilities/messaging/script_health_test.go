package messaging

import (
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
)

func TestScriptHealthExplicitRoutes(t *testing.T) {
	index := MessageConsumerIndex{}
	index.Add("personal", "script", "probe", "", "owner", nil)
	store := Store{now: time.Now}
	store.Consumers.Store(&index)
	observes := func(event string) bool {
		return store.HasScopedConsumer("personal", "script", "probe", "", "owner", event)
	}
	if observes("script.run.failed") || observes("script.run.timed_out") || !observes("batch.run.completed") {
		t.Fatal("legacy scope changed")
	}
	index.Add("personal", "script", "probe", "", "owner", []string{"script.run.failed"})
	if !observes("script.run.failed") || observes("script.run.timed_out") {
		t.Fatal("explicit filters did not match")
	}
	if store.HasScopedConsumer("personal", "script", "probe", "", "other", "script.run.failed") {
		t.Fatal("personal index leaked to another owner")
	}

	c := routeCandidate{routeID: "route", targetRowID: "one", targetID: "resident", targetKind: "resident_agent", eventTypes: []string{"script.run.failed"}, deliveryClass: "notification"}
	also := c
	also.routeID, also.targetRowID = "other", "two"
	wild := c
	wild.eventTypes, wild.targetKind, wild.targetRowID = nil, "channel", "legacy"
	self := c
	self.targetKind, self.targetID, self.targetRowID = "script", "probe", "recursive"
	input := EventInput{SubjectKind: "script", SubjectID: "probe", routeScriptRef: "probe"}
	batch := &pgx.Batch{}
	err := enqueueRouteCandidatesTx(t.Context(), nil, batch, EventSource{}, PlatformEvent{EventType: "script.run.failed", Severity: "error"}, input, time.Now(), []routeCandidate{c, also, wild, self})
	if err != nil || batch.Len() != 1 {
		t.Fatalf("want only one resident notification, got %d, err=%v", batch.Len(), err)
	}
}

func TestScriptHealthTargetReuse(t *testing.T) {
	store := Store{now: time.Now}
	enable := true
	for _, kind := range []string{"resident_agent", "session", "script", "table", "channel"} {
		rt := MessageRoute{DeliveryClass: "notification", Sources: []RouteSourceBinding{{SourceKind: "script", EventTypes: []string{"script.run.timed_out"}}}, Targets: []RouteTargetBinding{{TargetKind: kind, AuthorizedBy: "owner"}}}
		for _, actor := range []Actor{{UserID: "owner", PAT: true, Scopes: []string{}}, {UserID: "other"}} {
			if _, _, err := store.routeBindings(t.Context(), actor, rt, MessageRouteInput{Enabled: &enable}, RouteHooks{}); err == nil {
				t.Fatalf("reused prior %s authorization", kind)
			}
		}
	}
}
