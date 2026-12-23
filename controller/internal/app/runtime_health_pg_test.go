package app

import (
	"encoding/json"
	"fmt"
	"testing"
	"time"

	"github.com/yttydcs/forkself/controller/internal/capabilities/messaging"
	"github.com/yttydcs/forkself/controller/internal/control/sessions"
)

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
	for _, route := range []struct{ id, scope, uid, project, ref string }{
		{"guardian", "personal", owner, "", "self"}, {"other", "personal", "another-user", "", "self"}, {"project", "project", owner, project, project}, {"global", "system", owner, "", "platform"}, {"wild", "personal", owner, "", "self"}} {
		exec(`INSERT INTO aib_message_routes(id,scope,owner_id,project_id,name,created_at,updated_at) VALUES($1,$2,$3,$4,$1,now(),now())`, route.id, route.scope, route.uid, route.project)
		exec(`INSERT INTO aib_route_sources(id,route_id,source_kind,source_ref,event_types,created_at) VALUES($1,$1,$2,$3,CASE WHEN $1='wild' THEN '{}'::text[] ELSE ARRAY['runtime.fault'] END,now())`, route.id, route.scope+"_health", route.ref)
		exec(`INSERT INTO aib_route_targets(id,route_id,target_kind,target_id,authorized_by,created_at,updated_at) VALUES($1,$1,'resident_agent',$1,$2,now(),now())`, route.id, route.uid)
	}
	exec(`INSERT INTO aib_route_targets(id,route_id,target_kind,target_id,authorized_by,created_at,updated_at) VALUES('external','guardian','channel','never',$1,now(),now())`, owner)
	store.RefreshConsumerIndexAfterWrite(ctx)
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
