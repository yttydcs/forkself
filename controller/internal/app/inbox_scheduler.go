package app

import (
	"context"
	"errors"
	"log/slog"
	"sync"
	"time"

	"github.com/yttydcs/forkself/controller/internal/api/controlhttp"
	"github.com/yttydcs/forkself/controller/internal/control"
	"github.com/yttydcs/forkself/controller/internal/control/fleet"
	"github.com/yttydcs/forkself/controller/internal/control/sessions"
)

const (
	inboxPageSize     = 256
	inboxWorkers      = 4
	inboxGatherWindow = 2 * time.Second
)

// Bound the wait by the oldest message. Later arrivals never reset it.
func gatheringInbox(head sessions.InboxEntry, now time.Time) bool {
	deadline := head.CreatedAt.Add(inboxGatherWindow)
	// Don't spend the useful lifetime of a short-lived event waiting to batch.
	return head.Batchable() && now.Before(deadline) && (head.ExpiresAt == nil || head.ExpiresAt.After(deadline))
}

func (a *App) runInbox(ctx context.Context, h *controlhttp.Handler, now func() time.Time) {
	for ctx.Err() == nil {
		wake, cancel := a.control.Runtime.Watch(control.WakeKey{Kind: "inbox"})
		more, err := a.dispatchInboxPage(ctx, h, now)
		if err != nil && ctx.Err() == nil {
			slog.Error("Controller inbox dispatch failed", "error", err)
		}
		if more && err == nil {
			cancel()
			continue
		}
		// The durable queue is authoritative. Sweep for missed signals,
		// expired gather windows and budget changes even after a restart.
		if err != nil {
			wake = nil
		}
		select {
		case <-ctx.Done():
		case <-time.After(time.Second):
		case <-wake:
			// Coalesce bursts of changes, including our own publications.
			select {
			case <-ctx.Done():
			case <-time.After(100 * time.Millisecond):
			}
		}
		cancel()
	}
}

func (a *App) dispatchInboxPage(ctx context.Context, h *controlhttp.Handler, now func() time.Time) (bool, error) {
	from, through := fleet.OnlineWindow(now())
	batch, err := a.control.Sessions.ReadyInboxBatch(ctx, inboxPageSize, from, through)
	if err != nil || len(batch) == 0 {
		return false, err
	}
	progress, err := dispatchCandidates(ctx, batch, func(id string) (bool, error) {
		changes, err := a.deliverInbox(ctx, h, id, now())
		if err != nil {
			return false, err
		}
		a.control.Publish(changes)
		return len(changes) > 0, nil
	})
	return len(batch) == inboxPageSize && progress, err
}

// Candidates competing for a slot keep their priority/FIFO order. Only
// independent turns use the other workers. Admission rechecks every limit in
// the transaction, including any budgets changed after selection.
func dispatchCandidates(ctx context.Context, batch []sessions.InboxCandidate, deliver func(string) (bool, error)) (bool, error) {
	ordered := make([]sessions.InboxCandidate, 0, len(batch))
	free := make(chan string, len(batch))
	for _, c := range batch {
		if c.Ordered {
			ordered = append(ordered, c)
		} else {
			free <- c.ID
		}
	}
	close(free)
	var mu sync.Mutex
	var progress bool
	var failures error
	run := func(id string) bool {
		ok, err := deliver(id)
		mu.Lock()
		progress = progress || ok
		if err != nil {
			failures = errors.Join(failures, err)
		}
		mu.Unlock()
		return ok
	}
	var workers sync.WaitGroup
	parallel := inboxWorkers
	if len(ordered) != 0 {
		parallel--
		workers.Go(func() {
			used := make(map[string]int)
			for _, c := range ordered {
				if ctx.Err() != nil {
					return
				}
				if c.CaseFree > 0 && used[c.CaseID] >= c.CaseFree {
					continue
				}
				if run(c.ID) && c.CaseFree > 0 {
					used[c.CaseID]++
				}
			}
		})
	}
	for range min(parallel, len(free)) {
		workers.Go(func() {
			for id := range free {
				if ctx.Err() != nil {
					return
				}
				run(id)
			}
		})
	}
	workers.Wait()
	return progress, failures
}
