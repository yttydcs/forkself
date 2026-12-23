package app

import (
	"errors"
	"fmt"
	"testing"

	"github.com/yttydcs/forkself/controller/internal/capabilities/messaging"
	"github.com/yttydcs/forkself/controller/internal/contract"
)

func TestConversationReplyReplayGuardsPG(t *testing.T) {
	ctx := t.Context()
	a, owner, _, _, _, project, open := setupWorkProject(t)
	session, secret := open("Inbox")
	a.cancel()
	a.workers.Wait()
	a.messageStore.Close()
	s, err := a.control.Sessions.Runtime(ctx, secret)
	require(t, err)
	channel := owner.account("/api/v1/channels", fmt.Sprintf(`{"name":"Inbox","provider":"feishu","scope":"project","projectId":%q,"inboundEnabled":true,"outboundEnabled":true,"config":{"verificationToken":"fixture","appId":"fixture-app","appSecret":"fixture-secret"}}`, project), 201)["channel"].(map[string]any)
	exec := func(q string, args ...any) {
		t.Helper()
		_, err := a.state.Exec(ctx, q, args...)
		require(t, err)
	}
	exec(`INSERT INTO aib_events(id,source_id,scope,project_id,dedup_key,summary,created_at)
 VALUES('evt_in',$1,'project',$2,'om_in','question',now())`, channel["eventSourceId"], project)
	exec(`INSERT INTO aib_event_deliveries(id,event_id,source_id,target_kind,target_id,status,attempts,next_retry_at,created_at,updated_at,reply_start,reply_end,lane)
 VALUES('dlv_reply','evt_in',$1,'conversation_reply',$2,'failed',1,now(),now(),now(),10,14,'bulk')`, channel["eventSourceId"], session)

	user := messaging.Actor{UserID: s.OwnerID, Write: true, Role: func(_, _, _ string) string { return "editor" }}
	replay := func(actor messaging.Actor) error {
		_, _, err := a.messageStore.Sources(ctx, actor, messaging.Request{
			Pattern: "POST /api/v1/event-deliveries/{id}/replay", ID: "dlv_reply",
		}, messaging.SourceHooks{})
		return err
	}
	for name, change := range map[string]func(*messaging.Actor){
		"other admin": func(a *messaging.Actor) {
			a.UserID = "other"
			a.Role = func(_, _, _ string) string { return "admin" }
		},
		"viewer":  func(a *messaging.Actor) { a.Role = func(_, _, _ string) string { return "viewer" } },
		"PAT":     func(a *messaging.Actor) { a.PAT = true },
		"runtime": func(a *messaging.Actor) { a.Session = &messaging.SessionOrigin{ID: session} },
		"run":     func(a *messaging.Actor) { a.Run = &messaging.RunOrigin{} },
	} {
		t.Run(name, func(t *testing.T) {
			actor := user
			change(&actor)
			err := replay(actor)
			var p *contract.Problem
			if !errors.As(err, &p) || p.Status != 403 {
				t.Fatalf("expected forbidden, got %v", err)
			}
		})
	}

	const path = "/api/v1/event-deliveries/dlv_reply/replay"
	exec(`UPDATE aib_event_deliveries SET status='paused_auth' WHERE id='dlv_reply'`)
	owner.account(path, "{}", 409)
	exec(`UPDATE aib_event_deliveries SET status='failed' WHERE id='dlv_reply'`)
	for _, status := range []string{"pending", "unknown", "failed", "succeeded"} {
		exec(`INSERT INTO aib_channel_sends(id,channel_id,reply_to_event_id,status,created_at)
 VALUES('send_attempt',$1,'evt_in',$2,now()) ON CONFLICT (id) DO UPDATE SET status=excluded.status`, channel["id"], status)
		owner.account(path, "{}", 409)
	}
	exec(`DELETE FROM aib_channel_sends WHERE id='send_attempt'`)
	results := make(chan error, 2)
	for range 2 {
		go func() { results <- replay(user) }()
	}
	first, second := <-results, <-results
	if first != nil {
		first, second = second, first
	}
	var p *contract.Problem
	if first != nil || !errors.As(second, &p) || p.Status != 409 {
		t.Fatalf("expected one replay and one conflict, got %v and %v", first, second)
	}
	var queued bool
	require(t, a.state.QueryRow(ctx, `SELECT status='pending' AND attempts=0 AND reply_start=10 AND reply_end=14 AND lane='bulk'
 FROM aib_event_deliveries WHERE id='dlv_reply'`).Scan(&queued))
	if !queued {
		t.Fatal("original reply turn was not requeued")
	}
}
