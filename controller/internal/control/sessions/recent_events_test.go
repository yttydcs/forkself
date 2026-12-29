package sessions

import (
	"context"
	"errors"
	"slices"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/contract"
)

func TestRecentEventsPG(t *testing.T) {
	r, ctx, now := budgetFixture(t), t.Context(), time.Now().UTC()
	viewer := func(user, token string) VerifyViewer {
		return func(context.Context, pgx.Tx) (Viewer, error) {
			return Viewer{UserID: user, ViewToken: token}, nil
		}
	}
	owner := viewer("u", "")
	page := func(v VerifyViewer, before int64, limit int) RecentEventPage {
		t.Helper()
		p, err := r.RecentEvents(ctx, v, "a", before, limit, now)
		if err != nil {
			t.Fatal(err)
		}
		return p
	}
	if empty := page(owner, 0, 200); empty.Events == nil || len(empty.Events) != 0 || empty.HasEarlier || empty.PartialTurn || empty.NextSequence != 0 {
		t.Fatal(empty)
	}
	_, err := r.pool.Exec(ctx, `
 INSERT INTO aib_cp_session_events(session_id,sequence,event_id,event_json)
 SELECT 'a',n,'e'||n,jsonb_build_object('sequence',n,'sessionId','a','eventId','e'||n,
   'type',CASE WHEN n%25=1 THEN 'user_message' ELSE 'assistant_delta' END,
   'data',CASE WHEN n%25=1 THEN '{"source":"runtime","senderSessionId":"private","envelopeId":"private"}'::jsonb ELSE '{}'::jsonb END)
 FROM generate_series(1,33000) n;
 UPDATE aib_cp_sessions SET last_seq=33000 WHERE id='a';`)
	if err != nil {
		t.Fatal(err)
	}
	start := time.Now()
	p := page(owner, 0, 200)
	t.Logf("33,000 events, latest %d events in %s", len(p.Events), time.Since(start))
	if len(p.Events) != 75 || p.Events[0].Sequence != 32926 || p.Events[0].Data["senderSessionId"] != "private" ||
		!p.HasEarlier || p.PartialTurn || p.NextSequence != 33000 {
		t.Fatalf("invalid tail size %d, next %d", len(p.Events), p.NextSequence)
	}
	share, _, err := r.CreateShare(ctx, "u", "a", Share{Scope: "public", ContentMode: "snapshot", Permission: "read"}, now)
	if err != nil {
		t.Fatal(err)
	}
	opened, err := r.OpenPublicShare(ctx, share.ShareToken, "v", now)
	if err != nil {
		t.Fatal(err)
	}
	guest := viewer("v", opened.ViewToken)
	_, err = r.pool.Exec(ctx, `
 INSERT INTO aib_cp_session_events(session_id,sequence,event_id,event_json)
 VALUES ('a',33001,'live','{"sequence":33001,"sessionId":"a","eventId":"live","type":"assistant_delta"}');
 UPDATE aib_cp_sessions SET last_seq=33001 WHERE id='a';`)
	if err != nil {
		t.Fatal(err)
	}
	delta, err := r.Events(ctx, owner, "a", p.NextSequence, 200, now)
	if err != nil || len(delta.Events) != 1 || delta.NextSequence != 33001 {
		t.Fatalf("live cursor: %+v, err=%v", delta, err)
	}
	older := page(owner, p.Events[0].Sequence, 200)
	if len(older.Events) != 75 || older.NextSequence != 32925 || older.PartialTurn {
		t.Fatalf("older page size %d, next %d", len(older.Events), older.NextSequence)
	}
	snapshot := page(guest, 0, 200)
	if snapshot.NextSequence != 33000 || len(snapshot.Events) != 75 || snapshot.Events[0].Data["senderSessionId"] != nil ||
		snapshot.Events[0].Data["envelopeId"] != nil {
		t.Fatal("snapshot exceeded its cutoff or exposed a runtime sender")
	}
	rejected := func(v VerifyViewer, before int64, status int) {
		t.Helper()
		_, err := r.RecentEvents(ctx, v, "a", before, 200, now)
		var p *contract.Problem
		if !errors.As(err, &p) || p.Status != status {
			t.Fatalf("expected %d, got %v", status, err)
		}
	}
	rejected(guest, 33001, 400)
	if last := page(owner, 33002, 200); len(last.Events) == 0 || last.Events[len(last.Events)-1].Sequence != 33001 {
		t.Fatal("branch lost the last event of an unchanged source")
	}
	rejected(owner, 33003, 400)
	rejected(viewer("v", ""), 0, 404)
	_, err = r.pool.Exec(ctx, `
 UPDATE aib_cp_sessions SET status='waiting_permission' WHERE id='a';
 INSERT INTO aib_cp_session_permissions(session_id,request_id,record)
 VALUES ('a','new','{}'),('a','earlier','{}'),('b','other','{}');`)
	if err != nil {
		t.Fatal(err)
	}
	if ids := page(owner, 0, 200).PendingRequestIDs; !slices.Equal(ids, []string{"earlier", "new"}) {
		t.Fatalf("expected pending requests for this session only, got %v", ids)
	}
	if page(owner, 32926, 200).PendingRequestIDs != nil || page(guest, 0, 200).PendingRequestIDs != nil ||
		page(viewer("u", opened.ViewToken), 0, 200).PendingRequestIDs != nil {
		t.Fatal("pending requests leaked into a previous page or a share")
	}
	if _, err = r.RevokeShare(ctx, "u", share.ID, now); err != nil {
		t.Fatal(err)
	}
	rejected(guest, 32926, 410)
	// Very small windows repeatedly split a single streamed reply. Every
	// earlier page must attach to the current page even after new live writes.
	next := int64(56)
	for next > 1 {
		block := page(owner, next, 8)
		if len(block.Events) == 0 || len(block.Events) > 8 || block.NextSequence != next-1 {
			t.Fatalf("invalid older page before %d", next)
		}
		for i := len(block.Events) - 1; i >= 0; i-- {
			next--
			if block.Events[i].Sequence != next {
				t.Fatalf("gap at %d", next)
			}
		}
		if block.HasEarlier != (next > 1) || block.PartialTurn != (next%25 != 1) {
			t.Fatalf("wrong flags at %d: earlier=%t partial=%t", next, block.HasEarlier, block.PartialTurn)
		}
	}
	_, err = r.pool.Exec(ctx, `UPDATE aib_cp_session_events SET event_json = event_json || jsonb_build_object('text',repeat('x',$1))
		WHERE session_id='a' AND sequence=33001`, recentBytes+1)
	if err != nil {
		t.Fatal(err)
	}
	big := page(owner, 0, 200)
	if len(big.Events) != 1 || !big.HasEarlier || !big.PartialTurn || big.NextSequence != 33001 {
		t.Fatalf("oversized event prevented paging, size %d, next %d", len(big.Events), big.NextSequence)
	}
}
