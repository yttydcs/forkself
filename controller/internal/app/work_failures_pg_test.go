package app

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/yttydcs/forkself/controller/internal/control/sessions"
)

func TestWorkFailureOwnerNotice(t *testing.T) {
	for _, legacy := range []bool{false, true} {
		t.Run(fmt.Sprintf("legacy=%v", legacy), func(t *testing.T) {
			ctx := t.Context()
			a, _, node, base, token, _, open := setupWorkProject(t)
			lead, leadToken := open("Owner")
			dev, _ := open("Artist")
			const prefix = "/api/v1/runtime/work-cases"
			_, created := node.request("POST", prefix, `{"title":"Launch","objective":"Deliver assets","maxSessions":1}`, leadToken, "7db76a7f-64ce-472a-a6bc-098ab62a50f1", 201)
			id := created["case"].(map[string]any)["id"].(string)
			_, assigned := node.request("POST", prefix+"/"+id+"/tasks", fmt.Sprintf(`{"title":"Art","assigneeSessionId":%q}`, dev), leadToken, "7db76a7f-64ce-472a-a6bc-098ab62a50f2", 200)
			task := assigned["tasks"].([]any)[0].(map[string]any)["id"].(string)
			p := &casePorts{app: a, cfg: Config{Now: time.Now}}
			require(t, p.deliverWorkNotices(ctx))
			msg := waitNodeCommand(t, node, base, token, "message")
			if msg["sessionId"] != dev {
				t.Fatal("wrong assignee")
			}
			// Drive the real delivery worker manually, including a fresh worker after restart.
			a.cancel()
			a.workers.Wait()
			if legacy {
				_, err := a.state.Exec(ctx, `UPDATE aib_cp_session_events SET event_json=event_json-'data' WHERE session_id=$1 AND event_json->>'type'='user_message'`, dev)
				require(t, err)
				_, err = a.state.Exec(ctx, `UPDATE aib_cp_commands SET record=record#-'{command,payload,controllerMessage}' WHERE id=$1`, msg["id"])
				require(t, err)
			}
			events := func(body string) {
				t.Helper()
				node.request("POST", base+"/sessions/"+dev+"/events", `{"events":[`+body+`]}`, token, "", 200)
			}
			events(`{"eventId":"begin","type":"status","data":{"status":"running"}},
 {"eventId":"fail","type":"tool_result","data":{"status":"failed","rawOutput":"restricted command"}},
 {"eventId":"end","type":"status","data":{"status":"idle"}},
 {"eventId":"sleep","type":"status","data":{"status":"idle","hibernated":true}}`)
			check := func(want int) {
				t.Helper()
				require(t, p.workNoticePump()(ctx))
				var count int
				require(t, a.state.QueryRow(ctx, `SELECT count(*) FROM aib_work_notices WHERE kind='task_turn_failed'`).Scan(&count))
				if count != want {
					t.Fatalf("got %d owner notices, want %d", count, want)
				}
			}
			check(0)
			node.request("POST", base+"/commands/"+msg["id"].(string)+"/result", `{"ok":true}`, token, "", 200)
			check(1)
			check(1)
			// The Case pump publishes a durable event. Its consumer can be
			// processing a previous job when the pump returns.
			var inbox []sessions.InboxEntry
			for deadline := time.Now().Add(5 * time.Second); time.Now().Before(deadline); {
				_, err := a.messageStore.DeliverNextEvent(ctx)
				require(t, err)
				inbox, err = a.control.Sessions.Inbox(ctx, lead, 5)
				require(t, err)
				if len(inbox) > 0 {
					break
				}
				time.Sleep(10 * time.Millisecond)
			}
			if len(inbox) != 1 || inbox[0].Source != "work_case" || !strings.Contains(inbox[0].Text, task) || strings.Contains(inbox[0].Text, "restricted command") {
				t.Fatal("expected one system pointer to the failed task")
			}
			entry := inbox[0]
			var ref workInteractionRef
			require(t, json.Unmarshal(entry.Attributes, &ref))
			if ref.CaseID != id || ref.NoticeKind != "task_turn_failed" || ref.Failure == nil || ref.Failure.Assignee != dev {
				t.Fatal("missing assignment identity")
			}
			if !legacy {
				testWorkFailureGuards(t, a, lead, entry, dev)
			} else {
				// A newer turn during a budget wait makes the already queued hint obsolete.
				events(`{"eventId":"next","type":"user_message","text":"Continued"}`)
			}
			_, err := a.control.Sessions.DeliverInbox(ctx, lead, []string{entry.ID}, time.Now(), nil, currentWorkReminder)
			require(t, err)
			check(1)
			var notices, messages, interactions int
			require(t, a.state.QueryRow(ctx, `SELECT
 (SELECT count(*) FROM aib_cp_session_events WHERE session_id=$1 AND event_json#>>'{data,source}'='work_case'
 AND event_json#>>'{data,workCaseId}'=$2 AND event_json#>>'{data,envelopeId}'=$3),
 (SELECT count(*) FROM aib_cp_commands WHERE kind='message' AND result IS NULL),
 (SELECT count(*) FROM aib_interactions)`, lead, id, entry.ID).Scan(&notices, &messages, &interactions))
			if legacy {
				if notices != 0 || messages != 0 {
					t.Fatal("continued turn still woke the owner")
				}
			} else {
				if notices != 1 || messages != 1 || interactions != 0 {
					t.Fatal("expected exactly one Case message and no interaction")
				}
				wake := waitNodeCommand(t, node, base, token, "message")
				if wake["sessionId"] != lead || wake["payload"].(map[string]any)["controllerMessage"] != true {
					t.Fatal("expected a Controller-authored wake to the original owner")
				}
			}
			var state string
			var version int
			require(t, a.state.QueryRow(ctx, `SELECT t.state,c.version FROM aib_work_tasks t JOIN aib_work_cases c ON c.id=t.case_id WHERE t.id=$1`, task).Scan(&state, &version))
			if state != "working" || float64(version) != assigned["case"].(map[string]any)["version"] {
				t.Fatal("notice changed business state")
			}
		})
	}
}

func testWorkFailureGuards(t *testing.T, a *App, lead string, entry sessions.InboxEntry, dev string) {
	t.Helper()
	for _, test := range []struct{ name, query string }{
		{"normal result", `UPDATE aib_cp_session_events SET event_json=jsonb_set(event_json,'{data,status}','"completed"') WHERE session_id=$1 AND event_id='fail'`},
		{"user canceled", `UPDATE aib_cp_session_events SET event_json=jsonb_set(event_json,'{data,turnOutcome}','"canceled"') WHERE session_id=$1 AND event_id='end'`},
		{"machine interrupted", `UPDATE aib_cp_session_events SET event_json=jsonb_set(event_json,'{data,turnOutcome}','"interrupted"') WHERE session_id=$1 AND event_id='end'`},
		{"pending permission", `INSERT INTO aib_cp_session_permissions(session_id,request_id,record) VALUES($1,'pending','{}')`},
		{"waiting for a decision", `INSERT INTO aib_interactions(id,scope,owner_id,subject_kind,subject_id,request_ref,title,created_at,updated_at,interaction_kind)
 VALUES('ask','project','sender','session',$1,'pending','Decision',now(),now(),'agent')`},
		{"paused", `UPDATE aib_work_cases SET status='paused' WHERE id=(SELECT work_case_id FROM aib_cp_sessions WHERE id=$1)`},
		{"submitted", `UPDATE aib_work_tasks SET state='done' WHERE assignee_session_id=$1`},
		{"reassigned", `UPDATE aib_work_notices SET status='superseded' WHERE recipient_session_id=$1`},
		{"different owner", `UPDATE aib_work_cases SET owner_session_id=$1`},
		{"different case", `UPDATE aib_cp_sessions SET work_case_id='' WHERE id=$1`},
		{"failed command", `UPDATE aib_cp_commands SET result='{"ok":false}' WHERE session_id=$1 AND kind='message'`},
		{"pending message", `INSERT INTO aib_cp_session_inbox(session_id,id,record) VALUES($1,'next','{}')`},
		{"explicit interrupt", `INSERT INTO aib_cp_commands(id,session_id,kind,record,session_epoch,result)
 SELECT 'stop',id,'interrupt','{}',execution_epoch,'{"ok":true}' FROM aib_cp_sessions WHERE id=$1`},
		{"follow-up", `UPDATE aib_cp_session_events SET event_json='{"type":"assistant_message","text":"Waiting for results."}' WHERE session_id=$1 AND event_id='end'`},
		{"wrong receipt", `UPDATE aib_cp_session_receipts SET entity_id='unrelated' WHERE session_id=$1 AND kind='inbox'`},
	} {
		t.Run(test.name, func(t *testing.T) {
			ctx := t.Context()
			tx, err := a.state.Begin(ctx)
			require(t, err)
			defer tx.Rollback(ctx)
			tag, err := tx.Exec(ctx, test.query, dev)
			require(t, err)
			if tag.RowsAffected() != 1 {
				t.Fatal("expected one modified fixture row")
			}
			ok, err := currentWorkReminder(ctx, tx, sessions.Session{ID: lead}, entry, time.Now())
			require(t, err)
			if ok {
				t.Fatal("stale or blocked failure passed dispatch validation")
			}
		})
	}
}
