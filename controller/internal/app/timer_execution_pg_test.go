package app

import (
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/yttydcs/forkself/controller/internal/capabilities/messaging"
	"github.com/yttydcs/forkself/controller/internal/control/sessions"
)

func TestTimerExecutionModes(t *testing.T) {
	for _, mode := range []string{"isolated", "child"} {
		t.Run(mode, func(t *testing.T) {
			app, owner, node, base, token, project, open := setupWorkProject(t)
			parent, secret := open("Parent")
			body := fmt.Sprintf(`{"message":"Check today's notices","after":"1h","executionMode":%q`, mode)
			if mode == "child" {
				body += `,"context":"Look at page 12"`
			}
			body += "}"
			const key = "fd6713e9-10fe-4234-b912-89c2f5deaaa4"
			_, first := node.request("POST", timerAPI, body, secret, key, 201)
			_, again := node.request("POST", timerAPI, body, secret, key, 201)
			id := first["timer"].(map[string]any)["id"].(string)
			if again["timer"].(map[string]any)["id"] != id {
				t.Fatal("timer create replay created another task")
			}
			// An unrelated parent turn and prior approvals must not leak into this run.
			_, err := app.state.Exec(t.Context(), `UPDATE aib_cp_sessions SET status='running',work_case_id='unrelated',
 meta=jsonb_set(meta,'{session,autoApprove}','true') WHERE id=$1`, parent)
			require(t, err)
			budget := "/api/v1/projects/" + project + "/session-budget"
			if mode == "child" {
				owner.account(budget, `{"scope":"user","maxSessions":1,"foregroundReserve":0,"maxPerAccount":1}`, 200)
			}
			_, err = app.state.Exec(t.Context(), `UPDATE aib_message_timers SET next_fire_at=now()-interval '1 second' WHERE id=$1`, id)
			require(t, err)
			if mode == "child" {
				var waiting bool
				for deadline := time.Now().Add(10 * time.Second); !waiting && time.Now().Before(deadline); time.Sleep(30 * time.Millisecond) {
					require(t, app.state.QueryRow(t.Context(), `SELECT EXISTS(SELECT FROM aib_event_deliveries
 WHERE source_id='evsrc_'||$1 AND status='pending' AND next_retry_at>updated_at)`, id).Scan(&waiting))
				}
				var leaked bool
				require(t, app.state.QueryRow(t.Context(), `SELECT EXISTS(SELECT FROM aib_cp_sessions WHERE parent_session_id=$1)`, parent).Scan(&leaked))
				if !waiting || leaked {
					t.Fatalf("expected a budget wait without a half-created session (waiting=%v, leaked=%v)", waiting, leaked)
				}
				owner.account(budget, `{"scope":"user","maxSessions":3,"foregroundReserve":0,"maxPerAccount":3}`, 200)
			}
			cmd := waitNodeCommand(t, node, base, token, "open")
			child := cmd["sessionId"].(string)
			payload := cmd["payload"].(map[string]any)
			if child == parent || payload["autoApprove"] == true || payload["resumeSessionId"] != nil || payload["sessionToken"] == secret {
				t.Fatal("expected a fresh runtime without inherited approvals or thread")
			}
			node.request("POST", base+"/commands/"+cmd["id"].(string)+"/result", `{"ok":true}`, token, "", 200)
			message := waitNodeCommand(t, node, base, token, "message")
			data := message["payload"].(map[string]any)
			prompt, _ := data["text"].(string)
			if message["sessionId"] != child || data["controllerMessage"] != true || !strings.HasPrefix(prompt, "Check today's notices") || strings.Contains(prompt, "Look at page 12") != (mode == "child") {
				t.Fatalf("unexpected timed message %v", message)
			}
			if mode == "isolated" && prompt != "Check today's notices" {
				t.Fatal("isolated prompt included other context")
			}
			if mode == "isolated" {
				// Simulate another worker finishing the same delivery after its
				// lease expired. No second child or command may survive the CAS.
				var in messaging.DeliveryInput
				require(t, app.state.QueryRow(t.Context(), `SELECT id,event_id,attempts FROM aib_event_deliveries WHERE source_id=$1 AND status='succeeded'`,
					"evsrc_"+id).Scan(&in.Delivery.ID, &in.Delivery.EventID, &in.Delivery.Attempts))
				in.Source, err = messaging.LoadSource(t.Context(), app.state, "evsrc_"+id)
				require(t, err)
				in.Event, err = messaging.LoadEvent(t.Context(), app.state, in.Delivery.EventID)
				require(t, err)
				in.Subscription, err = messaging.LoadSubscription(t.Context(), app.state, "sub_"+id)
				require(t, err)
				ports := messagePorts{app: app, config: Config{Now: time.Now, PublicOrigin: app.publicOrigin}, store: app.messageStore}
				if _, _, err = ports.deliverTimer(t.Context(), in); err == nil {
					t.Fatal("stale delivery was accepted")
				}
			}
			_, current := node.request("GET", timerAPI, "", secret, "", 200)
			item := current["timers"].([]any)[0].(map[string]any)
			if item["lastSessionId"] != child || item["targetId"] != parent || item["executionMode"] != mode {
				t.Fatal(item)
			}
			var n int
			require(t, app.state.QueryRow(t.Context(), `SELECT count(*) FROM aib_cp_sessions s JOIN aib_cp_sessions p ON p.id=s.parent_session_id
 WHERE s.owner_id=p.owner_id AND s.project_id=p.project_id AND p.id=$1 AND s.work_case_id=''
 AND s.workspace_id=p.workspace_id AND s.harness_id=p.harness_id AND s.background_turn AND s.meta#>>'{session,delegationDepth}'='1'`, parent).Scan(&n))
			if n != 1 {
				t.Fatalf("expected one background session, got %d", n)
			}
			var delivered bool
			require(t, app.state.QueryRow(t.Context(), `SELECT EXISTS(SELECT FROM aib_events e JOIN aib_event_deliveries d ON d.event_id=e.id
 JOIN aib_cp_session_receipts r ON r.receipt_id=d.id AND r.entity_id=d.result_ref AND r.session_id=$1
 WHERE e.subject_id=$2 AND d.status='succeeded' AND e.summary NOT LIKE '%notices%' AND e.summary NOT LIKE '%page 12%')`, child, id).Scan(&delivered))
			if !delivered {
				t.Fatal("expected a private inbox receipt on the newly created session")
			}
		})
	}
}

func TestTimerDeliveryDuringRollover(t *testing.T) {
	app, owner, node, base, token, project, _ := setupWorkProject(t)
	machine := strings.TrimPrefix(base, "/api/v1/machines/")
	created := owner.account("/api/v1/resident-agents", fmt.Sprintf(`{"name":"Review","scope":"project","projectId":%q,"machineId":%q,"cwd":"/workspace","harnessId":"codex","openSession":true}`, project, machine), 201)
	role := created["agent"].(map[string]any)["id"].(string)
	cmd := waitNodeCommand(t, node, base, token, "open")
	node.request("POST", base+"/commands/"+cmd["id"].(string)+"/result", `{"ok":true}`, token, "", 200)
	secret := cmd["payload"].(map[string]any)["sessionToken"].(string)
	_, created = node.request("POST", timerAPI, `{"message":"one shot","after":"30m"}`, secret, "3ec70259-e56d-43f8-8d17-160398909ebe", 201)
	id := created["timer"].(map[string]any)["id"].(string)

	// Hold a real rollover uncommitted until the one-shot event is in delivery.
	ctx := t.Context()
	tx, err := app.state.Begin(ctx)
	require(t, err)
	defer tx.Rollback(ctx)
	var roll sessions.Rollover
	roll.AgentID = role
	require(t, tx.QueryRow(ctx, `SELECT a.owner_id,a.epoch,s.machine_id,s.instance_id,s.workspace_id
 FROM aib_cp_resident_agents a JOIN aib_cp_sessions s ON s.id=a.active_session_id WHERE a.id=$1`, role).
		Scan(&roll.OwnerID, &roll.ExpectedEpoch, &roll.Target.MachineID, &roll.Target.InstanceID, &roll.WorkspaceID))
	rolled, err := app.control.Sessions.RolloverTx(ctx, tx, roll, time.Now())
	require(t, err)
	_, err = app.state.Exec(ctx, `UPDATE aib_message_timers SET next_fire_at=now()-interval '1 second' WHERE id=$1`, id)
	require(t, err)
	var waiting bool
	for deadline := time.Now().Add(10 * time.Second); !waiting && time.Now().Before(deadline); time.Sleep(30 * time.Millisecond) {
		require(t, app.state.QueryRow(ctx, `SELECT EXISTS(SELECT FROM aib_event_deliveries d
 JOIN aib_message_timers t ON d.source_id='evsrc_'||t.id
 WHERE t.id=$1 AND t.status='completed' AND d.status='delivering')`, id).Scan(&waiting))
	}
	if !waiting {
		t.Fatal("one-shot event did not enter delivery during rollover")
	}
	require(t, tx.Commit(ctx))
	var delivered bool
	for deadline := time.Now().Add(10 * time.Second); !delivered && time.Now().Before(deadline); time.Sleep(30 * time.Millisecond) {
		require(t, app.state.QueryRow(ctx, `SELECT count(*)=1 FROM aib_event_deliveries d
 JOIN aib_cp_session_receipts r ON r.receipt_id=d.id AND r.entity_id=d.result_ref
 JOIN aib_message_timers t ON d.source_id='evsrc_'||t.id
 WHERE t.id=$1 AND d.status='succeeded' AND t.last_session_id=$2 AND r.session_id=$2`, id, rolled.Session.ID).Scan(&delivered))
	}
	if !delivered {
		t.Fatal("one-shot reminder was lost instead of following the current resident session")
	}
}

func TestTimerInvalidExecutionAndRestrictedParent(t *testing.T) {
	app, _, node, _, _, _, open := setupWorkProject(t)
	id, secret := open("Source")
	for i, suffix := range []string{`"executionMode":"unsupported"`, `"executionMode":"isolated","context":"private"`, `"context":"no mode"`, `"executionMode":"child"`, `"executionMode":"child","context":"` + strings.Repeat("中", 2731) + `"`} {
		node.request("POST", timerAPI, `{"after":"1h","message":"check",`+suffix+`}`, secret, fmt.Sprintf("de66684f-f159-45d2-bf23-%012d", i), 400)
	}
	_, err := app.state.Exec(t.Context(), `UPDATE aib_cp_sessions SET meta=jsonb_set(meta,'{session,delegationDepth}','4') WHERE id=$1`, id)
	require(t, err)
	node.request("POST", timerAPI, `{"after":"1h","message":"wake"}`, secret, "c3468979-f930-4352-a19d-882635cceb52", 201)
	node.request("POST", timerAPI, `{"after":"1h","message":"child","executionMode":"isolated"}`, secret, "546dd3f9-4430-4748-bd3b-55461d7d7d0a", 403)
}

func TestPersonalTimerDelivery(t *testing.T) {
	app, owner, node, base, token, project, _ := setupWorkProject(t)
	machine := strings.TrimPrefix(base, "/api/v1/machines/")
	session := owner.account("/api/v1/sessions", fmt.Sprintf(`{"machineId":%q,"harnessId":"codex","cwd":"/workspace","title":"Personal"}`, machine), 201)["id"].(string)
	cmd := waitNodeCommand(t, node, base, token, "open")
	node.request("POST", base+"/commands/"+cmd["id"].(string)+"/result", `{"ok":true}`, token, "", 200)
	secret := cmd["payload"].(map[string]any)["sessionToken"].(string)
	_, created := node.request("POST", timerAPI, `{"after":"1h","message":"private reminder"}`, secret, "6514b0c2-59c1-4292-a966-26fb82af592d", 201)
	timer := created["timer"].(map[string]any)
	if timer["projectId"] != "" || timer["targetId"] != session || timer["executionMode"] != "wake" {
		t.Fatal(timer)
	}
	id := timer["id"].(string)
	_, list := owner.request("GET", "/api/v1/my/timers", "", "", "", 200)
	if len(list["timers"].([]any)) != 1 {
		t.Fatal(list)
	}
	owner.account("/api/v1/projects/"+project+"/timers/"+id+"/pause", "{}", 404)
	owner.account("/api/v1/my/timers/"+id+"/pause", "{}", 200)
	owner.account("/api/v1/my/timers/"+id+"/resume", "{}", 200)
	_, err := app.state.Exec(t.Context(), `UPDATE aib_message_timers SET next_fire_at=now()-interval '1 second' WHERE id=$1`, id)
	require(t, err)
	msg := waitNodeCommand(t, node, base, token, "message")
	if msg["sessionId"] != session || msg["payload"].(map[string]any)["text"] != "private reminder" {
		t.Fatal(msg)
	}
}
