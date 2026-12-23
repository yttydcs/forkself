package app

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/yttydcs/forkself/controller/internal/capabilities/messaging"
	"github.com/yttydcs/forkself/controller/internal/testkit"
)

func TestSessionInboundAttachmentsPG(t *testing.T) {
	ctx := t.Context()
	a, owner, node, base, token, project, open := setupWorkProject(t)
	session, _ := open("Inbound")
	a.cancel()
	a.workers.Wait()
	a.messageStore.Close()
	m := messagePorts{app: a, store: a.messageStore, config: Config{Now: time.Now}}
	const image = "\x89PNG\r\n\x1a\npreview"
	calls := 0
	a.messageStore.HTTP = &http.Client{Transport: quotaTransport(func(r *http.Request) (*http.Response, error) {
		calls++
		switch r.URL.RequestURI() {
		case "/open-apis/auth/v3/tenant_access_token/internal":
			return testkit.HTTPResponse(200, `{"code":0,"tenant_access_token":"private-token"}`)
		case "/open-apis/im/v1/messages/om_test/resources/img_private?type=image":
			return testkit.HTTPResponse(200, image)
		case "/open-apis/im/v1/messages/om_test/resources/file_private?type=file":
			return testkit.HTTPResponse(200, "evidence")
		default:
			t.Error("unexpected provider request")
			return testkit.HTTPResponse(404, "")
		}
	})}
	channel := owner.account("/api/v1/channels", fmt.Sprintf(`{"name":"Inbound","scope":"project","projectId":%q,"provider":"feishu","inboundEnabled":true,"config":{"streamMode":true,"appId":"cli_test","appSecret":"fake"}}`, project), 201)["channel"].(map[string]any)
	src, err := messaging.LoadSource(ctx, a.data, channel["eventSourceId"].(string))
	require(t, err)
	const post = `{"content":[[{"tag":"text","text":"before"},{"tag":"img","image_key":"img_private"},{"tag":"a","text":"link","href":"https://example.test/log"},{"tag":"file","file_name":"notes.txt","file_key":"file_private"},{"tag":"text","text":"after"}]]}`
	raw := fmt.Sprintf(`{"header":{"app_id":"cli_test","event_type":"im.message.receive_v1"},"event":{"sender":{"sender_type":"user","sender_id":{"open_id":"ou_test"}},"message":{"message_id":"om_test","chat_id":"oc_test","chat_type":"group","message_type":"post","content":%q}}}`, post)
	input, _, err := messaging.DecodeBotEvent("feishu", []byte(raw))
	require(t, err)
	ev, _, err := a.messageStore.PersistMessageEvent(ctx, src, input, 0, "")
	require(t, err)
	event, err := messaging.LoadEvent(ctx, a.data, ev.ID)
	require(t, err)
	in := messaging.DeliveryInput{Source: src, Event: event, Route: messaging.MessageRoute{DeliveryClass: "conversation"},
		Subscription: messaging.EventSubscription{TargetKind: "session", TargetID: session, AuthorizedBy: src.OwnerID},
		Delivery:     messaging.EventDelivery{ID: "dlv_inbound", EventID: ev.ID, SourceID: src.ID, TargetKind: "session", TargetID: session, IngressAppID: "cli_test", IngressWSVerified: true}}
	for _, change := range []func(*messaging.DeliveryInput){
		func(in *messaging.DeliveryInput) { in.Subscription.AuthorizedBy = "user_outside" },
		func(in *messaging.DeliveryInput) { in.Delivery.IngressAppID = "cli_other" },
		func(in *messaging.DeliveryInput) { in.ThreadReply = true },
		func(in *messaging.DeliveryInput) {
			in.Source.ProjectID = "project_other"
			in.Event.ProjectID = "project_other"
		},
	} {
		bad := in
		change(&bad)
		if _, err := m.prepareInbound(ctx, bad, session); err == nil || calls != 0 {
			t.Fatalf("unsafe download before authorization: %v, calls %d", err, calls)
		}
	}
	bad := in
	bad.Delivery.IngressWSVerified = false
	unverified, err := m.prepareInbound(ctx, bad, session)
	require(t, err)
	if calls != 0 || len(unverified.attachments) != 0 || !strings.Contains(unverified.event.Summary, "附件未读取") {
		t.Fatal("untrusted attachment was accepted or silently dropped")
	}
	deliver := func() string {
		t.Helper()
		id, _, err := m.deliver(ctx, in, func() {})
		require(t, err)
		return id
	}
	entry := deliver()
	if deliver() != entry || calls != 3 {
		t.Fatalf("retry duplicated receipt or redownloaded media, calls=%d", calls)
	}
	items, err := a.control.Sessions.Inbox(ctx, session, 5)
	require(t, err)
	if len(items) != 1 || len(items[0].Attachments) != 2 || strings.Contains(string(items[0].Attributes), "private") {
		t.Fatal("missing attachments or provider data leaked to inbox")
	}
	_, err = a.control.Sessions.DeliverInbox(ctx, session, []string{entry}, time.Now(), nil, nil)
	require(t, err)
	cmd := waitNodeCommand(t, node, base, token, "message")
	payload := cmd["payload"].(map[string]any)
	if !strings.Contains(fmt.Sprint(payload["text"]), "before[附件: feishu-02.png]link https://example.test/log[附件: notes.txt]after") || strings.Contains(fmt.Sprint(payload), "private") {
		t.Fatal("unexpected node text or provider data leaked")
	}
	attachments := payload["attachments"].([]any)
	if len(attachments) != 2 {
		t.Fatal("node did not receive both resources")
	}
	for i, want := range []string{image, "evidence"} {
		asset := attachments[i].(map[string]any)["assetId"].(string)
		if items[0].Attachments[i].AssetID != asset {
			t.Fatal("unstable attachment ID")
		}
		visible, err := a.control.Sessions.AttachmentVisible(ctx, session, asset, 10000)
		require(t, err)
		if !visible {
			t.Fatal("attachment not visible in session")
		}
		actual := binaryNodeRequest(t, "GET", owner.url+"/api/v1/node/commands/"+cmd["id"].(string)+"/attachments/"+asset, token, nil, 200)
		if string(actual) != want {
			t.Fatal("node could not read original bytes")
		}
	}
	var blocks []messaging.ContentBlock
	require(t, a.state.QueryRow(ctx, `SELECT event_json#>'{data,content}' FROM aib_cp_session_events WHERE session_id=$1 AND event_json->>'type'='user_message' ORDER BY sequence DESC LIMIT 1`, session).Scan(&blocks))
	data, err := json.Marshal(blocks)
	require(t, err)
	if len(blocks) != 5 || blocks[1].Type != "image" || blocks[1].AssetID != items[0].Attachments[0].AssetID || blocks[3].Name != "notes.txt" || strings.Contains(string(data), "private") {
		t.Fatalf("unexpected history content %s", data)
	}
}

func TestSessionInboundMailPG(t *testing.T) {
	ctx := t.Context()
	a, owner, _, _, _, project, open := setupWorkProject(t)
	session, _ := open("Mailbox")
	a.cancel()
	a.workers.Wait()
	a.messageStore.Close()
	m := messagePorts{app: a, store: a.messageStore, config: Config{Now: time.Now}}
	created := owner.account("/api/v1/channels", fmt.Sprintf(`{"name":"Mail","scope":"project","projectId":%q,"provider":"email","inboundEnabled":true,"config":{"imapHost":"mail.example.test","imapUser":"fixture","imapPassword":"fake"}}`, project), 201)["channel"].(map[string]any)
	channel, err := messaging.LoadChannel(ctx, a.data, created["id"].(string), false)
	require(t, err)
	src, err := messaging.LoadSource(ctx, a.data, channel.SourceID)
	require(t, err)
	items := []messaging.MailAsset{{Name: "mail.txt", Content: []byte("mail evidence")}}
	saved, err := m.saveMailAssets(channel, "mail-key", items)
	require(t, err)
	event, _, err := m.store.PersistMessageEvent(ctx, src, messaging.EventInput{Summary: "Subject", EventType: "email.received", DedupKey: "mail-key",
		Payload: json.RawMessage(`{"subject":"Subject","text":"Read https://example.test/."}`), Attachments: saved}, 0, "")
	require(t, err)
	in := messaging.DeliveryInput{Source: src, Event: event,
		Subscription: messaging.EventSubscription{TargetKind: "session", TargetID: session, AuthorizedBy: src.OwnerID},
		Delivery:     messaging.EventDelivery{ID: "dlv_mail", EventID: event.ID, SourceID: src.ID, TargetKind: "session", TargetID: session}}
	prepared, err := m.prepareInbound(ctx, in, session)
	require(t, err)
	if len(prepared.attachments) != 1 || prepared.attachments[0].AssetID != saved[0].ID || !strings.Contains(prepared.event.Summary, "https://example.test/") {
		t.Fatal("mail body or original asset reference missing")
	}
	other, err := m.saveMailAssets(channel, "other-key", items)
	require(t, err)
	in.Event.Attachments = other
	if _, err := m.prepareInbound(ctx, in, session); err == nil {
		t.Fatal("accepted an attachment from a different email")
	}
}
