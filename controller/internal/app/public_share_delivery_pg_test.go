package app

import (
	"fmt"
	"reflect"
	"testing"
	"time"
)

func TestPublicShareDeliveryPG(t *testing.T) {
	ctx := t.Context()
	app, owner, node, base, token, _, open := setupWorkProject(t)
	id, _ := open("Shared session")
	// Keep the HTTP handlers live but control when delivery runs relative to revocation.
	app.cancel()
	app.workers.Wait()

	guest := &client{testing: t, url: owner.url}
	const messages = "/api/v1/public-shares/messages"
	const visitorID = "vis_delivery_7"
	shares := "/api/v1/sessions/" + id + "/shares"
	type link struct{ id, share, view string }
	create := func(permission string) link {
		t.Helper()
		share := owner.account(shares, fmt.Sprintf(`{"scope":"public","contentMode":"live","permission":%q,"maxViews":1}`, permission), 201)["share"].(map[string]any)
		_, opened := guest.request("POST", "/api/v1/public-shares/open", fmt.Sprintf(`{"shareToken":%q,"visitorId":%q}`, share["shareToken"], visitorID), "", "", 200)
		return link{share["id"].(string), share["shareToken"].(string), opened["viewToken"].(string)}
	}
	body := func(l link, visitor string) string {
		return fmt.Sprintf(`{"shareToken":%q,"viewToken":%q,"visitorId":%q,"visitorName":"Visitor","text":"Review this change"}`, l.share, l.view, visitor)
	}
	deliver := func(envelope string) {
		t.Helper()
		_, err := app.control.Sessions.DeliverInbox(ctx, id, []string{envelope}, time.Now(), nil, nil)
		require(t, err)
	}
	write, read := create("write"), create("read")
	guest.account(messages, body(read, visitorID), 403)
	guest.account(messages, body(write, "other"), 410)
	guest.account(messages, body(link{share: write.share, view: read.view}, visitorID), 410)

	for _, revoke := range []bool{true, false} {
		stale := create("write")
		queued := guest.account(messages, body(stale, visitorID), 202)
		if revoke {
			owner.account(shares+"/"+stale.id+"/revoke", "{}", 200)
		} else {
			_, err := app.state.Exec(ctx, `UPDATE aib_cp_session_shares SET expires_at=now()-interval '1 minute' WHERE id=$1`, stale.id)
			require(t, err)
		}
		guest.account(messages, body(stale, visitorID), 410)
		deliver(queued["envelopeId"].(string))
	}
	var pending, commands int
	require(t, app.state.QueryRow(ctx, `SELECT
		(SELECT count(*) FROM aib_cp_session_inbox WHERE session_id=$1),
		(SELECT count(*) FROM aib_cp_commands WHERE session_id=$1 AND kind='message')`, id).Scan(&pending, &commands))
	if pending != 0 || commands != 0 {
		t.Fatalf("invalidated links left %d inbox entries and dispatched %d commands", pending, commands)
	}

	const key = "4e1b4321-13d8-4c7f-8155-02bfa545a113"
	send := func() map[string]any {
		t.Helper()
		_, out := guest.request("POST", messages, body(write, visitorID), "", key, 202)
		return out
	}
	receipt := send()
	envelope, ok := receipt["envelopeId"].(string)
	if !ok || envelope == "" || receipt["delivery"] != "queued" || receipt["queued"] != true || receipt["commandId"] != nil {
		t.Errorf("unexpected queue acknowledgement: %v", receipt)
	}
	if !reflect.DeepEqual(receipt, send()) {
		t.Fatal("retry returned a different envelope")
	}
	// Exercise the scheduler's normal path, including its eligibility checks.
	_, err := app.deliverInbox(ctx, nil, id, time.Now())
	require(t, err)
	_, wire := node.request("GET", base+"/commands", "", token, "", 200)
	batch := wire["commands"].([]any)
	if len(batch) != 1 {
		t.Fatalf("expected one command for the accepted visitor message, got %d", len(batch))
	}
	command := batch[0].(map[string]any)
	wantPayload := map[string]any{"text": "Review this change", "controllerMessage": true}
	if command["sessionId"] != id || command["type"] != "message" || !reflect.DeepEqual(command["payload"], wantPayload) {
		t.Fatal("wrong command or visitor credentials leaked to the Node")
	}
	node.request("POST", base+"/commands/"+command["id"].(string)+"/result", `{"ok":true}`, token, "", 200)
	if !reflect.DeepEqual(receipt, send()) {
		t.Fatal("retry after delivery did not return the original receipt")
	}
	_, page := guest.request("POST", "/api/v1/public-shares/poll", fmt.Sprintf(`{"shareToken":%q,"viewToken":%q,"visitorId":%q}`, write.share, write.view, visitorID), "", "", 200)
	wantData := map[string]any{"source": "public_share", "senderAnonymous": true, "senderName": "Visitor", "envelopeId": envelope}
	count := 0
	for _, raw := range page["events"].([]any) {
		event := raw.(map[string]any)
		if event["type"] != "user_message" {
			continue
		}
		count++
		if event["text"] != wantPayload["text"] || !reflect.DeepEqual(event["data"], wantData) {
			t.Fatal("wrong attribution or visitor credentials leaked to shared history")
		}
	}
	if count != 1 {
		t.Fatalf("expected one guest message in history, got %d", count)
	}
	require(t, app.state.QueryRow(ctx, `SELECT count(*) FROM aib_cp_session_inbox WHERE session_id=$1`, id).Scan(&pending))
	if pending != 0 {
		t.Fatal("retry duplicated the visitor message")
	}
}
