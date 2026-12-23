package app

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/capabilities/messaging"
	"github.com/yttydcs/forkself/controller/internal/contract"
	"github.com/yttydcs/forkself/controller/internal/control/sessions"
	"github.com/yttydcs/forkself/controller/internal/pgutil"
	"github.com/yttydcs/forkself/controller/internal/testkit"
)

func TestAppPostgresSessionConfigRoute(t *testing.T) {
	ctx := t.Context()
	a, owner := serveApp(t, appTestConfig(t, testkit.Postgres(t)))
	owner.signIn("bootstrap", "route-owner@example.test", "")
	project := owner.account("/api/v1/projects", `{"name":"Group routing"}`, 201)["id"].(string)
	channel := owner.account("/api/v1/channels", fmt.Sprintf(`{"name":"Inbox","projectId":%q,"scope":"project","provider":"feishu","inboundEnabled":true,"config":{"verificationToken":"test-hook-only"}}`, project), 201)["channel"].(map[string]any)
	sourceID := channel["eventSourceId"].(string)
	s := sessions.Session{OwnerID: channel["ownerId"].(string), ProjectID: project}
	resident := sessions.Resident{ID: "agt_routing", OwnerID: s.OwnerID, ProjectID: project, Scope: "project",
		Details: sessions.ResidentDetails{Enabled: true, Name: "Investigator"}}
	require(t, pgutil.Transact(ctx, a.state, func(tx pgx.Tx) error {
		_, _, e := a.control.Sessions.CreateResidentTx(ctx, tx, resident, time.Now())
		return e
	}))

	m := messagePorts{app: a, store: a.messageStore}
	changed := errors.New("changed preview")
	check := func(actor sessions.Session, chatID string, apply bool, approved *routePreview) (routePreview, error) {
		var out routePreview
		err := pgutil.WithTransaction(ctx, a.state, func(ctx context.Context, tx pgx.Tx) error {
			var err error
			out, err = m.sessionConfigRoute(ctx, tx, actor, sourceID, resident.ID, chatID, apply)
			if err == nil && approved != nil && *approved != out {
				return changed
			}
			return err
		})
		return out, err
	}
	count := func(want int) {
		t.Helper()
		var got int
		require(t, a.state.QueryRow(ctx, "SELECT count(*) FROM aib_route_targets WHERE target_kind='resident_agent' AND target_id=$1", resident.ID).Scan(&got))
		if got != want {
			t.Fatalf("expected %d route targets, got %d", want, got)
		}
	}
	preview, err := check(s, "oc_group", false, nil)
	require(t, err)
	data, err := json.Marshal(preview)
	require(t, err)
	if preview.ExistingRouteID != "" || preview.Provider != "feishu" || preview.SourceName != "Inbox" || strings.Contains(string(data), "test-hook-only") {
		t.Fatal("preview should show the incoming channel without any credentials")
	}
	if _, err := check(sessions.Session{OwnerID: s.OwnerID}, "oc_group", true, nil); err == nil {
		t.Fatal("personal scope was allowed to bind a project resident")
	}
	if _, err := check(s, "invalid", true, nil); err == nil {
		t.Fatal("accepted an invalid Feishu group ID")
	}
	count(0)
	owner.account("/api/v1/channels/"+preview.ChannelID, `{"name":"Changed inbox"}`, 200)
	if _, err := check(s, "oc_group", true, &preview); !errors.Is(err, changed) {
		t.Fatalf("expected stale approval to roll back, got %v", err)
	}
	count(0)
	preview, err = check(s, "oc_group", false, nil)
	require(t, err)
	results := make(chan error, 2)
	for range 2 {
		go func() {
			_, err := check(s, "oc_group", true, &preview)
			results <- err
		}()
	}
	first, second := <-results, <-results
	if first != nil {
		first, second = second, first
	}
	if first != nil || !errors.Is(second, changed) {
		t.Fatalf("expected exactly one of two concurrent approvals to commit: %v, %v", first, second)
	}
	existing, err := check(s, "oc_group", true, nil)
	require(t, err)
	if existing.ExistingRouteID == "" {
		t.Fatal("did not detect existing conversation route")
	}
	count(1)
	rt, err := a.messageStore.LoadRoute(ctx, a.state, existing.ExistingRouteID)
	require(t, err)
	if rt.DeliveryClass != "conversation" || len(rt.Targets) != 1 || rt.Targets[0].TargetKind != "resident_agent" ||
		rt.Targets[0].TargetID != resident.ID || len(rt.Sources) != 1 || rt.Sources[0].SourceRef != sourceID {
		t.Fatal("wrong route shape")
	}
	// Exercise ingress and route matching without dispatching to any real session.
	for _, tc := range []struct {
		chat, kind string
		want       int
	}{{"oc_group", "group", 1}, {"oc_elsewhere", "group", 0}, {"oc_group", "p2p", 0}} {
		in, _, err := messaging.DecodeBotEvent("feishu", []byte(fmt.Sprintf(`{"header":{"event_type":"im.message.receive_v1"},"event":{"sender":{"sender_type":"user","sender_id":{"open_id":"ou_test"}},"message":{"message_id":"om_test","chat_type":%q,"chat_id":%q,"message_type":"text","content":"{}"}}}`, tc.kind, tc.chat)))
		require(t, err)
		func() {
			tx, err := a.data.Begin(ctx)
			require(t, err)
			defer tx.Rollback(ctx)
			src, err := messaging.LoadSource(ctx, tx, sourceID)
			require(t, err)
			event, _, err := a.messageStore.EmitEventTx(ctx, tx, src, in, 0, "", time.Now())
			require(t, err)
			var deliveries int
			require(t, tx.QueryRow(ctx, "SELECT count(*) FROM aib_event_deliveries WHERE event_id=$1 AND target_id=$2", event.ID, resident.ID).Scan(&deliveries))
			if deliveries != tc.want {
				t.Errorf("%s %s created %d deliveries, want %d", tc.kind, tc.chat, deliveries, tc.want)
			}
		}()
	}
	expectConflict := func() {
		t.Helper()
		_, err := check(s, "", true, nil)
		var problem *contract.Problem
		if !errors.As(err, &problem) || problem.Status != 409 {
			t.Fatalf("must not expand a filtered or paused route to all messages, got %v", err)
		}
		count(1)
	}
	expectConflict()
	// A manually edited route may have several independent filters on one source.
	_, err = a.state.Exec(ctx, `INSERT INTO aib_route_sources (id,route_id,source_kind,source_ref,filter,created_at)
 VALUES ('src_keyword',$1,'event_source',$2,'{"keyword":"fixture"}',now()),
        ('src_group',$1,'event_source',$2,'{"fieldPath":"event.message.chat_id","equalsValue":"oc_group"}',now())`, rt.ID, sourceID)
	require(t, err)
	expectConflict()
	_, err = a.state.Exec(ctx, `UPDATE aib_route_sources SET filter='{}',event_types='{}' WHERE route_id=$1`, rt.ID)
	require(t, err)
	all, err := check(s, "", false, nil)
	require(t, err)
	if all.ExistingRouteID != rt.ID {
		t.Fatal("failed to recognize unfiltered bindings without event type restrictions")
	}
	_, err = a.state.Exec(ctx, "UPDATE aib_message_routes SET enabled=false WHERE id=$1", rt.ID)
	require(t, err)
	expectConflict()
	_, err = a.state.Exec(ctx, "UPDATE aib_cp_resident_agents SET record=record||'{\"enabled\":false}' WHERE id=$1", resident.ID)
	require(t, err)
	if _, err := check(s, "oc_group", false, nil); err == nil {
		t.Fatal("disabled residents cannot be used as route targets")
	}
}
