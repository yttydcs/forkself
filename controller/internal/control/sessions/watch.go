package sessions

import (
	"context"
	"encoding/json"
	"fmt"
	"sort"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/contract"
)

func (r *Repository) PutWatchTx(ctx context.Context, tx pgx.Tx, id string, w Watch) error {
	_, err := r.RegisterWatchTx(ctx, tx, id, w)
	return err
}

// Register against the next outcome, never an old turn still in the outbox.
// The source lock serializes this boundary with production of its events.
func (r *Repository) RegisterWatchTx(ctx context.Context, tx pgx.Tx, id string, w Watch) (string, error) {
	if id == w.WatcherSessionID || !contract.EntityID(id).Valid() || !contract.EntityID(w.WatcherSessionID).Valid() || w.AutoHop < 0 || w.AutoHop > 15 {
		return "", invalid("Invalid session watch.")
	}
	pair := []string{id, w.WatcherSessionID}
	sort.Strings(pair)
	var target, watcher Session
	for _, sid := range pair {
		s, err := readSession(ctx, tx, sid, true)
		if err != nil {
			return "", err
		}
		if sid == id {
			target = s
		} else {
			watcher = s
		}
	}
	if watcher.OwnerID != target.OwnerID || watcher.ProjectID != target.ProjectID || target.ResidentScope == "system" && watcher.ResidentScope != "system" {
		return "", contract.NewProblem(403, "RUNTIME_SCOPE_DENIED", "The watcher cannot read this session.")
	}
	if terminal(watcher.Status) || watcher.Status == "closing" || watcher.ArchivedAt != nil {
		return "", conflict("SESSION_TERMINAL", "The watching session has ended.")
	}
	state := "watching"
	switch {
	case terminal(target.Status) || target.ArchivedAt != nil:
		return "already_stopped", nil
	case target.Status == "idle":
		// A delegated session becomes idle between open and its first prompt.
		var pending bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT FROM aib_cp_session_inbox WHERE session_id=$1 AND command_id IS NULL)`, id).Scan(&pending); err != nil {
			return "", err
		}
		if !pending {
			return "already_idle", nil
		}
	case target.Status == "waiting_permission":
		state = "already_waiting_permission"
	}
	// Legacy rows had no delivery semantics. Only an explicit new registration
	// opts them in, so an upgrade never wakes historical conversations.
	_, err := tx.Exec(ctx, `INSERT INTO aib_cp_session_watches(session_id,watcher_session_id,record)
		VALUES($1,$2,$3::jsonb || jsonb_build_object('afterOrd',(SELECT coalesce(max(ord),0) FROM aib_cp_session_message_outbox)))
		ON CONFLICT(session_id,watcher_session_id) DO UPDATE SET record=excluded.record`, id, w.WatcherSessionID, w)
	return state, err
}

type watchNotice struct {
	SessionID string `json:"sessionId"`
	RequestID string `json:"requestId,omitempty"`
}

// Local stops and failed commands may have no matching Node event. A close
// during account failover is temporary until the switch itself fails.
func queueWatchStop(ctx context.Context, tx pgx.Tx, s Session, key string, now time.Time) error {
	var notify bool
	if err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT FROM aib_cp_session_watches WHERE session_id=$1 AND record ? 'afterOrd')
		AND NOT EXISTS(SELECT FROM aib_cp_session_account_switches WHERE session_id=$1 AND execution_epoch=$2 AND status='pending')`,
		s.ID, s.ExecutionEpoch).Scan(&notify); err != nil || !notify {
		return err
	}
	return queueMessageChange(ctx, tx, s, key, "session_cancel", map[string]any{"status": s.Status}, now)
}

// NotifyWatchesTx runs in the same transaction as outbox acknowledgement.
// Permissions are advisory. Only a turn outcome or stopped execution consumes
// the watch, even when the recipient is busy or sleeping.
func (r *Repository) NotifyWatchesTx(ctx context.Context, tx pgx.Tx, row MessageOutboxRow, now time.Time) (contract.CommittedChanges, error) {
	var event struct {
		Kind, Key, Status, RequestID string
	}
	if err := json.Unmarshal(row.Payload, &event); err != nil {
		return nil, err
	}
	notice := watchNotice{SessionID: row.SessionID}
	var outcome string
	switch event.Kind {
	case "permission_open":
		notice.RequestID = event.RequestID
		outcome = "waiting_permission"
	case "session.turn.completed":
		outcome = "completed"
	case "session.turn.interrupted":
		outcome = "interrupted"
	case "session.turn.canceled":
		outcome = "canceled"
	case "session.failed":
		outcome = "error"
	case "session_cancel":
		if !terminal(event.Status) {
			return nil, nil
		}
		outcome = event.Status
	default:
		return nil, nil
	}
	rows, err := tx.Query(ctx, `SELECT w.watcher_session_id FROM aib_cp_session_watches w
		JOIN aib_cp_sessions p ON p.id=w.watcher_session_id
		WHERE w.session_id=$1 AND (w.record->>'afterOrd')::bigint<$2 AND p.id<>w.session_id
		AND p.owner_id=$3 AND p.project_id=$4 AND ($5<>'system' OR p.meta#>>'{session,residentScope}'='system')
		AND p.archived_at IS NULL AND p.status NOT IN ('closed','error','interrupted','closing')
		AND ($6='' OR EXISTS(SELECT FROM aib_cp_session_permissions WHERE session_id=w.session_id AND request_id=$6))
		ORDER BY p.id FOR UPDATE OF p,w`, row.SessionID, row.Ord, row.OwnerID, row.ProjectID, row.Scope, notice.RequestID)
	if err != nil {
		return nil, err
	}
	recipients, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		return nil, err
	}
	if outcome != "waiting_permission" {
		if _, err := tx.Exec(ctx, `DELETE FROM aib_cp_session_watches WHERE session_id=$1 AND (record->>'afterOrd')::bigint<$2`, row.SessionID, row.Ord); err != nil {
			return nil, err
		}
	}
	data, err := json.Marshal(notice)
	if err != nil {
		return nil, err
	}
	text := fmt.Sprintf("Session %s: %s. Verify the result with forkself session read %s --view result.", row.SessionID, outcome, row.SessionID)
	key := event.Key
	if outcome == "waiting_permission" {
		text = fmt.Sprintf("Session %s is waiting for permission. This notification does not grant approval authority.", row.SessionID)
		key = "permission:" + notice.RequestID
	}
	var changes contract.CommittedChanges
	for _, id := range recipients {
		receipt := digest([]byte("session_watch\n" + row.SessionID + "\n" + event.Kind + "\n" + key + "\n" + id))
		_, added, err := r.EnqueueInboxTx(ctx, tx, id, receipt, InboxEntry{Kind: "session_watch", Source: "session_watch",
			SenderUserID: row.OwnerID, SenderName: "会话通知", Text: text, Attributes: data}, now)
		if err != nil {
			return nil, err
		}
		changes = append(changes, added...)
	}
	return changes, nil
}

func currentWatchNotice(ctx context.Context, tx pgx.Tx, s Session, entry InboxEntry) (bool, error) {
	var notice watchNotice
	if err := json.Unmarshal(entry.Attributes, &notice); err != nil {
		return false, err
	}
	var live bool
	err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT FROM aib_cp_sessions t WHERE t.id=$1 AND t.owner_id=$2 AND t.project_id=$3
		AND (t.meta#>>'{session,residentScope}' IS DISTINCT FROM 'system' OR $4='system')
		AND ($5='' OR EXISTS(SELECT FROM aib_cp_session_permissions WHERE session_id=t.id AND request_id=$5)))`,
		notice.SessionID, s.OwnerID, s.ProjectID, s.ResidentScope, notice.RequestID).Scan(&live)
	return live, err
}
