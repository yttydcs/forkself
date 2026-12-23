package app

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/capabilities/messaging"
	"github.com/yttydcs/forkself/controller/internal/pgutil"
	"github.com/yttydcs/forkself/controller/internal/testkit"
)

func TestConversationReplyText(t *testing.T) {
	for _, test := range []struct{ input, want string }{
		{"查看 [测试用例表](forkself://table/tbl_123) 和 [说明](ForkSelf://memory/m_099)。", "查看 测试用例表 和 说明。"},
		{"[外部](https://example.com)", "[外部](https://example.com)"},
		{"[Bearer sensitive](forkself://table/tbl_123)", "Bearer sensitive"},
	} {
		if got := conversationReplyText(test.input); got != test.want {
			t.Fatalf("got %q, want %q", got, test.want)
		}
	}
	for _, input := range []string{"![image](forkself://file/file_secret)", "forkself://table/tbl_123", "[incomplete](forkself://table/x", "[local](file:///tmp/x)"} {
		if got := conversationReplyText(input); got != input {
			t.Fatalf("unsafe or incomplete reference changed: %q", got)
		}
	}
}

func TestConversationReplyPG(t *testing.T) {
	for _, mode := range []string{"reply", "manual", "interrupted", "failed", "revoke", "disabled", "tool", "opt-out", "retry", "unsafe-label", "healthy", "issues", "partial"} {
		t.Run(mode, func(t *testing.T) {
			ctx := t.Context()
			a, owner, node, base, token, project, open := setupWorkProject(t)
			session, secret := open("Inbox")
			a.cancel()
			a.workers.Wait()
			a.messageStore.Close()
			m := messagePorts{app: a, config: Config{Now: time.Now}, store: a.messageStore}
			s, err := a.control.Sessions.Runtime(ctx, secret)
			require(t, err)
			grant := func(mode string) {
				require(t, pgutil.Transact(ctx, a.state, func(tx pgx.Tx) error {
					return saveSessionGrant(ctx, tx, s.OwnerID, grantTarget(s), "messages.reply", mode, time.Now(), nil)
				}))
			}
			grant("always")
			sent := 0
			a.messageStore.HTTP = &http.Client{Transport: testkit.RoundTripFunc(func(r *http.Request) (*http.Response, error) {
				switch r.URL.Path {
				case "/open-apis/auth/v3/tenant_access_token/internal":
					return testkit.HTTPResponse(200, `{"code":0,"tenant_access_token":"fixture-token"}`)
				case "/open-apis/im/v1/messages/om_in/reply":
					sent++
					var data map[string]string
					var content map[string]string
					if json.NewDecoder(r.Body).Decode(&data) != nil || data["receive_id"] != "" || strings.Contains(data["content"], "private") {
						t.Fatal("wrong reply destination or leaked draft")
					}
					switch mode {
					case "healthy":
						if data["msg_type"] != "post" || !strings.Contains(data["content"], "✅ 测试环境正常") || !strings.Contains(data["content"], "bold") {
							t.Error("expected a single emphasized result", data)
						}
					case "issues", "partial":
						color := map[string]string{"issues": "red", "partial": "orange"}[mode]
						if data["msg_type"] != "interactive" || !strings.Contains(data["content"], `"template":"`+color+`"`) || !strings.Contains(data["content"], "1. ") {
							t.Error("expected a status card", data)
						}
					default:
						if json.Unmarshal([]byte(data["content"]), &content) != nil || content["text"] != "final answer" {
							t.Error("wrong conversation answer")
						}
					}
				default:
					t.Error("unexpected destination")
				}
				return testkit.HTTPResponse(200, `{"code":0,"data":{"message_id":"om_reply"}}`)
			})}
			channel := owner.account("/api/v1/channels", fmt.Sprintf(`{"name":"Inbox","provider":"feishu","projectId":%q,"scope":"project","inboundEnabled":true,"outboundEnabled":true,"config":{"verificationToken":"fixture","appId":"fixture-app","appSecret":"fixture-secret"}}`, project), 201)["channel"].(map[string]any)
			src, cid := channel["eventSourceId"].(string), channel["id"].(string)
			const payload = `{"ai_builder":{"messageId":"om_in","quoteReplyTo":"om_in","replyTo":"oc_private"}}`
			exec := func(q string, args ...any) { t.Helper(); _, err := a.state.Exec(ctx, q, args...); require(t, err) }
			exec(`INSERT INTO aib_events(id,source_id,scope,project_id,dedup_key,sender,event_type,summary,payload,created_at)
 VALUES('evt_in',$1,'project',$2,'om_in','sender','im.message.receive_v1','question',$3,now())`, src, project, json.RawMessage(payload))
			exec(`INSERT INTO aib_message_routes(id,scope,project_id,owner_id,name,delivery_class,policy,created_at,updated_at)
 VALUES('route_in','project',$1,$2,'Inbox','conversation','{"autoReply":true}',now(),now())`, project, s.OwnerID)
			exec(`INSERT INTO aib_route_targets(id,route_id,target_kind,target_id,authorized_by,created_at,updated_at)
 VALUES('target_in','route_in','session',$1,$2,now(),now())`, session, s.OwnerID)
			exec(`INSERT INTO aib_event_deliveries(id,event_id,source_id,target_kind,target_id,status,next_retry_at,created_at,updated_at,ingress_app_id,ingress_ws_verified,route_id,route_target_id)
 VALUES('dlv_in','evt_in',$1,'session',$2,'succeeded',now(),now(),now(),'fixture-app',true,'route_in','target_in')`, src, session)
			in := messaging.DeliveryInput{
				Delivery:     messaging.EventDelivery{ID: "dlv_in", TargetKind: "session", TargetID: session, IngressWSVerified: true, IngressAppID: "fixture-app", RouteTargetID: "target_in"},
				Event:        messaging.PlatformEvent{ID: "evt_in", SourceID: src, Summary: "question", EventType: "im.message.receive_v1", Payload: json.RawMessage(payload)},
				Source:       messaging.EventSource{ID: src, Scope: "project", ProjectID: project, OwnerID: s.OwnerID, ChannelID: cid, Kind: "channel"},
				Subscription: messaging.EventSubscription{TargetKind: "session", TargetID: session, AuthorizedBy: s.OwnerID},
				Route:        messaging.MessageRoute{DeliveryClass: "conversation", Policy: messaging.RoutePolicy{AutoReply: mode != "opt-out"}},
			}
			envelope, _, err := m.deliver(ctx, in, func() {})
			require(t, err)
			exec(`UPDATE aib_event_deliveries SET result_ref=$1 WHERE id='dlv_in'`, envelope)
			_, err = a.control.Sessions.DeliverInbox(ctx, session, []string{envelope}, time.Now(), nil, nil)
			require(t, err)
			events := func(data string) {
				t.Helper()
				node.request("POST", base+"/sessions/"+session+"/events", `{"events":[`+data+`]}`, token, "", 200)
			}
			events(`{"eventId":"start","type":"status","data":{"status":"running"}}`)
			cmd := waitNodeCommand(t, node, base, token, "message")
			prompt := cmd["payload"].(map[string]any)["text"].(string)
			if prompt != "question" {
				t.Fatal("expected the original question in the message command")
			}
			var original string
			require(t, a.state.QueryRow(ctx, `SELECT event_json->>'text' FROM aib_cp_session_events WHERE session_id=$1 AND event_json#>>'{data,envelopeId}'=$2`, session, envelope).Scan(&original))
			if original != "question" {
				t.Fatal("the user's saved question changed")
			}
			node.request("POST", base+"/commands/"+cmd["id"].(string)+"/result", `{"ok":true}`, token, "", 200)
			_, capabilities := node.request("GET", "/api/v1/runtime/messages/capabilities", "", secret, "", 200)
			if capabilities["autoReply"] != (mode != "opt-out") {
				t.Fatal("wrong automatic reply policy")
			}
			if mode == "manual" {
				node.request("POST", "/api/v1/runtime/messages/reply", `{"content":[{"type":"text","text":"final answer"}]}`, secret, "310ffdce-f29d-4825-ab00-000000000001", 200)
			}
			end := `{"status":"idle"}`
			if mode == "interrupted" {
				end = fmt.Sprintf(`{"status":"idle","turnInterrupted":true,"turnCommandId":%q}`, cmd["id"])
			}
			if mode == "failed" {
				end = `{"status":"idle","turnFailed":true}`
			}
			final := `{"eventId":"a","type":"assistant_delta","text":"final "},{"eventId":"b","type":"assistant_delta","text":"answer"},`
			switch mode {
			case "healthy":
				final = `{"eventId":"a","type":"assistant_delta","text":"✅ 测试"},{"eventId":"b","type":"assistant_delta","text":"环境正常"},`
			case "issues":
				final = `{"eventId":"a","type":"assistant_message","text":"❌ 测试环境发现 2 个问题\n1. 登录失败\n2. 首页打不开"},`
			case "partial":
				final = `{"eventId":"a","type":"assistant_message","text":"⚠️ 测试环境未完全核实\n1. 权限不足，未检查后台"},`
			}
			if mode == "retry" {
				final = `{"eventId":"a","type":"assistant_delta","text":"final [answer](forkself://table/"},{"eventId":"b","type":"assistant_delta","text":"tbl_123)"},`
			}
			if mode == "unsafe-label" {
				final = `{"eventId":"a","type":"assistant_delta","text":"[Bearer sensitive](forkself://table/tbl_123)"},`
			}
			if mode == "tool" {
				final = ""
			}
			events(`{"eventId":"draft","type":"assistant_delta","text":"private draft"},{"eventId":"tool","type":"tool_result","text":"private output"},` + final + `{"eventId":"end","type":"status","data":` + end + `}`)
			node.request("GET", "/api/v1/runtime/messages/capabilities", "", secret, "", 403)
			if mode == "reply" {
				events(`{"eventId":"later","type":"assistant_message","text":"private later turn"}`)
			}
			require(t, m.flushSessionOutbox(ctx))
			if mode == "revoke" {
				grant("revoke")
			}
			if mode == "disabled" {
				exec(`UPDATE aib_message_routes SET enabled=false WHERE id='route_in'`)
			}
			var replay string
			if mode == "retry" {
				// Simulate a pre-upgrade format rejection, before any provider send.
				var id string
				require(t, a.state.QueryRow(ctx, `UPDATE aib_event_deliveries SET status='failed',attempts=1 WHERE target_kind='conversation_reply' RETURNING id`).Scan(&id))
				replay = "/api/v1/event-deliveries/" + id + "/replay"
				owner.account(replay, "{}", 200)
				owner.account(replay, "{}", 409)
			}
			for i := 0; i < 2; i++ {
				_, err = a.messageStore.DeliverNextEventInLane(ctx, "bulk")
				require(t, err)
			}
			var status, info string
			require(t, a.state.QueryRow(ctx, `SELECT coalesce(max(status),''),coalesce(max(last_error),'') FROM aib_event_deliveries WHERE target_kind='conversation_reply'`).Scan(&status, &info))
			if mode == "retry" {
				owner.account(replay, "{}", 409)
			}
			expected := map[string]string{"reply": "succeeded", "tool": "skipped", "revoke": "paused_auth", "disabled": "skipped", "retry": "succeeded", "unsafe-label": "failed", "healthy": "succeeded", "issues": "succeeded", "partial": "succeeded"}[mode]
			wantSends := 0
			if expected == "succeeded" || mode == "manual" {
				wantSends = 1
			}
			if status != expected || sent != wantSends {
				t.Fatalf("status %q (%s), sent %d", status, strings.TrimSpace(info), sent)
			}
		})
	}
}
