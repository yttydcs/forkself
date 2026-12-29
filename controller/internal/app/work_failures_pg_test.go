package app

import (
	"encoding/json"
	"fmt"
	"io"
	"os"
	"os/exec"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/yttydcs/forkself/controller/internal/capabilities/messaging"
	"github.com/yttydcs/forkself/controller/internal/control/sessions"
	"github.com/yttydcs/forkself/controller/internal/testkit"
)

func TestWorkFailureOwnerNotice(t *testing.T) {
	if os.Getenv("FORKSELF_TEST_NOTICE_CHILD") == "1" {
		runWorkFailurePump(t)
		return
	}
	for _, mode := range []string{
		"modern", "legacy", "workbuddy", "explicit", "explicitLateError", "recovered", "canceled", "ackFirst", "exit",
		"hold", "legacyHold", "explicitHold", "rest", "unknown", "sleepFirst", "sleepFirstHold", "sleepFirstExplicit", "sleepFirstStale", "sleepFirstCanceled",
	} {
		legacy := mode == "legacy"
		t.Run(mode, func(t *testing.T) {
			ctx := t.Context()
			dsn := testkit.Postgres(t)
			a, owner, node, base, token, project, open := setupWorkProjectWithConfig(t, appTestConfig(t, dsn))
			lead, leadToken := open("Owner")
			leadNode, leadBase, leadAuth := node, base, token
			var dev string
			cluster := mode == "workbuddy" || strings.HasPrefix(mode, "sleepFirst")
			if cluster {
				dev, node, base, token = openClusterPi(t, owner, project)
			} else {
				dev, _ = open("Artist")
			}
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
			a.messageStore.Close()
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
			rejection := `{"ok":false,"error":"429 WorkBuddy: 您的使用量已超出频率限制，将在 2026-12-22 10:33:51 UTC+8 重置，您也可以切换其他模型继续使用。 (out of its allowance: not asked again before Dec 22 02:33 UTC+0) secret"}`
			ack := func(result string) {
				node.request("POST", base+"/commands/"+msg["id"].(string)+"/result", result, token, "", 200)
			}
			events(`{"eventId":"start","type":"status","data":{"status":"running"}}`)
			switch mode {
			case "workbuddy", "recovered", "canceled", "ackFirst":
				events(`{"eventId":"retry","type":"error","text":"429 WorkBuddy: 频率限制"},{"eventId":"retry2","type":"error","text":"429 WorkBuddy: 频率限制"}`)
				if mode == "ackFirst" {
					ack(rejection)
				}
				if mode == "recovered" {
					events(`{"eventId":"ok","type":"assistant_message","text":"done"}`)
				}
				if mode == "canceled" {
					events(fmt.Sprintf(`{"eventId":"end","type":"status","data":{"status":"idle","turnInterrupted":true,"turnCommandId":%q}}`, msg["id"]))
				} else {
					events(`{"eventId":"end","type":"status","data":{"status":"idle"}}`)
				}
				if mode == "workbuddy" {
					events(`{"eventId":"late","type":"error","text":"secret"}`)
				}
			case "exit":
				events(`{"eventId":"die","type":"error","text":"Pi process exited","data":{"reason":"harness_exited"}},{"eventId":"end","type":"status","data":{"status":"interrupted","reason":"harness_exited"}}`)
			case "legacyHold", "rest", "unknown":
				events(`{"eventId":"old-idle","type":"status","data":{"status":"idle"}}`)
			case "hold":
			case "explicitHold":
				events(`{"eventId":"end","type":"status","data":{"status":"idle","turnFailed":true}}`)
			case "sleepFirst", "sleepFirstHold", "sleepFirstStale":
				events(`{"eventId":"idle","type":"status","data":{"status":"idle"}},{"eventId":"sleep","type":"status","data":{"status":"idle","hibernated":true}}`)
			case "sleepFirstCanceled":
				events(fmt.Sprintf(`{"eventId":"end","type":"status","data":{"status":"idle","turnInterrupted":true,"turnCommandId":%q}},{"eventId":"sleep","type":"status","data":{"status":"idle","hibernated":true}}`, msg["id"]))
			case "explicit", "sleepFirstExplicit":
				events(`{"eventId":"end","type":"status","data":{"status":"idle","turnFailed":true}},{"eventId":"sleep","type":"status","data":{"status":"idle","hibernated":true}}`)
			case "explicitLateError":
				events(`{"eventId":"retry","type":"error","text":"timeout"},{"eventId":"end","type":"status","data":{"status":"idle","turnFailed":true}}`)
				events(`{"eventId":"late","type":"error","text":"rate_limit_exceeded"}`)
			default:
				events(`{"eventId":"begin","type":"status","data":{"status":"running"}},
 {"eventId":"fail","type":"tool_result","data":{"status":"failed","rawOutput":"restricted command"}},
 {"eventId":"end","type":"status","data":{"status":"idle"}},
 {"eventId":"sleep","type":"status","data":{"status":"idle","hibernated":true}}`)
			}
			check := func(want int) {
				t.Helper()
				require(t, p.workNoticePump()(ctx))
				var count int
				require(t, a.state.QueryRow(ctx, `SELECT count(*) FROM aib_work_notices WHERE kind='task_turn_failed'`).Scan(&count))
				if count != want {
					t.Fatalf("got %d owner notices, want %d", count, want)
				}
			}
			if mode == "workbuddy" || mode == "recovered" || mode == "unknown" {
				var premature bool
				require(t, a.state.QueryRow(ctx, `SELECT EXISTS(SELECT FROM aib_cp_session_message_outbox WHERE session_id=$1 AND payload->>'kind' IN ('session.failed','session.turn.completed'))`, dev).Scan(&premature))
				if premature {
					t.Fatal("plain idle published an outcome before the receipt")
				}
			}
			if mode != "ackFirst" {
				check(0)
			}
			outcomes := func(wantFailed, wantCompleted int) {
				t.Helper()
				var failed, completed int
				require(t, a.state.QueryRow(ctx, `SELECT count(*) FILTER(WHERE payload->>'kind'='session.failed'),count(*) FILTER(WHERE payload->>'kind'='session.turn.completed') FROM aib_cp_session_message_outbox WHERE session_id=$1`, dev).Scan(&failed, &completed))
				if failed != wantFailed || completed != wantCompleted {
					t.Fatalf("failed %d completed %d", failed, completed)
				}
			}
			switch mode {
			case "exit":
				ack(`{"ok":false,"error":"process exited"}`)
			case "hold", "legacyHold", "explicitHold", "sleepFirstHold", "sleepFirstExplicit", "sleepFirstStale", "sleepFirstCanceled":
				const quota = `{"ok":false,"error":"quota_exhausted (rate_limit_exceeded)","accountFailure":{"kind":"quota_exhausted","code":"rate_limit_exceeded","message":"quota_exhausted (rate_limit_exceeded)"}}`
				ack(quota)
				outcomes(0, 0)
				check(0)
				if cluster {
					var waiting bool
					require(t, a.state.QueryRow(ctx, `SELECT status='idle' AND meta->>'hibernated'='true'
 AND NOT meta @> '{"session":{"accountFailureHold":true}}' FROM aib_cp_sessions WHERE id=$1`, dev).Scan(&waiting))
					if !waiting {
						t.Fatal("late ACK changed the sleeping session before the failover decision")
					}
				}
				if mode == "sleepFirstStale" {
					// A newer turn finished while the worker was deciding whether to switch.
					_, err := a.state.Exec(ctx, `INSERT INTO aib_cp_commands(id,machine_id,instance_id,session_id,session_epoch,kind,record,result)
 SELECT 'newer',machine_id,instance_id,session_id,session_epoch,'message','{}','{"ok":true}' FROM aib_cp_commands WHERE id=$1`, msg["id"])
					require(t, err)
				}
				require(t, a.reconcileAccountFailures(ctx, Config{Now: time.Now}))
				ack(quota)
				require(t, a.reconcileAccountFailures(ctx, Config{Now: time.Now}))
				var held, asleep bool
				require(t, a.state.QueryRow(ctx, `SELECT meta @> '{"session":{"accountFailureHold":true}}',
 status='idle' AND worker_machine_id IS NOT NULL AND meta->>'hibernated'='true' FROM aib_cp_sessions WHERE id=$1`, dev).Scan(&held, &asleep))
				if cluster && !asleep {
					t.Fatal("account failure woke the sleeping session")
				}
				if mode == "sleepFirstStale" || mode == "sleepFirstCanceled" {
					if held {
						t.Fatal("stale or interrupted turn paused the session")
					}
					outcomes(0, 0)
					check(0)
					return
				}
				if !held {
					t.Fatal("unrecoverable account failure did not pause the session")
				}
				outcomes(1, 0)
				var failures int
				require(t, a.state.QueryRow(ctx, `SELECT count(*) FROM aib_cp_session_usage
 WHERE session_id=$1 AND work_case_id=$2 AND kind='turn_failed'`, dev, id).Scan(&failures))
				if failures != 1 {
					t.Fatalf("got %d failed turns for assignment, want 1", failures)
				}
			case "rest", "unknown":
				if mode == "rest" {
					ack(`{"ok":true}`)
					outcomes(0, 1)
				} else {
					ack(`{"ok":false,"error":"Node restarted during command; outcome is unknown. Native history may be resumed in a new session when supported."}`)
					outcomes(0, 0)
				}
				events(`{"eventId":"sleep","type":"status","data":{"status":"idle","hibernated":true}}`)
				check(0)
				return
			case "recovered":
				ack(`{"ok":true}`)
				outcomes(0, 1)
				check(0)
				return
			case "canceled":
				ack(rejection)
				outcomes(0, 0)
				check(0)
				return
			case "workbuddy", "ackFirst", "explicit", "explicitLateError", "sleepFirst":
				ack(rejection)
				if mode == "workbuddy" {
					ack(rejection)
					events(`{"eventId":"sleep","type":"status","data":{"status":"idle","hibernated":true}}`)
				}
				if cluster {
					var asleep bool
					require(t, a.state.QueryRow(ctx, `SELECT worker_machine_id IS NOT NULL AND meta->>'hibernated'='true' FROM aib_cp_sessions WHERE id=$1`, dev).Scan(&asleep))
					if !asleep {
						t.Fatal("expected sleeping cluster session")
					}
				}
				outcomes(1, 0)
				if mode == "explicit" || mode == "explicitLateError" {
					var category string
					require(t, a.state.QueryRow(ctx, `SELECT payload#>>'{fault,category}' FROM aib_cp_session_message_outbox
 WHERE session_id=$1 AND payload->>'kind'='session.failed'`, dev).Scan(&category))
					if category != "rate_limit" {
						t.Fatalf("failure category %q, want rate_limit", category)
					}
				}
			default:
				ack(`{"ok":true}`)
				outcomes(1, 0)

			}
			if mode == "workbuddy" {
				// No in-memory information from the failed turn is available to the
				// two fresh processes racing to publish the same owner notice.
				exe, err := os.Executable()
				require(t, err)
				_, err = a.state.Exec(ctx, "CREATE TABLE test_notice_workers (pid integer PRIMARY KEY)")
				require(t, err)
				var children []*exec.Cmd
				for range 2 {
					child := exec.CommandContext(ctx, exe, "-test.run=^TestWorkFailureOwnerNotice$")
					child.Env = append(os.Environ(), "FORKSELF_TEST_NOTICE_CHILD=1")
					child.Stdin = strings.NewReader(dsn)
					child.Stdout, child.Stderr = os.Stdout, os.Stderr
					require(t, child.Start())
					children = append(children, child)
				}
				for _, child := range children {
					require(t, child.Wait())
				}
				var n int
				require(t, a.state.QueryRow(ctx, `SELECT count(*) FROM aib_work_notices WHERE kind='task_turn_failed'`).Scan(&n))
				if n != 1 {
					t.Fatal("concurrent notice count", n)
				}
			}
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
			if mode == "exit" {
				if ref.Failure.Category != "exit" {
					t.Fatal("missing harness exit")
				}
			} else if mode != "modern" && !legacy {
				if ref.Failure.Category != "rate_limit" || entry.Text != fmt.Sprintf("任务 %s 暂时无法继续，尚未提交成果（Case %s）。", task, id) || strings.Contains(string(entry.Attributes)+entry.Text, "secret") {
					t.Fatal("bad fault projection")
				}
			} else if !legacy {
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
				wake := waitNodeCommand(t, leadNode, leadBase, leadAuth, "message")
				if wake["sessionId"] != lead || wake["payload"].(map[string]any)["controllerMessage"] != true {
					t.Fatal("expected a Controller-authored wake to the original owner")
				}
			}
			var attempts int
			require(t, a.state.QueryRow(ctx, `SELECT count(*) FROM aib_cp_commands WHERE session_id=$1 AND kind='message'`, dev).Scan(&attempts))
			if attempts != 1 {
				t.Fatalf("assignment executed %d times", attempts)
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

func openClusterPi(t *testing.T, owner *client, project string) (string, *client, string, string) {
	t.Helper()
	report := strings.NewReplacer("codex-app-server", "pi-rpc", "codex", "pi", "Codex", "Pi").Replace(workerReport(owner.url, "worker-pi"))
	var workspace string
	f := newClusterFixtureWithReport(t, owner, "{}", report, func(cluster string) {
		w := owner.account("/api/v1/workspaces", fmt.Sprintf(`{"name":"Elastic","kind":"main","projectId":%q,"machineId":%q,"path":"/workspace"}`, project, cluster), 201)
		workspace = w["workspace"].(map[string]any)["id"].(string)
	})
	base := "/api/v1/machines/" + f.machine
	prep := waitNodeCommand(t, f.worker, base, f.token, "workspace_prepare")
	f.worker.request("POST", base+"/commands/"+prep["id"].(string)+"/result", fmt.Sprintf(`{"ok":true,"workspaceResult":{"id":%q,"kind":"main","path":"/workspace","repos":[]}}`, workspace), f.token, "", 200)
	id := owner.account("/api/v1/sessions", fmt.Sprintf(`{"workspaceId":%q,"projectId":%q,"machineId":%q,"harnessId":"pi","cwd":"/workspace","title":"Artist"}`, workspace, project, f.cluster), 201)["id"].(string)
	open := waitNodeCommand(t, f.worker, base, f.token, "open")
	f.worker.request("POST", base+"/commands/"+open["id"].(string)+"/result", `{"ok":true}`, f.token, "", 200)
	f.worker.request("POST", base+"/sessions/"+id+"/events", `{"events":[{"eventId":"native","type":"native_session","data":{"nativeSessionId":"fake-pi"}},{"eventId":"resume","type":"capabilities","data":{"resume":true}}]}`, f.token, "", 200)
	return id, f.worker, base, f.token
}

func runWorkFailurePump(t *testing.T) {
	t.Helper()
	raw, err := io.ReadAll(os.Stdin)
	require(t, err)
	cfg, err := pgxpool.ParseConfig(string(raw))
	require(t, err)
	if !strings.HasPrefix(cfg.ConnConfig.RuntimeParams["search_path"], "aib_test_") {
		t.Fatal("expected isolated schema")
	}
	pool, err := pgxpool.NewWithConfig(t.Context(), cfg)
	require(t, err)
	defer pool.Close()
	store, err := messaging.Open(pool, false, time.Now, messaging.Control{})
	require(t, err)
	defer store.Close()
	// Race the two publishers only after both schema migrations have released
	// their exclusive locks, just as the Controller finishes startup before work.
	_, err = pool.Exec(t.Context(), "INSERT INTO test_notice_workers VALUES ($1)", os.Getpid())
	require(t, err)
	for deadline := time.Now().Add(20 * time.Second); ; {
		var ready int
		require(t, pool.QueryRow(t.Context(), "SELECT count(*) FROM test_notice_workers").Scan(&ready))
		if ready == 2 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("only %d of 2 notice workers completed startup", ready)
		}
		time.Sleep(5 * time.Millisecond)
	}
	ports := casePorts{app: &App{state: pool, messageStore: store}, cfg: Config{Now: time.Now}}
	require(t, ports.checkWorkFailures(t.Context(), &workNoticeKey{}))
}
