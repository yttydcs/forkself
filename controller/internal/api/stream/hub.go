// Package stream serves the browser's multiplexed control-plane stream.
package stream

import (
	"context"
	"sync"
	"time"

	"github.com/yttydcs/forkself/controller/internal/contract"
)

const (
	connectionLimit   = 512
	subscriptionLimit = 32
	sendBuffer        = 128
	pageSize          = 200
	overviewCapacity  = 2048
	overviewDelay     = 150 * time.Millisecond
)

type Actor struct {
	UserID       string
	CredentialID string
	ExpiresAt    time.Time
}

type Hint struct {
	Kind string `json:"kind"`
	ID   string `json:"id"`
	Seq  int64  `json:"seq"`
}
type Overview struct {
	Hints    []Hint `json:"hints,omitempty"`
	Machines bool   `json:"machines"`
	Sessions bool   `json:"sessions"`
}

type Reader interface {
	ReadEvents(context.Context, Actor, string, string, int64, int) (contract.EventPage, error)
	ReadOverview(context.Context, Actor, contract.CommittedChanges) (Overview, error)
}

type Hub struct {
	reader       Reader
	mu           sync.Mutex
	closed       bool
	clients      map[*client]struct{}
	byUser       map[string]map[*client]struct{}
	byCredential map[string]map[<-chan struct{}]context.CancelFunc
	bySession    map[string]map[*subscription]struct{}
	overview     map[*client]struct{}
	pending      map[changeKey]contract.Change
	timer        *time.Timer
}

type changeKey struct {
	kind string
	id   contract.EntityID
}

func NewHub(reader Reader) *Hub {
	return &Hub{reader: reader, clients: map[*client]struct{}{}, byUser: map[string]map[*client]struct{}{},
		byCredential: map[string]map[<-chan struct{}]context.CancelFunc{}, bySession: map[string]map[*subscription]struct{}{},
		overview: map[*client]struct{}{}, pending: map[changeKey]contract.Change{}}
}

func indexClient(index map[string]map[*client]struct{}, key string, c *client) {
	if index[key] == nil {
		index[key] = map[*client]struct{}{}
	}
	index[key][c] = struct{}{}
}

func removeClient(index map[string]map[*client]struct{}, key string, c *client) {
	delete(index[key], c)
	if len(index[key]) == 0 {
		delete(index, key)
	}
}

func (h *Hub) register(c *client) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.closed || len(h.clients) >= connectionLimit {
		return false
	}
	h.clients[c] = struct{}{}
	indexClient(h.byUser, c.actor.UserID, c)
	h.trackCredentialLocked(c.actor.CredentialID, c.ctx, c.cancel)
	return true
}

func (h *Hub) unregister(c *client) {
	h.mu.Lock()
	defer h.mu.Unlock()
	delete(h.clients, c)
	delete(h.overview, c)
	removeClient(h.byUser, c.actor.UserID, c)
	h.untrackCredentialLocked(c.actor.CredentialID, c.ctx)
	for _, sub := range c.sessions {
		h.removeSubscriptionLocked(sub)
	}
}

func (h *Hub) removeSubscriptionLocked(sub *subscription) {
	delete(h.bySession[sub.id], sub)
	if len(h.bySession[sub.id]) == 0 {
		delete(h.bySession, sub.id)
	}
	delete(sub.client.sessions, sub.id)
	sub.cancel()
}

func (h *Hub) replace(c *client, cursors map[string]int64, tokens map[string]string, overview *bool) {
	created := make([]*subscription, 0, len(cursors))
	h.mu.Lock()
	if h.closed || c.ctx.Err() != nil {
		h.mu.Unlock()
		return
	}
	// Older clients send the whole set again as each page arrives. An
	// identical request still means an explicit replay, including empty pages.
	same := len(cursors) == len(c.sessions)
	for id, sub := range c.sessions {
		if after, ok := cursors[id]; !ok || sub.requested != after || sub.viewToken != tokens[id] {
			same = false
			break
		}
	}
	for id, sub := range c.sessions {
		if after, ok := cursors[id]; !same && ok && sub.viewToken == tokens[id] && sub.ctx.Err() == nil &&
			sub.requested <= after && after <= sub.offered {
			sub.requested = after
			continue
		}
		h.removeSubscriptionLocked(sub)
	}
	if overview != nil {
		if *overview {
			h.overview[c] = struct{}{}
		} else {
			delete(h.overview, c)
		}
	}
	for id, after := range cursors {
		if c.sessions[id] != nil {
			continue
		}
		ctx, cancel := context.WithCancel(c.ctx)
		s := &subscription{
			client: c, ctx: ctx, cancel: cancel, id: id, viewToken: tokens[id], wake: make(chan struct{}, 1),
			after: after, requested: after, offered: after,
		}
		c.sessions[id] = s
		if h.bySession[id] == nil {
			h.bySession[id] = map[*subscription]struct{}{}
		}
		h.bySession[id][s] = struct{}{}
		created = append(created, s)
	}
	h.mu.Unlock()
	// Registration precedes the initial PG snapshot. Commits during that read
	// leave a coalesced wake, even if the page has already advanced past it.
	for _, sub := range created {
		go sub.run()
	}
}

func wake(ch chan struct{}) {
	select {
	case ch <- struct{}{}:
	default:
	}
}

func (h *Hub) Publish(changes contract.CommittedChanges) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.closed {
		return
	}
	for _, v := range changes {
		switch v.Kind {
		case "session_events":
			for s := range h.bySession[string(v.ID)] {
				s.high = max(s.high, v.LastSequence)
				wake(s.wake)
			}
		case "session_access_revoked", "resident_session_replaced":
			for s := range h.bySession[string(v.ID)] {
				s.client.stop()
			}
		case "workspace_layout", "question", "preview_session_personal":
			// Private changes never enter the site-wide overview queue.
			key := changeKey{v.Kind, v.ID}
			for c := range h.byUser[string(v.ID)] {
				if _, subscribed := h.overview[c]; !subscribed || c.overviewPending[key].LastSequence >= v.LastSequence {
					continue
				}
				c.overviewPending[key] = v
				wake(c.overviewWake)
			}
		case "machine", "session", "case", "draft", "work_case", "work_project", "preview_session_project":
			if len(h.overview) > 0 {
				if len(h.pending) >= overviewCapacity {
					for c := range h.overview {
						c.stop()
					}
					clear(h.pending)
				} else {
					h.pending[changeKey{v.Kind, v.ID}] = v
				}
			}
		}
	}
	if len(h.pending) > 0 && h.timer == nil {
		h.timer = time.AfterFunc(overviewDelay, h.flush)
	}
}

func (h *Hub) flush() {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.timer = nil
	if h.closed {
		return
	}
	for c := range h.overview {
		if len(c.overviewPending)+len(h.pending) > overviewCapacity {
			c.stop()
			continue
		}
		for key, v := range h.pending {
			c.overviewPending[key] = v
		}
		wake(c.overviewWake)
	}
	clear(h.pending)
}

// RevokeUser detaches a user's live sockets when project membership changes.
func (h *Hub) RevokeUser(user string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	for c := range h.byUser[user] {
		c.stop()
	}
}

func (h *Hub) RevokeCredential(credential string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	for _, cancel := range h.byCredential[credential] {
		cancel()
	}
}

func (h *Hub) Close() {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.closed = true
	if h.timer != nil {
		h.timer.Stop()
		h.timer = nil
	}
	for _, group := range h.byCredential {
		for _, cancel := range group {
			cancel()
		}
	}
	clear(h.pending)
}
