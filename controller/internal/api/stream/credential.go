package stream

import (
	"context"
	"time"

	"github.com/yttydcs/forkself/controller/internal/contract"
)

func (h *Hub) trackCredentialLocked(id string, ctx context.Context, cancel context.CancelFunc) {
	if h.byCredential[id] == nil {
		h.byCredential[id] = make(map[<-chan struct{}]context.CancelFunc)
	}
	h.byCredential[id][ctx.Done()] = cancel
}

func (h *Hub) untrackCredentialLocked(id string, ctx context.Context) {
	delete(h.byCredential[id], ctx.Done())
	if len(h.byCredential[id]) == 0 {
		delete(h.byCredential, id)
	}
}

func (a *Actor) renewed(parent context.Context, recheck func(context.Context) (Actor, error)) bool {
	ctx, cancel := context.WithTimeout(parent, writeTimeout)
	defer cancel()
	current, err := recheck(ctx)
	if err != nil || current.UserID != a.UserID || current.CredentialID != a.CredentialID ||
		!current.ExpiresAt.After(a.ExpiresAt) || !current.ExpiresAt.After(time.Now()) {
		return false
	}
	a.ExpiresAt = current.ExpiresAt
	return true
}

// WatchCredential ties an auxiliary browser stream to the same revocation
// index as the workbench. Register before rechecking to cover logout during
// the WebSocket handshake, including time spent waiting for the hello frame.
func (h *Hub) WatchCredential(parent context.Context, actor Actor, recheck func(context.Context) (Actor, error)) (context.Context, context.CancelFunc, error) {
	ctx, cancel := context.WithCancel(parent)
	h.mu.Lock()
	if h.closed {
		h.mu.Unlock()
		cancel()
		return nil, nil, context.Canceled
	}
	h.trackCredentialLocked(actor.CredentialID, ctx, cancel)
	h.mu.Unlock()
	stop := func() {
		cancel()
		h.mu.Lock()
		h.untrackCredentialLocked(actor.CredentialID, ctx)
		h.mu.Unlock()
	}
	if !actor.renewed(ctx, recheck) || ctx.Err() != nil {
		stop()
		return nil, nil, contract.NewProblem(401, "UNAUTHORIZED", "A current browser credential is required.")
	}
	go func() {
		defer cancel()
		for {
			select {
			case <-ctx.Done():
				return
			case <-time.After(time.Until(actor.ExpiresAt)):
				if !actor.renewed(ctx, recheck) {
					return
				}
			}
		}
	}()
	return ctx, stop, nil
}
