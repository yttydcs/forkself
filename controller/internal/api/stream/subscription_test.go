package stream

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
	"github.com/yttydcs/forkself/controller/internal/contract"
)

type replayReader struct {
	end     int64
	expires *time.Time
	reads   atomic.Int32
}

func (r *replayReader) ReadEvents(_ context.Context, _ Actor, id, token string, after int64, limit int) (contract.EventPage, error) {
	r.reads.Add(1)
	if token == "denied" {
		return contract.EventPage{}, contract.NewProblem(403, "FORBIDDEN", "denied")
	}
	p := contract.EventPage{HighWater: r.end, NextSequence: after, AuthorizationExpiresAt: r.expires}
	for p.NextSequence < r.end && len(p.Events) < limit {
		p.NextSequence++
		p.Events = append(p.Events, contract.Event{SessionID: id, Sequence: p.NextSequence})
	}
	return p, nil
}

func (*replayReader) ReadOverview(context.Context, Actor, contract.CommittedChanges) (Overview, error) {
	return Overview{}, nil
}

func newReplayClient(t *testing.T, r *replayReader) *client {
	t.Helper()
	ctx, cancel := context.WithCancel(t.Context())
	c := &client{ctx: ctx, cancel: cancel, hub: NewHub(r), send: make(chan outbound, sendBuffer), sessions: map[string]*subscription{}}
	t.Cleanup(func() { cancel(); c.hub.unregister(c); c.hub.Close() })
	return c
}

func nextFrame(t *testing.T, c *client) outbound {
	t.Helper()
	select {
	case v := <-c.send:
		return v
	case <-c.ctx.Done():
		t.Fatal("connection stopped during replay")
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for frame")
	}
	return outbound{}
}

func TestReplayPacesEachSessionWithoutBlockingOtherFrames(t *testing.T) {
	r := &replayReader{end: 33000}
	c := newReplayClient(t, r)
	c.hub.replace(c, map[string]int64{"a": 0, "b": 0}, nil, nil)
	first, other := nextFrame(t, c), nextFrame(t, c)
	if first.sub == other.sub || first.written == nil || other.written == nil || r.reads.Load() != 2 {
		t.Fatal("expected one outstanding page per subscription")
	}
	if !c.enqueue(outbound{body: "pong"}) || nextFrame(t, c).body != "pong" {
		t.Fatal("pending history blocked control messages")
	}
	// Hold one pane's write while the other advances independently.
	close(first.written)
	next := nextFrame(t, c)
	if next.sub != first.sub || next.body.(sessionEvents).Events[0].Sequence != pageSize+1 || r.reads.Load() != 3 {
		t.Fatal("unexpected cursor or read ahead")
	}
	c.hub.Publish(contract.CommittedChanges{{Kind: "session_access_revoked", ID: contract.EntityID(first.sub.id)}})
	if c.ctx.Err() == nil || other.sub.ctx.Err() == nil {
		t.Fatal("revocation did not cancel the blocked subscriptions")
	}
}

func TestReplaySubscriptionReplacement(t *testing.T) {
	c := newReplayClient(t, &replayReader{end: 4 * pageSize})
	ids := map[string]int64{"a": 0}
	c.hub.replace(c, ids, nil, nil)
	a := nextFrame(t, c)
	ids["b"] = 0
	c.hub.replace(c, ids, nil, nil)
	b := nextFrame(t, c)
	ids["a"] = pageSize
	c.hub.replace(c, ids, nil, nil)
	if b.sub.id != "b" || !c.permits(a) || !c.permits(b) {
		t.Fatal("adding a pane or acknowledging a page interrupted history")
	}
	close(a.written)
	continued := nextFrame(t, c)
	if continued.sub != a.sub || continued.body.(sessionEvents).Events[0].Sequence != pageSize+1 {
		t.Fatal("legacy acknowledgement restarted history")
	}
	delete(ids, "b")
	ids["a"] = 0
	c.hub.replace(c, ids, nil, nil)
	rewound := nextFrame(t, c)
	if c.permits(b) || c.permits(continued) || b.sub.ctx.Err() == nil || continued.sub.ctx.Err() == nil || rewound.body.(sessionEvents).Events[0].Sequence != 1 {
		t.Fatal("explicit rewind or unsubscribe was ignored")
	}
	c.hub.replace(c, ids, nil, nil)
	repeated := nextFrame(t, c)
	if repeated.sub == rewound.sub || c.permits(rewound) {
		t.Fatal("identical complete subscription did not replay")
	}
	ids["a"] = pageSize
	c.hub.replace(c, ids, map[string]string{"a": "denied"}, nil)
	if frame := nextFrame(t, c); c.permits(repeated) || frame.body.(sessionError).Status != 403 {
		t.Fatal("new share token did not get an independent authorization check")
	}
}

func TestShareExpiresDuringBlockedReplay(t *testing.T) {
	expires := time.Now().Add(40 * time.Millisecond)
	c := newReplayClient(t, &replayReader{end: 1000, expires: &expires})
	c.hub.replace(c, map[string]int64{"a": 0}, nil, nil)
	select {
	case <-c.ctx.Done():
	case <-time.After(2 * time.Second):
		t.Fatal("blocked write outlived the share")
	}
}

func TestDelayedReplayAcknowledgementsAndEmptyPage(t *testing.T) {
	c := newReplayClient(t, &replayReader{end: 3 * pageSize})
	ids := map[string]int64{"a": 0}
	c.hub.replace(c, ids, nil, nil)
	var last outbound
	for range 3 {
		last = nextFrame(t, c)
		close(last.written)
	}
	for _, cursor := range []int64{pageSize, 2 * pageSize} {
		ids["a"] = cursor
		c.hub.replace(c, ids, nil, nil)
		if !c.permits(last) {
			t.Fatal("late hasMore acknowledgement started another replay")
		}
	}
	ids["a"] = 3 * pageSize
	for range 2 {
		c.hub.replace(c, ids, nil, nil)
		frame := nextFrame(t, c)
		page := frame.body.(sessionEvents)
		if page.HasMore || len(page.Events) != 0 || c.permits(last) {
			t.Fatal("explicit subscription at the end must receive an empty page")
		}
		close(frame.written)
		last = frame
	}
}

func TestStreamLongReplay(t *testing.T) {
	const count = 33000
	r := &replayReader{end: count}
	h := NewHub(r)
	defer h.Close()
	server := httptest.NewServer(Handler{
		Hub:          h,
		AllowOrigin:  func(*http.Request, string) bool { return true },
		Authenticate: func(*http.Request) (Actor, error) { return Actor{UserID: "test"}, nil },
	})
	defer server.Close()
	ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
	defer cancel()
	socket, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(server.URL, "http"), &websocket.DialOptions{HTTPHeader: http.Header{"Origin": {server.URL}}})
	if err != nil {
		t.Fatal(err)
	}
	defer socket.CloseNow()
	var ready struct{ Type string }
	if err := wsjson.Read(ctx, socket, &ready); err != nil || ready.Type != "ready" {
		t.Fatal(ready, err)
	}
	if err := wsjson.Write(ctx, socket, inbound{Type: "subscribe", Sessions: map[string]int64{"a": 0, "b": 0}}); err != nil {
		t.Fatal(err)
	}
	seen := map[string]int64{}
	for seen["a"] < count || seen["b"] < count {
		var page sessionEvents
		if err := wsjson.Read(ctx, socket, &page); err != nil {
			t.Fatal(err)
		}
		for _, ev := range page.Events {
			seen[page.SessionID]++
			if ev.Sequence != seen[page.SessionID] || ev.SessionID != page.SessionID {
				t.Fatal("history gap or duplicate", ev)
			}
		}
		if page.HasMore != (seen[page.SessionID] < count) || len(page.Events) != pageSize {
			t.Fatal("incorrect page boundary")
		}
	}
	if r.reads.Load() != 2*count/pageSize {
		t.Fatal("unexpected history re-reads", r.reads.Load())
	}
}
