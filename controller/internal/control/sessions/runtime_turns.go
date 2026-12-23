package sessions

import (
	"context"
	"encoding/json"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/contract"
)

// Project just the turn boundaries before fetching message bodies. As in the
// dashboard transcript, a subsequent native_session may be preceded by a
// replay of earlier messages after a stopped session.
const turnStartsSQL = `
WITH history AS (
	SELECT sequence, event_json->>'type' AS kind, starts_with(event_id,'controller_') AS controller,
		event_json#>>'{data,status}' AS status
	FROM aib_cp_session_events WHERE session_id=$1 AND sequence<=$2
		AND event_json#>>'{data,replay}' IS DISTINCT FROM 'true'
), boundaries AS (
	SELECT sequence,kind,lag(sequence) OVER w AS previous,
		lag(controller OR (kind='status' AND status NOT IN ('running','waiting_permission'))) OVER w AS stopped,
		count(*) FILTER (WHERE kind='native_session') OVER w AS opens
	FROM history WHERE controller OR kind IN ('native_session','status','file_delivery','file_delivery_link')
	WINDOW w AS (ORDER BY sequence)
), replay AS (
	SELECT coalesce(range_agg(int8range(previous,sequence,'()')),'{}') AS skipped
	FROM boundaries WHERE kind='native_session' AND opens>1 AND stopped
), visible AS (
	SELECT sequence,kind FROM history,replay WHERE NOT (sequence <@ skipped)
		AND kind IN ('user_message','assistant_message','assistant_delta','error','permission_request')
), starts AS (
	SELECT sequence FROM visible WHERE kind='user_message'
	UNION ALL
	SELECT sequence FROM (SELECT * FROM visible ORDER BY sequence LIMIT 1) first_event
	WHERE kind<>'user_message'
)
SELECT total, skipped::text, ARRAY(
	SELECT sequence FROM starts ORDER BY sequence
	OFFSET greatest(0,CASE WHEN $3::bigint<0 THEN total+$3 ELSE $3-1 END) LIMIT 51
) FROM (SELECT count(*) AS total FROM starts) counts, replay`

func (p *HistoryPage) readTurns(ctx context.Context, tx pgx.Tx, q HistoryQuery) error {
	first := max(1, q.From)
	switch {
	case q.View == "result":
		first = -1
	case q.From < 0 && q.To < 0:
		first = -10
	}
	var starts []int64
	var skipped string
	if err := tx.QueryRow(ctx, turnStartsSQL, p.Session.ID, p.Session.LastSequence, first).
		Scan(&p.TotalTurns, &skipped, &starts); err != nil {
		return err
	}
	if first < 0 {
		first = max(1, p.TotalTurns+first+1)
		p.Truncated = q.View != "result" && first > 1
	}
	last := p.TotalTurns
	if q.View != "result" && q.To >= 0 {
		last = min(q.To, last)
	}
	if len(starts) == 0 || last < first {
		if p.TotalTurns > 0 && first > p.TotalTurns {
			p.From, p.To = first, p.TotalTurns
		}
		return nil
	}
	if last-first >= 50 {
		last = first + 49
		p.Truncated = true
	}
	through := p.Session.LastSequence
	if last < p.TotalTurns {
		through = starts[last-first+1] - 1
	}
	rows, err := tx.Query(ctx, `SELECT sequence, event_id, event_json->>'type', coalesce(event_json->>'createdAt',''),
		CASE event_json->>'type'
			WHEN 'error' THEN left(coalesce(nullif(event_json->>'text',''),event_json#>>'{data,message}',''),4001)
			WHEN 'status' THEN coalesce(event_json#>>'{data,turnOutcome}',
				CASE WHEN event_json#>>'{data,turnFailed}'='true' THEN 'error' ELSE event_json#>>'{data,status}' END,'')
			WHEN 'user_message' THEN left(coalesce(event_json->>'text',''),8001)
			WHEN 'assistant_delta' THEN coalesce(event_json->>'text','')
			WHEN 'assistant_message' THEN coalesce(event_json->>'text','')
			ELSE '' END,
		coalesce(event_json#>>'{data,phase}','')
		FROM aib_cp_session_events
		WHERE session_id=$1 AND sequence BETWEEN $2 AND $3 AND NOT (sequence <@ $4::text::int8multirange)
			AND event_json#>>'{data,replay}' IS DISTINCT FROM 'true'
			AND event_json->>'type' IN ('user_message','assistant_message','assistant_delta','error','status','tool_call','tool_result','permission_request')
		ORDER BY sequence`, p.Session.ID, starts[0], through, skipped)
	if err != nil {
		return err
	}
	defer rows.Close()
	var turn turnBuilder
	for rows.Next() {
		var e contract.Event
		var phase string
		if err := rows.Scan(&e.Sequence, &e.EventID, &e.Type, &e.CreatedAt, &e.Text, &phase); err != nil {
			return err
		}
		e.SessionID = p.Session.ID
		if e.Type == "user_message" && turn.Turn != 0 {
			p.finishTurn(turn, e.Sequence-1, q)
			turn = turnBuilder{}
		}
		if turn.Turn == 0 {
			turn.Turn, turn.FromSequence, turn.Status = first+int64(len(p.Turns)), e.Sequence, "completed"
		}
		turn.add(e, phase)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	if turn.Turn != 0 {
		p.finishTurn(turn, through, q)
	}
	return p.budgetTurns(q)
}

type HistoryTurn struct {
	Turn                  int64  `json:"turn"`
	Status                string `json:"status"`
	FromSequence          int64  `json:"fromSequence"`
	ToSequence            int64  `json:"toSequence"`
	User                  string `json:"user,omitempty"`
	Assistant             string `json:"assistant,omitempty"`
	Error                 string `json:"error,omitempty"`
	user, answer, failure contract.Event
}

type turnBuilder struct {
	HistoryTurn
	deltas []byte
}

const resultBytes = 256 << 10

func (t *turnBuilder) add(e contract.Event, phase string) {
	switch e.Type {
	case "user_message":
		t.user = e
	case "assistant_delta", "assistant_message":
		if phase == "commentary" || phase == "analysis" {
			t.deltas, t.answer = nil, contract.Event{}
			return
		}
		if e.Type == "assistant_delta" {
			// Some adapters only stream deltas. Keep enough for a UTF-8 safe cut.
			if left := resultBytes + 1 - len(t.deltas); left > 0 {
				t.deltas = append(t.deltas, e.Text[:min(len(e.Text), left)]...)
			}
			e.Type, e.Text = "assistant_message", ""
		} else {
			if strings.TrimSpace(e.Text) == "" {
				return
			}
			t.deltas = nil
		}
		t.answer, t.failure = e, contract.Event{}
		if t.Status == "error" {
			t.Status = "completed"
		}
	case "tool_call", "tool_result", "permission_request":
		// An assistant message introducing a tool call is not a conclusion.
		t.deltas, t.answer = nil, contract.Event{}
	case "error":
		t.deltas, t.answer = nil, contract.Event{}
		t.Status, t.failure = "error", e
	case "status":
		switch e.Text {
		case "interrupted", "canceled", "error":
			t.Status = e.Text
		}
	}
}

func (p *HistoryPage) finishTurn(b turnBuilder, end int64, q HistoryQuery) {
	t := b.HistoryTurn
	t.ToSequence = end
	if t.Turn == p.TotalTurns && p.Session.LastSequence == p.Session.LastSeq {
		switch p.Session.Status {
		case "opening", "running", "closing", "waiting_permission", "interrupted", "error":
			t.Status = p.Session.Status
		}
		if t.Status == "error" && t.failure.Text == "" {
			t.failure.Text = p.Session.Error
		}
	}
	switch t.Status {
	case "opening", "running", "closing", "waiting_permission", "error", "canceled":
		t.answer = contract.Event{}
	default:
		if len(b.deltas) > 0 {
			t.answer.Text = string(b.deltas)
		}
	}
	t.User, t.Assistant, t.Error = t.user.Text, t.answer.Text, t.failure.Text
	t.user.Text, t.answer.Text, t.failure.Text = "", "", ""
	if q.View == "result" {
		t.User = p.clipRunes(t.User, 8000)
		if len(t.Assistant) > resultBytes {
			cut := resultBytes - len("…")
			for !utf8.RuneStart(t.Assistant[cut]) {
				cut--
			}
			t.Assistant = t.Assistant[:cut] + "…"
			p.Truncated = true
		}
	} else {
		t.User, t.Assistant = p.clipRunes(t.User, 6000), p.clipRunes(t.Assistant, 24000)
	}
	t.Error = p.clipRunes(t.Error, 4000)
	p.Turns = append(p.Turns, t)
}

func (p *HistoryPage) clipRunes(text string, limit int) string {
	for i := range text {
		if limit == 0 {
			p.Truncated = true
			return text[:i] + "…"
		}
		limit--
	}
	return text
}

func (t HistoryTurn) events() []contract.Event {
	events := make([]contract.Event, 0, 2)
	t.user.Text, t.answer.Text, t.failure.Text = t.User, t.Assistant, t.Error
	for _, e := range []contract.Event{t.user, t.answer, t.failure} {
		if e.Sequence != 0 {
			events = append(events, e)
		}
	}
	return events
}

func (p *HistoryPage) budgetTurns(q HistoryQuery) error {
	if q.From < 0 {
		slices.Reverse(p.Turns)
	}
	left := 480 << 10
	if q.View == "result" {
		left = 960 << 10
	}
	for i, t := range p.Turns {
		raw, err := json.Marshal(t)
		if err != nil {
			return err
		}
		events, err := json.Marshal(t.events())
		if err != nil {
			return err
		}
		if len(raw)+len(events)+1 > left {
			p.Truncated = true
			if i == 0 {
				return contract.NewProblem(413, "TURN_TOO_LARGE", "The encoded turn exceeds the read budget.")
			}
			p.Turns = p.Turns[:i]
			break
		}
		left -= len(raw) + len(events) + 1
	}
	if q.From < 0 {
		slices.Reverse(p.Turns)
	}
	for _, t := range p.Turns {
		p.Events = append(p.Events, t.events()...)
	}
	if len(p.Turns) > 0 {
		p.From, p.To = p.Turns[0].Turn, p.Turns[len(p.Turns)-1].Turn
	}
	return nil
}
