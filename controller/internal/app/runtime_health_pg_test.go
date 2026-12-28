package app

import (
	"encoding/json"
	"fmt"
	"testing"
	"time"

	"github.com/yttydcs/forkself/controller/internal/capabilities/messaging"
	"github.com/yttydcs/forkself/controller/internal/control/sessions"
	"github.com/yttydcs/forkself/controller/internal/testkit"
)

func configureRuntimeGuardians(t *testing.T, a *App, owner, project string) {
	t.Helper()
	ctx := t.Context()
	exec := func(q string, args ...any) { t.Helper(); _, err := a.state.Exec(ctx, q, args...); require(t, err) }
	for _, route := range []struct{ id, scope, uid, project, ref string }{
		{"guardian", "personal", owner, "", "self"},
		{"other", "personal", "another-user", "", "self"},
		{"project", "project", owner, project, project},
		{"global", "system", owner, "", "platform"},
		{"wild", "personal", owner, "", "self"},
		{"wild-system", "system", owner, "", "platform"},
	} {
		exec(`INSERT INTO aib_message_routes(id,scope,owner_id,project_id,name,created_at,updated_at) VALUES($1,$2,$3,$4,$1,now(),now())`, route.id, route.scope, route.uid, route.project)
		exec(`INSERT INTO aib_route_sources(id,route_id,source_kind,source_ref,event_types,created_at) VALUES($1,$1,$2,$3,CASE WHEN $1 LIKE 'wild%' THEN '{}'::text[] ELSE ARRAY['runtime.fault'] END,now())`, route.id, route.scope+"_health", route.ref)
		exec(`INSERT INTO aib_route_targets(id,route_id,target_kind,target_id,authorized_by,created_at,updated_at) VALUES($1,$1,'resident_agent',$1,$2,now(),now())`, route.id, route.uid)
	}
	exec(`INSERT INTO aib_route_targets(id,route_id,target_kind,target_id,authorized_by,created_at,updated_at) VALUES('external','guardian','channel','never',$1,now(),now())`, owner)
	a.messageStore.RefreshConsumerIndexAfterWrite(ctx)
}

func TestRuntimeGuardianAggregation(t *testing.T) {
	ctx := t.Context()
	a, _, _, _, _, _, open := setupWorkProject(t)
	original, _ := open("private title")
	a.cancel()
	a.workers.Wait()
	store := a.messageStore
	m := messagePorts{app: a, store: store}
	var owner, project string
	require(t, a.state.QueryRow(ctx, "SELECT owner_id,project_id FROM aib_cp_sessions WHERE id=$1", original).Scan(&owner, &project))
	exec := func(q string, args ...any) { t.Helper(); _, err := a.state.Exec(ctx, q, args...); require(t, err) }
	exec(`INSERT INTO aib_cp_account_bindings(id,machine_id,harness_id,owner_id,account_id,record,updated_at)
 SELECT 'binding',machine_id,harness_id,owner_id,'private-account','{}',now()-interval '1 day' FROM aib_cp_sessions WHERE id=$1`, original)
	exec(`INSERT INTO aib_cp_sessions(id,owner_id,project_id,machine_id,harness_id,instance_id,status,meta)
 SELECT 'source_'||i,'another-user',project_id,machine_id,harness_id,instance_id,'idle','{}'
 FROM aib_cp_sessions,generate_series(1,1000) i WHERE id=$1`, original)
	exec(`INSERT INTO aib_cp_commands(id,session_id,machine_id,instance_id,session_epoch,record,kind,result)
 SELECT 'failure_'||id,id,machine_id,instance_id,execution_epoch,jsonb_build_object('command',jsonb_build_object('createdAt',now())),'message','{"ok":false}'
 FROM aib_cp_sessions WHERE id LIKE 'source_%'`)
	configureRuntimeGuardians(t, a, owner, project)
	tx, err := a.state.Begin(ctx)
	require(t, err)
	defer tx.Rollback(ctx)
	now := time.Now()
	emit := func(i int, category, scope, resident string) {
		t.Helper()
		id := fmt.Sprintf("source_%d", i)
		row := sessions.MessageOutboxRow{SessionID: id, Title: "private", OwnerID: "another-user", ProjectID: project, Scope: scope, ResidentID: resident,
			Payload: json.RawMessage(fmt.Sprintf(`{"fault":{"category":%q},"faultCommand":"failure_%s"}`, category, id))}
		require(t, m.projectRuntimeFault(ctx, tx, row, messaging.OutboxItem{CreatedAt: now}))
	}
	for i := 1; i <= 1000; i++ {
		emit(i, "rate_limit", "project", "")
	}
	emit(1, "authentication", "project", "guardian")
	emit(1, "runtime", "project", "")
	emit(2, "runtime", "system", "")
	var events, deliveries, personal int
	require(t, tx.QueryRow(ctx, `SELECT (SELECT count(*) FROM aib_events WHERE event_type='runtime.fault'),count(*),
 count(*) FILTER(WHERE d.target_id='guardian' AND e.scope='personal' AND e.project_id='' AND e.subject_id='rate_limit'
 AND e.payload='{"category":"rate_limit"}' AND e.summary='runtime.fault · rate_limit')
 FROM aib_event_deliveries d JOIN aib_events e ON e.id=d.event_id WHERE e.event_type='runtime.fault'`).Scan(&events, &deliveries, &personal))
	if events != 3 || deliveries != 3 || personal != 1 {
		t.Fatalf("events %d deliveries %d owner %d", events, deliveries, personal)
	}
	// An inactive subscription no longer makes this resident a guardian.
	// Its ordinary failures must still reach the active account guardian.
	_, err = tx.Exec(ctx, `UPDATE aib_message_routes SET enabled=false WHERE id='other';
 UPDATE aib_route_targets SET enabled=false WHERE id='project';
 UPDATE aib_route_targets SET paused_auth=true WHERE id='global'`)
	require(t, err)
	emit(3, "authentication", "project", "other")
	emit(4, "quota", "project", "project")
	emit(5, "network", "project", "global")
	require(t, tx.QueryRow(ctx, `SELECT count(DISTINCT e.subject_id)
 FROM aib_event_deliveries d JOIN aib_events e ON e.id=d.event_id
 WHERE e.event_type='runtime.fault' AND d.target_id='guardian'
 AND e.subject_id IN ('authentication','quota','network')`).Scan(&personal))
	if personal != 3 {
		t.Fatalf("inactive guardian bindings suppressed ordinary failures: got %d categories, want 3", personal)
	}
}

func TestRuntimeGuardianResidentWakeTimeout(t *testing.T) {
	a, _ := serveApp(t, appTestConfig(t, testkit.Postgres(t)))
	a.cancel()
	a.workers.Wait()
	configureRuntimeGuardians(t, a, "private-owner", "private-project")
	_, err := a.state.Exec(t.Context(), `INSERT INTO aib_cp_resident_agents(id,owner_id,record) VALUES ('healer','private-owner','{"roleKind":"healer"}')`)
	require(t, err)
	m := messagePorts{app: a, store: a.messageStore}
	for _, tc := range []struct {
		name, scope, project, resident, target string
	}{
		{"personal resident", "personal", "", "worker", "guardian"},
		{"project resident", "project", "private-project", "worker", "project"},
		{"unconfigured project", "project", "unconfigured", "worker", ""},
		{"system resident", "system", "", "worker", "global"},
		{"personal guardian", "personal", "", "guardian", "global"},
		{"project guardian", "project", "private-project", "project", "global"},
		{"personal healer", "personal", "", "healer", "global"},
		{"system guardian stops", "system", "", "global", ""},
		{"not a resident", "personal", "", "", ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx := t.Context()
			tx, err := a.state.Begin(ctx)
			require(t, err)
			defer tx.Rollback(ctx)
			row := sessions.MessageOutboxRow{SessionID: "private-session", OwnerID: "private-owner", Scope: tc.scope, ProjectID: tc.project, ResidentID: tc.resident,
				Payload: json.RawMessage(`{"kind":"session.failed","fault":{"category":"resident_wake_timeout"},"details":{"reason":"private-error"}}`)}
			item := messaging.OutboxItem{CreatedAt: time.Now(), AllowedScopes: []string{"messages"}}
			for range 2 {
				require(t, m.projectRuntimeFault(ctx, tx, row, item))
			}
			var count int
			require(t, tx.QueryRow(ctx, `SELECT count(*) FROM aib_events e LEFT JOIN aib_event_deliveries d ON d.event_id=e.id
 WHERE e.event_type='runtime.fault'`).Scan(&count))
			if tc.target == "" {
				if count != 0 {
					t.Fatalf("unexpected guardian alert count %d", count)
				}
				return
			}
			var target string
			escalated := tc.target == "global" && tc.scope != "system"
			require(t, tx.QueryRow(ctx, `SELECT d.target_id FROM aib_events e JOIN aib_event_sources s ON s.id=e.source_id
 JOIN aib_event_deliveries d ON d.event_id=e.id WHERE e.event_type='runtime.fault' AND e.subject_kind='runtime'
 AND e.subject_id='resident_wake_timeout' AND e.payload='{"category":"resident_wake_timeout"}'
 AND e.summary='runtime.fault · resident_wake_timeout'
 AND CASE WHEN $1 THEN e.scope='system' AND e.project_id='' AND s.owner_id='' AND s.origin_kind='system_health'
 AND s.origin_ref='platform' AND e.allowed_scopes='{}'::text[] ELSE e.allowed_scopes=ARRAY['messages'] END`, escalated).Scan(&target))
			if count != 1 || target != tc.target {
				t.Fatalf("got %d alerts to %q, want one to %q", count, target, tc.target)
			}
		})
	}
}
