package app

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"
)

func TestSessionMessageDiagnosticsPG(t *testing.T) {
	ctx := t.Context()
	a, owner, node, base, token, project, open := setupWorkProject(t)
	_, secret := open("Inspect messages")
	_, other := open("Not authorized")
	owner.account("/api/v1/sessions", fmt.Sprintf(`{"machineId":%q,"harnessId":"codex","cwd":"/workspace","title":"Personal"}`,
		strings.TrimPrefix(base, "/api/v1/machines/")), 201)
	cmd := waitNodeCommand(t, node, base, token, "open")
	node.request("POST", base+"/commands/"+cmd["id"].(string)+"/result", `{"ok":true}`, token, "", 200)
	personal := cmd["payload"].(map[string]any)["sessionToken"].(string)
	otherProject := owner.account("/api/v1/projects", `{"name":"Outside"}`, 201)["id"].(string)
	channel := owner.account("/api/v1/channels", fmt.Sprintf(`{"name":"private-name","description":"private-description","projectId":%q,"scope":"project","provider":"feishu","inboundEnabled":true,"config":{"verificationToken":"private-credentials"}}`, project), 201)["channel"].(map[string]any)
	channelID, sourceID := channel["id"].(string), channel["eventSourceId"].(string)
	a.cancel()
	a.workers.Wait()
	exec := func(query string, args ...any) {
		t.Helper()
		_, err := a.state.Exec(ctx, query, args...)
		require(t, err)
	}
	exec(`UPDATE aib_channels SET status_summary='{"connected":true,"status":"private-status","lastError":"private-diagnostic","lastReceivedAt":"2026-03-01T00:00:00Z"}' WHERE id=$1`, channelID)
	exec(`INSERT INTO aib_channels(id,scope,project_id,owner_id,name,provider,created_at,updated_at) VALUES
 ('ch_other','project',$1,$2,'other','feishu',now(),now()),('ch_personal','personal','',$2,'personal','feishu',now(),now()),
 ('ch_private','personal','','another','another','feishu',now(),now())`, otherProject, channel["ownerId"])
	exec(`INSERT INTO aib_event_sources(id,scope,project_id,owner_id,name,kind,created_at,updated_at)
 SELECT 'evsrc_'||id,scope,project_id,owner_id,name,'custom',now(),now() FROM aib_channels WHERE id IN ('ch_other','ch_personal','ch_private')`)
	exec(`INSERT INTO aib_events(id,source_id,scope,project_id,dedup_key,sender,event_type,summary,payload,created_at)
 SELECT 'evt_'||id,id,scope,project_id,'om_private-message','private-sender','im.message.receive_v1','private-summary',
 '{"ai_builder":{"quoteReplyTo":"om_private-message","replyTo":"private-target"}}'::jsonb,now()
 FROM aib_event_sources WHERE id IN ($1,'evsrc_ch_other','evsrc_ch_personal','evsrc_ch_private')`, sourceID)
	exec(`INSERT INTO aib_event_deliveries(id,event_id,source_id,target_kind,target_id,status,next_retry_at,result_ref,created_at,updated_at,ingress_app_id)
 SELECT 'dlv_'||id,id,source_id,'resident_agent','private-target','succeeded',now(),'private-receipt',now(),now(),'private-app'
 FROM aib_events WHERE dedup_key='om_private-message'`)
	exec(`INSERT INTO aib_channel_sends(id,channel_id,op,status,last_error,recipient_ref,provider_app_id,conversation_ref,created_at) VALUES
 ('send_other','ch_other','reply','succeeded','','private-recipient','private-app','om_private-message',now()),
 ('send_unrelated',$1,'send','succeeded','','private-recipient','private-app','om_private-message',now()),
 ('send_wrong_app',$1,'reply','failed','private-error','private-recipient','other-app','om_private-message',now())`, channelID)

	read := func(key, path string, want int) map[string]any {
		t.Helper()
		_, reply := node.request("GET", "/api/v1/"+path, "", key, "", want)
		raw, err := json.Marshal(reply)
		require(t, err)
		for _, forbidden := range []string{"private-", "sealedConfig", "ownerId", "providerMessageId", "recipientRef", "targetId", "resultRef", "ch_other", "ch_private", "webhookPath"} {
			if strings.Contains(string(raw), forbidden) {
				t.Fatalf("%s leaked %q", path, forbidden)
			}
		}
		return reply
	}
	grant := func(key string) {
		t.Helper()
		_, request := node.request("POST", "/api/v1/runtime/automation/request-access", `{"capability":"messages.inspect","reason":"Check message delivery"}`, key, "", 200)
		id := request["interactionId"].(string)
		owner.account("/api/v1/messages/interactions/"+id+"/respond", `{"via":"web","optionId":"allow"}`, 200)
	}
	for _, path := range []string{"channels", "event-sources", "event-deliveries"} {
		response := read(secret, path, 403)
		if !strings.Contains(fmt.Sprint(response), "forkself automation request-access --capability messages.inspect") {
			t.Fatal("missing permission request hint", response)
		}
	}
	grant(secret)
	read(other, "channels", 403)
	read(secret, "event-deliveries?scope=personal", 403)
	read(secret, "event-sources?scope=system", 403)
	read(secret, "channels?projectId="+otherProject, 403)
	read(secret, "channels?scope=personal&scope=project", 400)
	read(secret, "event-deliveries?limit=0", 400)
	node.request("POST", "/api/v1/channels/"+channelID+"/send", `{"text":"blocked"}`, secret, "", 403)
	channels := read(secret, "channels?scope=project&projectId="+project, 200)
	if rows := channels["channels"].([]any); len(rows) != 1 || rows[0].(map[string]any)["id"] != channelID || len(channels["sends"].([]any)) != 2 {
		t.Fatal(channels)
	}
	sources := read(secret, "event-sources", 200)
	if !strings.Contains(fmt.Sprint(sources), sourceID) || strings.Contains(fmt.Sprint(sources), "ch_personal") {
		t.Fatal(sources)
	}
	if len(read(secret, "event-deliveries?sourceId=evsrc_ch_other", 200)["deliveries"].([]any)) != 0 {
		t.Fatal("cross-project filter exposed deliveries")
	}
	checkReply := func(status, issue string) {
		t.Helper()
		matches := read(secret, "event-deliveries?limit=1&sourceId="+sourceID+"&eventId=evt_"+sourceID, 200)["deliveries"].([]any)
		if len(matches) != 1 {
			t.Fatal("expected one inbound delivery", matches)
		}
		row := matches[0].(map[string]any)
		if row["status"] != "succeeded" || row["finishedAt"] == nil || row["quotedReplyStatus"] != status || issue != "" && row["quotedReplyError"] != issue {
			t.Fatal(row)
		}
	}
	checkReply("not_recorded", "")
	exec(`INSERT INTO aib_channel_sends(id,channel_id,op,status,last_error,recipient_ref,provider_app_id,conversation_ref,created_at)
 VALUES ('send_match',$1,'reply','failed','Grant im:message permission private-error','private-recipient','private-app','om_private-message',now())`, channelID)
	checkReply("failed", "message_permission_required")
	exec(`UPDATE aib_channel_sends SET status='succeeded',last_error='' WHERE id='send_match'`)
	checkReply("succeeded", "")
	grant(personal)
	for _, path := range []string{"channels?scope=personal", "event-sources", "event-deliveries"} {
		got := fmt.Sprint(read(personal, path, 200))
		if !strings.Contains(got, "ch_personal") || strings.Contains(got, sourceID) {
			t.Fatal(path, got)
		}
	}
	read(personal, "channels?scope=project&projectId="+project, 403)
}
