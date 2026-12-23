package messaging

import (
	"errors"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
)

func TestRuntimeGuardianRoutes(t *testing.T) {
	store := Store{now: time.Now}
	a := Actor{UserID: "owner"}
	hooks := RouteHooks{SourceVisible: func(kind, id string, route MessageRoute) bool { return kind == "resident_agent" && id == route.Scope }}
	for _, tc := range []struct{ scope, project, ref string }{{"personal", "", "self"}, {"project", "p", "p"}, {"system", "", "platform"}} {
		t.Run(tc.scope, func(t *testing.T) {
			rt := MessageRoute{Scope: tc.scope, OwnerID: a.UserID, ProjectID: tc.project, DeliveryClass: "notification", Targets: []RouteTargetBinding{{TargetKind: "resident_agent", TargetID: tc.scope, AuthorizedBy: a.UserID}}}
			src := RouteSourceInput{SourceKind: tc.scope + "_health", SourceRef: tc.ref, EmitterMode: "lifecycle", EventTypes: []string{"runtime.fault"}}
			check := func(valid bool) {
				t.Helper()
				_, _, err := store.routeBindings(t.Context(), a, rt, MessageRouteInput{Sources: &[]RouteSourceInput{src}}, hooks)
				if (err == nil) != valid {
					t.Fatalf("valid=%t, got %v", valid, err)
				}
			}
			check(true)
			rt.Targets[0].TargetID = "other"
			check(false)
			rt.Targets[0].TargetKind = "channel"
			check(false)
			rt.Targets[0] = RouteTargetBinding{TargetKind: "resident_agent", TargetID: tc.scope, AuthorizedBy: a.UserID}
			src.SourceRef = "foreign"
			check(false)
			if tc.scope == "personal" {
				src.SourceRef = "self"
				rt.OwnerID = "foreign"
				check(false)
			}
		})
	}
}

func TestRuntimeGuardianReusedTargetAuthorization(t *testing.T) {
	store := Store{now: time.Now}
	hooks := RouteHooks{SourceVisible: func(kind, id string, route MessageRoute) bool { return true }}
	rt := MessageRoute{Scope: "project", OwnerID: "owner", ProjectID: "p", DeliveryClass: "notification",
		Targets: []RouteTargetBinding{{TargetKind: "resident_agent", TargetID: "guard", AuthorizedBy: "owner"}}}
	fault := RouteSourceInput{SourceKind: "project_health", SourceRef: "p", EmitterMode: "lifecycle", EventTypes: []string{"runtime.fault"}}
	ordinary := RouteSourceInput{SourceKind: "project_health", SourceRef: "p", EmitterMode: "lifecycle", EventTypes: []string{"session.failed"}}
	enabled, disabled := true, false
	for _, tc := range []struct {
		name, existing string
		edit           MessageRouteInput
	}{
		{"add", "", MessageRouteInput{Sources: &[]RouteSourceInput{fault}}},
		{"replace", "project_health", MessageRouteInput{Sources: &[]RouteSourceInput{ordinary}}},
		{"reactivate", "project_health", MessageRouteInput{Enabled: &enabled}},
		{"direct event source", "event_source", MessageRouteInput{Enabled: &enabled}},
		{"change policy", "project_health", MessageRouteInput{Policy: &RoutePolicy{}}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			route := rt
			if tc.existing != "" {
				route.Sources = []RouteSourceBinding{{SourceKind: tc.existing, EventTypes: fault.EventTypes}}
			}
			for _, actor := range []Actor{{UserID: "owner", PAT: true}, {UserID: "owner", Run: &RunOrigin{}}, {UserID: "owner", Scopes: []string{"messages"}}} {
				_, _, err := store.routeBindings(t.Context(), actor, route, tc.edit, hooks)
				var denied *apiError
				if !errors.As(err, &denied) || denied.Code != "SESSION_SUBSCRIPTION_OWNER_REQUIRED" {
					t.Fatalf("expected a session subscription authorization error, got %v", err)
				}
			}
			if _, _, err := store.routeBindings(t.Context(), Actor{UserID: "other"}, route, tc.edit, hooks); err == nil {
				t.Fatal("reused a different user's authorization")
			}
			if _, _, err := store.routeBindings(t.Context(), Actor{UserID: "owner"}, route, tc.edit, hooks); err != nil {
				t.Fatal(err)
			}
		})
	}
	pat := Actor{UserID: "owner", PAT: true}
	if _, _, err := store.routeBindings(t.Context(), pat, rt, MessageRouteInput{Sources: &[]RouteSourceInput{ordinary}}, hooks); err != nil {
		t.Fatal("ordinary subscription changed", err)
	}
	rt.Sources = []RouteSourceBinding{{SourceKind: "project_health", EventTypes: fault.EventTypes}}
	if _, _, err := store.routeBindings(t.Context(), pat, rt, MessageRouteInput{Enabled: &disabled}, hooks); err != nil {
		t.Fatal("could not pause guardian", err)
	}
}

func TestRuntimeGuardianDeliveryDedup(t *testing.T) {
	first := routeCandidate{routeID: "one", targetRowID: "target1", targetKind: "resident_agent", targetID: "guard", deliveryClass: "notification", eventTypes: []string{"runtime.fault"}}
	second := first
	second.routeID, second.targetRowID = "two", "target2"
	other := second
	other.targetID, other.targetRowID = "another", "target3"
	filtered := first
	filtered.severities = []string{"critical"}
	for _, tc := range []struct {
		name       string
		internal   bool
		candidates []routeCandidate
		want       int
	}{
		{"same resident across routes", true, []routeCandidate{first, second, other}, 2},
		{"nonmatching route does not consume recipient", true, []routeCandidate{filtered, second}, 1},
		{"ordinary event retains each binding", false, []routeCandidate{first, first, second, other}, 3},
	} {
		t.Run(tc.name, func(t *testing.T) {
			batch := &pgx.Batch{}
			event := PlatformEvent{EventType: "runtime.fault", Severity: "error"}
			if err := enqueueRouteCandidatesTx(t.Context(), nil, batch, EventSource{}, event, EventInput{runtimeFault: tc.internal}, time.Now(), tc.candidates); err != nil {
				t.Fatal(err)
			}
			if batch.Len() != tc.want {
				t.Fatalf("got %d deliveries, want %d", batch.Len(), tc.want)
			}
		})
	}
}
