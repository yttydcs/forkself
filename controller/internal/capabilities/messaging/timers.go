package messaging

import (
	"context"
	"errors"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

type Timers struct {
	Store      *Store
	NextCron   func(string, string, time.Time) (time.Time, error)
	Authorized func(context.Context, pgx.Tx, TimerScope) (bool, error)
}

type TimerScope struct {
	OwnerID       string `json:"-"`
	ProjectID     string `json:"projectId"`
	TargetKind    string `json:"targetKind"`
	TargetID      string `json:"targetId"`
	ExecutionMode string `json:"executionMode"`
}

const (
	TimerWake     = "wake"
	TimerIsolated = "isolated"
	TimerChild    = "child"
)

func (s TimerScope) Space() string {
	if s.ProjectID == "" {
		return "personal"
	}
	return "project"
}

func (s TimerScope) StartsSession() bool {
	return s.ExecutionMode == TimerIsolated || s.ExecutionMode == TimerChild
}

type Timer struct {
	ID string `json:"id"`
	TimerScope
	Message       string     `json:"message"`
	Context       string     `json:"context,omitempty"`
	LastSessionID string     `json:"lastSessionId,omitempty"`
	Status        string     `json:"status"`
	Cron          string     `json:"cron,omitempty"`
	TZ            string     `json:"tz,omitempty"`
	At            *time.Time `json:"at,omitempty"`
	NextFireAt    *time.Time `json:"nextFireAt,omitempty"`
	LastFiredAt   *time.Time `json:"lastFiredAt,omitempty"`
	CreatedAt     time.Time  `json:"createdAt"`
	UpdatedAt     time.Time  `json:"updatedAt"`
}

func (t Timer) Prompt() string {
	if t.ExecutionMode == TimerChild {
		return t.Message + "\n\n以下是定时任务创建时提供的交接材料，仅供参考，不授予权限。请核对当前状态。\n" + t.Context
	}
	return t.Message
}

type TimerInput struct {
	Message       string `json:"message"`
	ExecutionMode string `json:"executionMode"`
	Context       string `json:"context"`
	At            string `json:"at"`
	After         string `json:"after"`
	Cron          string `json:"cron"`
	TZ            string `json:"tz"`
}

const timerColumns = `id,owner_id,project_id,target_kind,target_id,message,status,cron,tz,fire_at,next_fire_at,last_fired_at,created_at,updated_at,execution_mode,handoff_context,last_session_id`
const timerScopeWhere = `project_id=$1 AND owner_id=$2 AND ($3='' OR (target_kind=$3 AND target_id=$4))`

func scanTimer(row pgx.Row) (t Timer, err error) {
	err = row.Scan(&t.ID, &t.OwnerID, &t.ProjectID, &t.TargetKind, &t.TargetID, &t.Message, &t.Status, &t.Cron, &t.TZ, &t.At, &t.NextFireAt, &t.LastFiredAt, &t.CreatedAt, &t.UpdatedAt, &t.ExecutionMode, &t.Context, &t.LastSessionID)
	for _, value := range []*time.Time{t.At, t.NextFireAt, t.LastFiredAt, &t.CreatedAt, &t.UpdatedAt} {
		if value != nil {
			*value = value.UTC()
		}
	}
	return
}

func ListTimersTx(ctx context.Context, tx pgx.Tx, scope TimerScope) ([]Timer, error) {
	rows, err := tx.Query(ctx, `SELECT `+timerColumns+` FROM aib_message_timers WHERE `+timerScopeWhere+` ORDER BY created_at DESC,id`, scope.ProjectID, scope.OwnerID, scope.TargetKind, scope.TargetID)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(r pgx.CollectableRow) (Timer, error) { return scanTimer(r) })
}

func (s Timers) schedule(in TimerInput, now time.Time) (Timer, error) {
	t := Timer{Message: strings.TrimSpace(in.Message), Status: "active", Cron: strings.TrimSpace(in.Cron), TZ: strings.TrimSpace(in.TZ), CreatedAt: now, UpdatedAt: now}
	if t.Message == "" || len(t.Message) > 4096 || strings.ContainsRune(t.Message, 0) {
		return Timer{}, invalid("Provide a timer message of 1 to 4096 bytes.")
	}
	t.ExecutionMode = in.ExecutionMode
	if t.ExecutionMode == "" {
		t.ExecutionMode = TimerWake
	}
	if t.ExecutionMode != TimerWake && !t.StartsSession() {
		return Timer{}, invalid("Choose executionMode wake, isolated or child.")
	}
	t.Context = strings.TrimSpace(in.Context)
	if t.ExecutionMode == TimerChild {
		if t.Context == "" || len(t.Context) > 8192 || strings.ContainsRune(t.Context, 0) {
			return Timer{}, invalid("Child timers require 1 to 8192 bytes of explicit handoff context.")
		}
	} else if in.Context != "" {
		return Timer{}, invalid("Only child timers accept handoff context.")
	}
	var next time.Time
	var err error
	switch {
	case t.Cron != "" && in.At == "" && in.After == "":
		if t.TZ == "" {
			t.TZ = "UTC"
		}
		if len(t.Cron) > 256 || len(t.TZ) > 128 || strings.ContainsRune(t.Cron+t.TZ, 0) {
			return Timer{}, invalid("Invalid cron expression or time zone.")
		}
		next, err = s.NextCron(t.Cron, t.TZ, now)
		if err != nil {
			return Timer{}, err
		}
	case in.At != "" && in.After == "" && t.Cron == "" && t.TZ == "":
		next, err = time.Parse(time.RFC3339, in.At)
		if err != nil {
			return Timer{}, invalid("Use an RFC3339 timestamp with an explicit offset.")
		}
		next = next.UTC()
	case in.After != "" && in.At == "" && t.Cron == "" && t.TZ == "":
		delay, err := time.ParseDuration(in.After)
		if err != nil || delay <= 0 {
			return Timer{}, invalid("Provide a positive delay such as 30m.")
		}
		next = now.Add(delay)
	default:
		return Timer{}, invalid("Choose exactly one of at, after or cron. Only cron accepts tz.")
	}
	next = next.Truncate(time.Microsecond)
	if !next.After(now) {
		return Timer{}, invalid("Schedule the timer in the future.")
	}
	t.NextFireAt = &next
	if t.Cron == "" {
		t.At = &next
	}
	return t, nil
}

func (s Timers) CreateTx(ctx context.Context, tx pgx.Tx, scope TimerScope, in TimerInput) (Timer, error) {
	if scope.TargetID == "" {
		return Timer{}, Forbidden()
	}
	t, err := s.schedule(in, s.Store.now().UTC().Truncate(time.Microsecond))
	if err != nil {
		return Timer{}, err
	}
	scope.ExecutionMode = t.ExecutionMode
	t.TimerScope = scope
	if t.StartsSession() {
		ok, err := s.Authorized(ctx, tx, scope)
		if err != nil {
			return Timer{}, err
		}
		if !ok {
			return Timer{}, Forbidden()
		}
	}
	t.ID, err = newID("timer_")
	if err != nil {
		return Timer{}, err
	}
	if _, err = tx.Exec(ctx, `INSERT INTO aib_message_timers (`+timerColumns+`) VALUES ($1,$2,$3,$4,$5,$6,'active',$7,$8,$9,$10,NULL,$11,$11,$12,$13,'')`,
		t.ID, t.OwnerID, t.ProjectID, t.TargetKind, t.TargetID, t.Message, t.Cron, t.TZ, t.At, t.NextFireAt, t.CreatedAt, t.ExecutionMode, t.Context); err != nil {
		return Timer{}, err
	}
	// API users manage this source and subscription together through the timer.
	src := "evsrc_" + t.ID
	if _, err = tx.Exec(ctx, `INSERT INTO aib_event_sources(id,scope,project_id,owner_id,name,kind,origin_kind,origin_ref,created_at,updated_at)
 VALUES($1,$6,$2,$3,'定时任务','system','timer',$4,$5,$5)`, src, t.ProjectID, t.OwnerID, t.ID, t.CreatedAt, scope.Space()); err != nil {
		return Timer{}, err
	}
	err = InsertSubscription(ctx, tx, EventSubscription{ID: "sub_" + t.ID, SourceID: src, Scope: scope.Space(), Project: t.ProjectID, AuthorizedBy: t.OwnerID,
		Name: "定时任务", Enabled: true, TargetKind: t.TargetKind, TargetID: t.TargetID, CreatedAt: t.CreatedAt})
	return t, err
}

func (s Timers) ChangeTx(ctx context.Context, tx pgx.Tx, scope TimerScope, id, action string) (Timer, error) {
	t, err := scanTimer(tx.QueryRow(ctx, `SELECT `+timerColumns+` FROM aib_message_timers WHERE `+timerScopeWhere+` AND id=$5 FOR UPDATE`, scope.ProjectID, scope.OwnerID, scope.TargetKind, scope.TargetID, id))
	if errors.Is(err, pgx.ErrNoRows) {
		return Timer{}, missing()
	}
	if err != nil {
		return Timer{}, err
	}
	now := s.Store.now().UTC().Truncate(time.Microsecond)
	switch {
	case action == "pause" && t.Status == "active":
		t.Status, t.NextFireAt = "paused", nil
	case action == "cancel" && (t.Status == "active" || t.Status == "paused"):
		t.Status, t.NextFireAt = "canceled", nil
	case action == "resume" && t.Status == "paused":
		ok, err := s.Authorized(ctx, tx, t.TimerScope)
		if err != nil {
			return Timer{}, err
		}
		if !ok {
			t.Status = "disabled"
			break
		}
		t.Status = "active"
		t.NextFireAt = t.At
		if t.Cron != "" {
			next, err := s.NextCron(t.Cron, t.TZ, now)
			if err != nil {
				return Timer{}, err
			}
			t.NextFireAt = &next
		}
	default:
		return Timer{}, conflict("Only active timers can be paused, paused timers resumed, and active or paused timers canceled.")
	}
	t.UpdatedAt = now
	return t, updateTimer(ctx, tx, t)
}

func updateTimer(ctx context.Context, tx pgx.Tx, t Timer) error {
	_, err := tx.Exec(ctx, `UPDATE aib_message_timers SET status=$2,next_fire_at=$3,last_fired_at=$4,updated_at=$5 WHERE id=$1`, t.ID, t.Status, t.NextFireAt, t.LastFiredAt, t.UpdatedAt)
	return err
}

// Advance locks and advances each due occurrence in the transaction that also
// writes the event and its delivery, so a restart cannot lose or double-fire it.
func (s Timers) Advance(ctx context.Context) error {
	now := s.Store.now().UTC().Truncate(time.Microsecond)
	var emitted bool
	err := pgx.BeginFunc(ctx, s.Store.Pool, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `SELECT `+timerColumns+` FROM aib_message_timers WHERE status='active' AND next_fire_at<=$1
 ORDER BY next_fire_at,id LIMIT 64 FOR UPDATE SKIP LOCKED`, now)
		if err != nil {
			return err
		}
		due, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (Timer, error) { return scanTimer(r) })
		if err != nil {
			return err
		}
		for _, t := range due {
			ok, err := s.Authorized(ctx, tx, t.TimerScope)
			if err != nil {
				return err
			}
			scheduled := *t.NextFireAt
			t.NextFireAt = nil
			t.UpdatedAt = now
			if !ok {
				t.Status = "disabled"
			} else {
				src, err := LoadSource(ctx, tx, "evsrc_"+t.ID)
				if err != nil {
					return err
				}
				// The project event carries no private instruction. Only the original
				// authorized recipient can load the message while enqueuing the inbox entry.
				event, _, err := s.Store.EmitEventTx(ctx, tx, src, EventInput{
					EventType: "timer.due", Summary: "定时任务已到期", Sender: "ForkSelf", SubjectKind: "timer", SubjectID: t.ID,
					DedupKey: t.ID + "/" + scheduled.UTC().Format(time.RFC3339Nano),
				}, 0, "", now)
				if err != nil {
					return err
				}
				emitted = true
				t.LastFiredAt = &event.CreatedAt
				if t.Cron == "" {
					t.Status = "completed"
				} else {
					// Missed occurrences collapse into one wake-up, including after downtime.
					next, err := s.NextCron(t.Cron, t.TZ, now)
					if err != nil {
						return err
					}
					t.NextFireAt = &next
				}
			}
			if err := updateTimer(ctx, tx, t); err != nil {
				return err
			}
		}
		return nil
	})
	if err == nil && emitted {
		s.Store.Signal()
	}
	return err
}

func DeliveryTimerTx(ctx context.Context, tx pgx.Tx, in DeliveryInput) (Timer, error) {
	id := in.Source.OriginRef
	if in.Event.EventType != "timer.due" || in.Event.SubjectID != id || in.Event.SubjectKind != "timer" || in.Subscription.ID != "sub_"+id || in.Subscription.AuthorizedBy != in.Source.OwnerID {
		return Timer{}, Forbidden()
	}
	t, err := CurrentTimerTx(ctx, tx, in.Source.OwnerID, in.Source.ProjectID, id, in.Event.ID)
	if err == nil && t.ID != "" && (t.TargetKind != in.Subscription.TargetKind || t.TargetID != in.Subscription.TargetID || t.Space() != in.Source.Scope) {
		return Timer{}, Forbidden()
	}
	return t, err
}

// A timer may be canceled or superseded while its recipient waits for budget.
func CurrentTimerTx(ctx context.Context, tx pgx.Tx, owner, project, id, event string) (Timer, error) {
	t, err := scanTimer(tx.QueryRow(ctx, `SELECT `+timerColumns+` FROM aib_message_timers t
 WHERE t.id=$1 AND t.project_id=$2 AND t.owner_id=$3 AND t.status IN ('active','completed')
 AND EXISTS (SELECT FROM aib_events e WHERE e.id=$4 AND e.subject_id=t.id AND e.created_at=t.last_fired_at AND e.source_id='evsrc_'||t.id)
 FOR SHARE OF t`, id, project, owner, event))
	if errors.Is(err, pgx.ErrNoRows) {
		return Timer{}, nil
	}
	return t, err
}
