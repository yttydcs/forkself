package app

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/capabilities/messaging"
	"github.com/yttydcs/forkself/controller/internal/capabilities/resources"
	"github.com/yttydcs/forkself/controller/internal/contract"
	"github.com/yttydcs/forkself/controller/internal/pgutil"
	"github.com/yttydcs/forkself/controller/internal/testkit"
)

func TestSessionMessageReplyPG(t *testing.T) {
	for _, lost := range []bool{false, true} {
		t.Run(fmt.Sprintf("lostResponse=%t", lost), func(t *testing.T) { testSessionMessageReply(t, lost) })
	}
}

func testSessionMessageReply(t *testing.T, lost bool) {
	ctx := t.Context()
	a, owner, node, base, machineToken, project, open := setupWorkProject(t)
	session, secret := open("Inbox")
	other, _ := open("Other")
	a.cancel()
	a.workers.Wait()
	a.messageStore.Close()
	m := messagePorts{app: a, config: Config{Now: time.Now}, store: a.messageStore}
	s, err := a.control.Sessions.Runtime(ctx, secret)
	require(t, err)
	const reply = "/api/v1/runtime/messages/reply"
	const capabilities = "/api/v1/runtime/messages/capabilities"
	const key = "310ffdce-f29d-4825-ab00-000000000001"
	const otherKey = "310ffdce-f29d-4825-ab00-000000000002"
	const body = `{"eventId":"evt_in","content":[{"type":"markdown","text":"**result**"},{"type":"image","assetId":"asset_chart"},{"type":"image","name":"inline.png","contentBase64":"iVBORw0KGgo="}]}`
	node.request("POST", reply, body, secret, key, 403)
	node.request("GET", capabilities+"?eventId=evt_in", "", secret, "", 403)
	a.resources.Lock()
	err = pgutil.WithTransaction(ctx, a.state, func(ctx context.Context, tx pgx.Tx) error {
		if err := saveSessionGrant(ctx, tx, s.OwnerID, grantTarget(s), "messages.reply", "always", time.Now(), nil); err != nil {
			return err
		}
		_, err := a.resources.SaveIncomingAssets(ctx, tx, s.OwnerID, project, []resources.IncomingAsset{
			{ID: "asset_chart", SessionID: session, Name: "chart.png", Content: []byte("\x89PNG\r\n\x1a\n")},
			{ID: "asset_foreign", SessionID: other, Name: "foreign.png", Content: []byte("\x89PNG\r\n\x1a\n")},
		}, time.Now())
		return err
	})
	a.resources.Unlock()
	require(t, err)
	node.request("GET", capabilities, "", secret, "", 403)
	node.request("POST", reply, `{"content":[{"type":"text","text":"Hello"}]}`, secret, key, 403)
	var uploads, sent atomic.Int32
	a.messageStore.HTTP = &http.Client{Transport: testkit.RoundTripFunc(func(r *http.Request) (*http.Response, error) {
		switch r.URL.Path {
		case "/open-apis/auth/v3/tenant_access_token/internal":
			return testkit.HTTPResponse(200, `{"code":0,"tenant_access_token":"fixture-token"}`)
		case "/open-apis/im/v1/images":
			uploads.Add(1)
			return testkit.HTTPResponse(200, `{"code":0,"data":{"image_key":"img_upload"}}`)
		case "/open-apis/im/v1/messages/om_in/reply":
			sent.Add(1)
			var request map[string]string
			if json.NewDecoder(r.Body).Decode(&request) != nil || request["msg_type"] != "post" || strings.Count(request["content"], "img_upload") != 2 || request["receive_id"] != "" {
				t.Error("invalid outbound message")
			}
			// The provider has received the manual request, but its response is
			// not back. A competing automatic reply must see the reservation.
			err := pgutil.Transact(ctx, a.state, func(tx pgx.Tx) error {
				_, err := m.reserveSessionReply(ctx, tx, s, "evt_in", otherKey, []messaging.ContentBlock{{Type: "text", Text: "automatic"}})
				return err
			})
			var p *contract.Problem
			if !errors.As(err, &p) || p.Code != "MESSAGE_REPLY_CLAIMED" {
				t.Error("missing pending claim", err)
			}
			if lost {
				return nil, io.ErrUnexpectedEOF
			}
			return testkit.HTTPResponse(200, `{"code":0,"data":{"message_id":"om_reply"}}`)
		default:
			t.Error("unexpected outgoing request")
			return nil, io.ErrUnexpectedEOF
		}
	})}
	channel := owner.account("/api/v1/channels", fmt.Sprintf(`{"name":"Inbox","provider":"feishu","projectId":%q,"scope":"project","inboundEnabled":true,"outboundEnabled":true,"config":{"verificationToken":"fixture","appId":"fixture-app","appSecret":"fixture-secret"}}`, project), 201)["channel"].(map[string]any)
	src, cid := channel["eventSourceId"].(string), channel["id"].(string)
	const payload = `{"ai_builder":{"messageId":"om_in","quoteReplyTo":"om_in","replyTo":"oc_private"}}`
	_, err = a.state.Exec(ctx, `INSERT INTO aib_events(id,source_id,scope,project_id,dedup_key,sender,event_type,summary,payload,created_at)
 VALUES('evt_in',$1,'project',$2,'om_in','private-sender','im.message.receive_v1','question',$3,now())`, src, project, json.RawMessage(payload))
	require(t, err)
	_, err = a.state.Exec(ctx, `INSERT INTO aib_event_deliveries(id,event_id,source_id,target_kind,target_id,status,next_retry_at,created_at,updated_at,ingress_app_id,ingress_ws_verified)
 VALUES('dlv_in','evt_in',$1,'session',$2,'succeeded',now(),now(),now(),'fixture-app',true)`, src, session)
	require(t, err)
	in := messaging.DeliveryInput{
		Delivery:     messaging.EventDelivery{ID: "dlv_in", TargetKind: "session", TargetID: session, IngressWSVerified: true, IngressAppID: "fixture-app"},
		Event:        messaging.PlatformEvent{ID: "evt_in", SourceID: src, Summary: "question", EventType: "im.message.receive_v1", Payload: json.RawMessage(payload)},
		Source:       messaging.EventSource{ID: src, Scope: "project", ProjectID: project, OwnerID: s.OwnerID, ChannelID: cid, Kind: "channel"},
		Subscription: messaging.EventSubscription{TargetKind: "session", TargetID: session, AuthorizedBy: s.OwnerID},
		Route:        messaging.MessageRoute{DeliveryClass: "conversation"},
	}
	envelope, _, err := m.deliver(ctx, in, func() {})
	require(t, err)
	_, err = a.state.Exec(ctx, `UPDATE aib_event_deliveries SET result_ref=$1 WHERE id='dlv_in'`, envelope)
	require(t, err)
	_, err = a.control.Sessions.DeliverInbox(ctx, session, []string{envelope}, time.Now(), nil, nil)
	require(t, err)
	cmd := waitNodeCommand(t, node, base, machineToken, "message")
	events := base + "/sessions/" + session + "/events"
	node.request("POST", events, `{"events":[{"eventId":"begin","type":"status","data":{"status":"running"}}]}`, machineToken, "", 200)
	node.request("POST", base+"/commands/"+cmd["id"].(string)+"/result", `{"ok":true}`, machineToken, "", 200)
	_, current := node.request("GET", capabilities, "", secret, "", 200)
	if current["eventId"] != "evt_in" {
		t.Fatal("wrong current source", current)
	}
	_, capability := node.request("GET", capabilities+"?eventId=evt_in", "", secret, "", 200)
	if capability["canReply"] != true || capability["interactionVia"] != "platform" || strings.Contains(fmt.Sprint(capability), "private") {
		t.Fatal("bad capability projection", capability)
	}
	node.request("GET", capabilities+"?eventId=evt_in&eventId=evt_other", "", secret, "", 400)
	node.request("POST", reply, strings.Replace(body, "asset_chart", "asset_foreign", 1), secret, key, 403)
	node.request("POST", reply, strings.Replace(body, "evt_in", "evt_wrong", 1), secret, key, 403)
	node.request("POST", reply, strings.Replace(body, `"eventId":`, `"to":"oc_fake","eventId":`, 1), secret, key, 400)
	node.request("POST", reply, `{"eventId":"evt_in","content":[{"type":"interaction","interactionId":"intr_fake"}]}`, secret, key, 400)
	first, second := 200, 200
	if lost {
		first, second = 502, 409
	}
	implicit := strings.Replace(body, `"eventId":"evt_in",`, "", 1)
	node.request("POST", reply, implicit, secret, key, first)
	node.request("POST", reply, body, secret, key, second)
	node.request("POST", reply, body, secret, otherKey, 409)
	node.request("POST", "/api/v1/channels/"+cid+"/send", `{"replyToEventId":"evt_in","text":"legacy"}`, secret, otherKey, 409)
	_, capability = node.request("GET", capabilities+"?eventId=evt_in", "", secret, "", 200)
	if capability["canReply"] != false || uploads.Load() != 2 || sent.Load() != 1 {
		t.Fatal("duplicated send or stale capabilities", uploads.Load(), sent.Load(), capability)
	}
	node.request("POST", events, `{"events":[{"eventId":"end","type":"status","data":{"status":"idle"}}]}`, machineToken, "", 200)
	node.request("GET", capabilities, "", secret, "", 403)
	node.request("POST", reply, implicit, secret, otherKey, 403)
}
