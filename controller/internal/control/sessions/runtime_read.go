package sessions

import (
	"context"
	"encoding/json"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/contract"
)

type HistoryQuery struct {
	View     string
	From, To int64 // Inclusive, -1 for an omitted bound.
	After    int64
}

type HistoryPage struct {
	Session                            View
	Events                             []contract.Event
	Turns                              []HistoryTurn
	From, To, TotalTurns, NextSequence int64
	Truncated                          bool
}

func (r *Repository) ReadHistory(ctx context.Context, verify VerifyViewer, id string, q HistoryQuery, now time.Time) (HistoryPage, error) {
	if !contract.EntityID(id).Valid() || q.From < -1 || q.To < -1 || q.After < 0 || q.To >= 0 && q.From > q.To {
		return HistoryPage{}, invalid("Invalid session history range.")
	}
	page := HistoryPage{Events: []contract.Event{}, Turns: []HistoryTurn{}}
	err := pgx.BeginTxFunc(ctx, r.pool, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly}, func(tx pgx.Tx) error {
		viewer, err := verify(ctx, tx)
		if err != nil {
			return err
		}
		s, err := readSession(ctx, tx, id, false)
		if err != nil {
			return err
		}
		access, err := authorizeHistory(ctx, tx, s, viewer, now)
		if err != nil {
			return err
		}
		if access.through < s.LastSeq {
			// A snapshot cannot inherit an error from a later turn.
			s.Error = ""
		}
		page.Session = viewer.LimitHistory(View{s, access.through, access.through, min(s.LastResultSeq, access.through)})
		switch q.View {
		case "events":
			return page.readEvents(ctx, tx, q, viewer)
		case "turns", "result":
			return page.readTurns(ctx, tx, q)
		default:
			return invalid("Unknown session history view.")
		}
	})
	if err != nil {
		return HistoryPage{}, err
	}
	return page, nil
}

func (p *HistoryPage) readEvents(ctx context.Context, tx pgx.Tx, q HistoryQuery, viewer Viewer) error {
	through := p.Session.LastSequence
	if q.To >= 0 {
		if q.To > through {
			return invalid("to is beyond the visible event history.")
		}
		through = q.To
	}
	p.NextSequence = max(q.After, q.From-1)
	if p.NextSequence > through || q.From > through {
		return invalid("from/after is beyond the visible event history.")
	}
	p.From, p.To = max(q.From, 0), through
	// Enforce both limits while streaming. A single event can approach 2 MiB.
	rows, err := tx.Query(ctx, `SELECT event_json FROM aib_cp_session_events
		WHERE session_id=$1 AND sequence>$2 AND sequence<=$3 ORDER BY sequence LIMIT 200`,
		p.Session.ID, p.NextSequence, through)
	if err != nil {
		return err
	}
	defer rows.Close()
	left := 512 << 10
	for rows.Next() {
		var e contract.Event
		if err := rows.Scan(&e); err != nil {
			return err
		}
		raw, err := json.Marshal(e)
		if err != nil {
			return err
		}
		if len(raw)+1 > left {
			if len(p.Events) == 0 {
				return contract.NewProblem(413, "EVENT_TOO_LARGE", "An event exceeds the read budget. Use the turns view or skip this event with after.")
			}
			break
		}
		left -= len(raw) + 1
		p.Events = append(p.Events, e)
		p.NextSequence = e.Sequence
	}
	if err := rows.Err(); err != nil {
		return err
	}
	redactHistoryMetadata(p.Events, viewer, p.Session.OwnerID)
	p.Truncated = p.NextSequence < through
	return nil
}
