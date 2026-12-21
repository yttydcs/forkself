package app

import (
	"testing"
	"time"

	"github.com/yttydcs/forkself/controller/internal/api/controlhttp"
	"github.com/yttydcs/forkself/controller/internal/control/fleet"
)

func TestInboxOfflineBatchDoesNotStarveOtherCase(t *testing.T) {
	checkBlockedInboxBatch(t, false)
}

func TestInboxFullBatchDoesNotStarveOtherCase(t *testing.T) {
	checkBlockedInboxBatch(t, true)
}

func checkBlockedInboxBatch(t *testing.T, full bool) {
	t.Helper()
	a, owner, _, base, _, project, open := setupWorkProject(t)
	live, _ := open("Available")
	target := base[len("/api/v1/machines/"):]
	if !full {
		_, target, _ = extensionNode(t, owner)
	}
	a.cancel()
	a.workers.Wait()
	ctx := t.Context()
	now := time.Now()
	exec := func(query string, args ...any) {
		t.Helper()
		_, err := a.state.Exec(ctx, query, args...)
		require(t, err)
	}
	if full {
		exec("UPDATE aib_cp_machines SET last_seen=$1,record=jsonb_set(record,'{machine,capacity}','1') WHERE id=$2", now, target)
	} else {
		exec("UPDATE aib_cp_machines SET last_seen=$1 WHERE id=$2", now.Add(-time.Minute), target)
	}
	// Both Cases are equally eligible. Put a full poll's worth of deferred
	// opens on an unavailable Node before the live Case in FIFO order.
	exec(`INSERT INTO aib_work_cases(id,project_id,title,objective,priority,max_sessions,status,created_by)
 SELECT c,project_id,'poll','check','P1',5,'active',owner_id
 FROM aib_cp_sessions CROSS JOIN unnest(ARRAY['early','later']) c WHERE id=$1`, live)
	exec(`INSERT INTO aib_cp_sessions(id,owner_id,project_id,machine_id,instance_id,harness_id,status,meta,parent_session_id,work_case_id,workspace_id)
 SELECT 'deferred_'||i,owner_id,project_id,$1,'','codex','opening',meta || '{"hibernated":true}',id,'early',workspace_id
 FROM aib_cp_sessions CROSS JOIN generate_series(1,32) i WHERE id=$2`, target, live)
	exec(`INSERT INTO aib_work_sessions(case_id,session_id)
 SELECT CASE WHEN id=$1 THEN 'later' ELSE 'early' END,id
 FROM aib_cp_sessions WHERE project_id=$2 AND (id=$1 OR parent_session_id=$1)`, live, project)
	exec(`INSERT INTO aib_cp_session_inbox(session_id,id,record)
 SELECT session_id,'task',jsonb_build_object('id','task','source','work_case','text','run','attributes',jsonb_build_object('workCaseId',case_id))
 FROM aib_work_sessions WHERE case_id IN ('early','later') ORDER BY case_id,session_id`)
	h := &controlhttp.Handler{MessageSkillsLock: func() func() { return func() {} }}
	ready := func(at time.Time) []string {
		t.Helper()
		from, through := fleet.OnlineWindow(at)
		ids, err := a.control.Sessions.ReadyInboxSessions(ctx, 32, from, through)
		require(t, err)
		return ids
	}
	for i := range 3 {
		at := now.Add(time.Duration(i) * time.Second)
		for _, id := range ready(at) {
			_, err := a.deliverInbox(ctx, h, id, at)
			require(t, err)
		}
	}
	var delivered, pending int
	require(t, a.state.QueryRow(ctx, `SELECT count(*) FILTER (WHERE session_id=$1 AND command_id IS NOT NULL),
 count(*) FILTER (WHERE session_id<>$1 AND command_id IS NULL)
 FROM aib_cp_session_inbox WHERE id='task'`, live).Scan(&delivered, &pending))
	if delivered != 1 || pending != 32 {
		t.Fatalf("live Case deliveries=%d, blocked Case pending=%d", delivered, pending)
	}
	exec("UPDATE aib_cp_machines SET last_seen=$1,record=jsonb_set(record,'{machine,capacity}','2') WHERE id=$2", now, target)
	if ids := ready(now); len(ids) != 32 {
		t.Fatalf("after capacity returned %d deferred opens eligible, want 32", len(ids))
	}
	if full {
		// The existing live session and this reported session use both slots.
		// Opening the same session is allowed to reuse its own reservation.
		exec("UPDATE aib_cp_machines SET active_sessions=ARRAY['deferred_1'] WHERE id=$1", target)
		if ids := ready(now); len(ids) != 1 || ids[0] != "deferred_1" {
			t.Fatalf("expected only the existing reservation to qualify, got %v", ids)
		}
		return
	}
	// A virtual cluster has no heartbeat of its own. Its sessions can wake
	// by requesting a new worker, even with no instance currently attached.
	exec("UPDATE aib_cp_machines SET kind='kubernetes_cluster', last_seen=NULL, instance_id='' WHERE id=$1", target)
	exec("UPDATE aib_cp_sessions SET status='idle' WHERE machine_id=$1", target)
	if ids := ready(now); len(ids) != 32 {
		t.Fatalf("virtual cluster starved %d hibernated sessions", 32-len(ids))
	}
}
