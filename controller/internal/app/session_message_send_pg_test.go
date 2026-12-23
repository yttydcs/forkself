package app

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/control/sessions"
	"github.com/yttydcs/forkself/controller/internal/pgutil"
)

func TestSessionMessageSendPG(t *testing.T) {
	ctx := t.Context()
	a, owner, node, _, _, project, open := setupWorkProject(t)
	session, token := open("Reply")
	_, other := open("Send")
	a.cancel()
	a.workers.Wait()
	a.messageStore.Close()
	var responses, sends atomic.Int32
	a.messageStore.HTTP = &http.Client{Transport: quotaTransport(func(r *http.Request) (*http.Response, error) {
		response := `{"code":0,"data":{"message_id":"om_sent"}}`
		var data map[string]any
		if err := json.NewDecoder(r.Body).Decode(&data); err != nil {
			t.Error(err)
		}
		switch r.URL.Path {
		case "/open-apis/auth/v3/tenant_access_token/internal":
			response = `{"code":0,"tenant_access_token":"private-token"}`
		case "/open-apis/im/v1/messages/om_original/reply":
			if data["receive_id"] != nil || data["msg_type"] != "text" {
				t.Error("unexpected reply payload")
			}
			responses.Add(1)
		case "/open-apis/im/v1/messages":
			if data["receive_id"] != "oc_other" {
				t.Error("incorrect recipient")
			}
			sends.Add(1)
			if strings.Contains(fmt.Sprint(data["content"]), "simulate-failure") {
				response = `{"code":230027,"msg":"private-provider-error"}`
			}
		default:
			t.Errorf("unexpected provider call %s", r.URL.Path)
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(response))}, nil
	})}
	newChannel := func(scope string) map[string]any {
		t.Helper()
		return owner.account("/api/v1/channels", fmt.Sprintf(`{"name":"Inbox","provider":"feishu",%s,"inboundEnabled":true,"outboundEnabled":true,"config":{"verificationToken":"private-verification","appId":"private-app","appSecret":"private-secret"}}`, scope), 201)["channel"].(map[string]any)
	}
	channel := newChannel(fmt.Sprintf(`"scope":"project","projectId":%q`, project))
	personal := newChannel(`"scope":"personal"`)
	cid, src := channel["id"].(string), channel["eventSourceId"].(string)
	path := "/api/v1/channels/" + cid + "/send"
	const list = "/api/v1/event-deliveries?replyable=true&limit=10"
	const reply = `{"replyToEventId":"evt_original","text":"Thanks"}`
	const direct = `{"to":"oc_other","text":"Hi"}`
	const key = "88a72fc2-dcd3-4d17-8d32-d33d0972baaa"
	node.request("GET", list, "", token, "", 403)
	node.request("POST", path, reply, token, key, 403)
	node.request("POST", path, direct, other, key, 403)
	grant := func(secret, capability, mode string) {
		t.Helper()
		require(t, pgutil.Transact(ctx, a.state, func(tx pgx.Tx) error {
			s, err := a.control.Sessions.RuntimeTx(ctx, tx, secret, true)
			if err != nil {
				return err
			}
			return saveSessionGrant(ctx, tx, s.OwnerID, grantTarget(s), capability, mode, time.Now(), nil)
		}))
	}
	grant(token, "messages.reply", "always")
	grant(other, "messages.send", "always")
	node.request("GET", "/api/v1/event-deliveries", "", token, "", 403)
	node.request("GET", list, "", other, "", 403)
	node.request("GET", list+"&scope=system", "", token, "", 400)
	node.request("POST", path, reply, other, key, 403)
	node.request("POST", path, direct, token, key, 403)
	node.request("POST", path, reply, token, key, 403)
	node.request("POST", path, direct, other, "", 400)
	node.request("POST", "/api/v1/channels/"+personal["id"].(string)+"/send", direct, other, key, 403)
	node.request("POST", path, `{"to":" reply:om_original","text":"bad"}`, other, key, 400)
	node.request("POST", path, `{"to":"oc_other","payload":{"msg_type":"interactive","card":{"elements":[{"tag":"action","actions":[{"tag":"button","value":{"interactionId":"fake"}}]}]}}}`, other, key, 400)
	node.request("POST", path, `{"to":"oc_other","payload":{"msg_type":"file","content":{"file_key":"foreign"}}}`, other, key, 400)
	for _, bad := range []string{`"payload":{"msg_type":"interactive"}`, `"to":"oc_other"`, `"sessionId":"session_other"`, `"subject":"x"`, `"interactionId":"ix_demo"`} {
		node.request("POST", path, strings.TrimSuffix(reply, "}")+","+bad+"}", token, key, 400)
	}
	exec := func(query string, args ...any) {
		t.Helper()
		_, err := a.state.Exec(ctx, query, args...)
		require(t, err)
	}
	exec(`INSERT INTO aib_events(id,source_id,scope,project_id,dedup_key,sender,event_type,summary,payload,created_at)
 VALUES('evt_original',$1,'project',$2,'om_original','private-sender','im.message.receive_v1','private-summary',
 '{"ai_builder":{"messageId":"om_original","quoteReplyTo":"om_original","replyTo":"oc_private"}}',now())`, src, project)
	exec(`INSERT INTO aib_event_deliveries(id,event_id,source_id,target_kind,target_id,status,next_retry_at,created_at,updated_at,ingress_app_id,ingress_ws_verified)
 VALUES('dlv_in','evt_original',$1,'session',$2,'succeeded',now(),now(),now(),'private-app',true)`, src, session)
	var envelope string
	require(t, pgutil.Transact(ctx, a.state, func(tx pgx.Tx) error {
		item, _, err := a.control.Sessions.EnqueueInboxTx(ctx, tx, session, "dlv_in", sessions.InboxEntry{Kind: "message", Text: "private-summary", Source: "messaging", Conversation: true, Attributes: json.RawMessage(`{"id":"evt_original"}`)}, time.Now())
		envelope = item.ID
		return err
	}))
	exec(`UPDATE aib_event_deliveries SET result_ref=$1 WHERE id='dlv_in'`, envelope)
	node.request("POST", path, reply, token, key, 403)
	_, err := a.control.Sessions.DeliverInbox(ctx, session, []string{envelope}, time.Now(), nil, nil)
	require(t, err)
	_, items := node.request("GET", list, "", token, "", 200)
	if rows := items["deliveries"].([]any); len(rows) != 1 || rows[0].(map[string]any)["channelId"] != cid || rows[0].(map[string]any)["eventId"] != "evt_original" || strings.Contains(fmt.Sprint(items), "private") || strings.Contains(fmt.Sprint(items), "om_original") {
		t.Fatal("wrong or sensitive reply metadata", items)
	}
	grant(other, "messages.reply", "always")
	node.request("POST", path, reply, other, key, 403)
	exec(`UPDATE aib_event_deliveries SET ingress_ws_verified=false WHERE id='dlv_in'`)
	node.request("POST", path, reply, token, key, 403)
	exec(`UPDATE aib_event_deliveries SET ingress_ws_verified=true,ingress_app_id='different' WHERE id='dlv_in'`)
	node.request("POST", path, reply, token, key, 403)
	_, stale := node.request("GET", list, "", token, "", 200)
	if len(stale["deliveries"].([]any)) != 0 {
		t.Fatal("replyable list included a different app")
	}
	exec(`UPDATE aib_event_deliveries SET ingress_app_id='private-app' WHERE id='dlv_in'`)
	node.request("POST", path, reply, token, key, 200)
	node.request("POST", path, reply, token, key, 200)
	node.request("POST", path, strings.Replace(reply, "Thanks", "changed", 1), token, key, 409)
	node.request("POST", path, direct, other, key, 200)
	node.request("POST", path, direct, other, key, 200)
	grant(token, "messages.reply", "revoke")
	node.request("POST", path, reply, token, key, 403)
	grant(token, "platform.admin", "always")
	node.request("POST", path, reply, token, key, 200)
	node.request("POST", path, direct, token, "88a72fc2-dcd3-4d17-8d32-d33d0972bacc", 200)
	exec(`UPDATE aib_channel_sends SET status='pending' WHERE session_id=$1 AND op='send'`, session)
	node.request("POST", path, direct, token, "88a72fc2-dcd3-4d17-8d32-d33d0972bacc", 409)
	grant(token, "platform.admin", "revoke")
	node.request("POST", path, direct, token, "88a72fc2-dcd3-4d17-8d32-d33d0972bacc", 403)
	const fail = `{"to":"oc_other","text":"simulate-failure"}`
	_, failed := node.request("POST", path, fail, other, "88a72fc2-dcd3-4d17-8d32-d33d0972babb", 422)
	if strings.Contains(fmt.Sprint(failed), "private-") {
		t.Fatal("leaked provider data")
	}
	node.request("POST", path, fail, other, "88a72fc2-dcd3-4d17-8d32-d33d0972babb", 409)
	if responses.Load() != 1 || sends.Load() != 3 {
		t.Fatalf("unexpected requests replies=%d sends=%d", responses.Load(), sends.Load())
	}
	var audited int
	require(t, a.state.QueryRow(ctx, `SELECT count(*) FROM aib_channel_sends WHERE session_id=$1 AND channel_id=$2 AND op='reply'
 AND reply_to_event_id='evt_original' AND conversation_ref='om_original' AND status='succeeded' AND request_hash<>''`, session, cid).Scan(&audited))
	if audited != 1 {
		t.Fatal("missing send audit")
	}
}
