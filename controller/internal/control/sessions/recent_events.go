package sessions

import (
	"context"
	"encoding/json"
	"slices"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/contract"
)

type RecentEventPage struct {
	contract.EventPage
	HasEarlier        bool     `json:"hasEarlier"`
	PartialTurn       bool     `json:"partialTurn"`
	PendingRequestIDs []string `json:"pendingRequestIds,omitempty"`
}

// RecentEvents reads the visible tail when before is zero. Older pages use the
// first sequence of the page already displayed as an exclusive upper bound.
func (r *Repository) RecentEvents(ctx context.Context, verify VerifyViewer, id string, before int64, limit int, now time.Time) (RecentEventPage, error) {
	return r.eventPage(ctx, verify, id, before, limit, now, true)
}

const (
	recentTurns = 3
	recentBytes = 2 << 20
)

func (p *RecentEventPage) readRecent(ctx context.Context, tx pgx.Tx, s Session, viewer Viewer, before int64, limit int) error {
	through := p.HighWater
	if before != 0 {
		through = before - 1
	}
	rows, err := tx.Query(ctx, `SELECT event_json FROM aib_cp_session_events
		WHERE session_id=$1 AND sequence<=$2 ORDER BY sequence DESC LIMIT $3`, s.ID, through, limit+1)
	if err != nil {
		return err
	}
	defer rows.Close()
	remaining, turns, complete := recentBytes, 0, 0
	for rows.Next() {
		if len(p.Events) == limit || turns == recentTurns {
			p.HasEarlier = true
			break
		}
		var raw []byte
		if err := rows.Scan(&raw); err != nil {
			return err
		}
		// Allow a single large event so that paging can always make progress.
		if len(raw) > remaining && len(p.Events) > 0 {
			p.HasEarlier = true
			break
		}
		var e contract.Event
		if err := json.Unmarshal(raw, &e); err != nil {
			return err
		}
		remaining -= len(raw)
		p.Events = append(p.Events, e)
		if e.Type == "user_message" {
			turns++
			complete = len(p.Events)
		}
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	if p.HasEarlier {
		if complete > 0 {
			p.Events = p.Events[:complete]
		} else {
			// A long turn may span several pages. Prefer a complete message or
			// tool boundary to the middle of a streamed Markdown block.
			p.PartialTurn = true
			for i := len(p.Events) - 1; i >= len(p.Events)/2; i-- {
				if p.Events[i].Type == "assistant_message" || p.Events[i].Type == "tool_call" {
					p.Events = p.Events[:i+1]
					break
				}
			}
		}
	}
	slices.Reverse(p.Events)
	// Concurrent approval requests can predate the visible tail. Only the owner
	// needs live request IDs; a shared snapshot must never reveal newer state.
	if before == 0 && p.HasEarlier && s.Status == "waiting_permission" && viewer.UserID != "" && viewer.UserID == s.OwnerID && viewer.ViewToken == "" {
		pending, err := tx.Query(ctx, `SELECT request_id FROM aib_cp_session_permissions WHERE session_id=$1 ORDER BY request_id`, s.ID)
		if err != nil {
			return err
		}
		p.PendingRequestIDs, err = pgx.CollectRows(pending, pgx.RowTo[string])
		return err
	}
	return nil
}
