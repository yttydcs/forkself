package sessions

import (
	"context"

	"github.com/yttydcs/forkself/controller/internal/pgutil"
)

// RuntimeViewer is constructed after the runtime token and target scope have
// been checked. A zero cutoff is an empty snapshot, not a live conversation.
func (s Session) RuntimeViewer() Viewer {
	v := Viewer{UserID: s.OwnerID}
	if s.HandoffMode == "handoff" || s.HandoffMode == "branch" {
		v.historySource, v.historyThrough = s.HandoffFromSessionID, s.HandoffUpToSequence
	}
	return v
}

// LimitHistory applies only to an already authorized view. Returning the live
// title, error, native thread or work status could disclose a later turn.
func (v Viewer) LimitHistory(source View) View {
	if v.historySource == "" || v.historySource != source.ID {
		return source
	}
	through := min(source.LastSequence, v.historyThrough)
	return View{
		Session: Session{
			ID: source.ID, OwnerID: source.OwnerID, ProjectID: source.ProjectID,
			MachineID: source.MachineID, HarnessID: source.HarnessID, Status: "snapshot",
			Details: Details{Title: source.ID},
		},
		LastSequence: through, EventCount: through, LastResultSequence: min(through, source.LastResultSequence),
	}
}

// Opening a session already writes events before the first prompt. Check for
// an actual message, including one sent while the new session was opening.
func (r *Repository) HasUserMessage(ctx context.Context, id string) (bool, error) {
	var sent bool
	err := pgutil.Executor(ctx, r.pool).QueryRow(ctx, `SELECT EXISTS(
		SELECT FROM aib_cp_session_events WHERE session_id=$1 AND event_json->>'type'='user_message'
		AND event_json#>>'{data,replay}' IS DISTINCT FROM 'true')`, id).Scan(&sent)
	return sent, err
}
