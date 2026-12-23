package stream

import (
	"context"
	"sync/atomic"
	"testing"
	"time"
)

func TestStreamChecksRenewalAtOriginalDeadline(t *testing.T) {
	for _, same := range []bool{true, false} {
		ctx, cancel := context.WithTimeout(t.Context(), 2*time.Second)
		actor := Actor{UserID: "owner", CredentialID: "browser", ExpiresAt: time.Now().Add(-time.Second)}
		c := &client{ctx: ctx, cancel: cancel, actor: actor}
		var calls atomic.Int32
		c.write(func(context.Context) (Actor, error) {
			if calls.Add(1) > 1 {
				return actor, nil
			}
			newActor := actor
			newActor.ExpiresAt = time.Now().Add(25 * time.Millisecond)
			if !same {
				newActor.CredentialID = "different"
			}
			return newActor, nil
		})
		if ctx.Err() != context.Canceled || same && calls.Load() != 2 || !same && calls.Load() != 1 {
			t.Fatalf("credential match=%v, checks=%d, err=%v", same, calls.Load(), ctx.Err())
		}
		cancel()
	}
}

func TestSlowConsumerIsClosedWithoutBlockingPublishers(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	c := &client{ctx: ctx, cancel: cancel, send: make(chan outbound, sendBuffer)}
	for range sendBuffer {
		if !c.enqueue(outbound{body: "pending"}) {
			t.Fatal("queue closed before reaching its limit")
		}
	}
	if c.enqueue(outbound{body: "overflow"}) || ctx.Err() == nil {
		t.Fatal("slow client was not disconnected on overflow")
	}
}
