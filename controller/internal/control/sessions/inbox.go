package sessions

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/contract"
)

type InboxEntry struct {
	ResumeAfterAccountFailure bool `json:"resumeAfterAccountFailure,omitempty"`

	AutoReply       bool            `json:"autoReply,omitempty"`
	Conversation    bool            `json:"conversation,omitempty"`
	Content         json.RawMessage `json:"content,omitempty"`
	Attachments     []Attachment    `json:"attachments,omitempty"`
	ExpiresAt       *time.Time      `json:"expiresAt,omitempty"`
	Message         json.RawMessage `json:"message,omitempty"`
	ID              string          `json:"id"`
	Kind            string          `json:"kind"`
	Text            string          `json:"text"`
	Source          string          `json:"source,omitempty"`
	SenderShareID   string          `json:"senderShareId,omitempty"`
	SenderUserID    string          `json:"senderUserId,omitempty"`
	SenderSessionID string          `json:"senderSessionId,omitempty"`
	SenderName      string          `json:"senderName,omitempty"`
	RootEventID     string          `json:"rootEventId,omitempty"`
	AutoHop         int             `json:"autoHop,omitempty"`
	CreatedAt       time.Time       `json:"createdAt"`
	Attributes      json.RawMessage `json:"attributes,omitempty"`
}

func (e InboxEntry) fromRuntimeSession() bool {
	return e.Source == "runtime" && e.SenderSessionID != ""
}

// Scheduled messages require dispatch-time checks or platform attribution.
// Neither automatic nor manual steering may short-circuit that path.
func scheduledOnly(source, kind string, hasAttrs, expires bool) bool {
	return expires || source == "work_case" || kind == "project_request" || kind == recoveryKind ||
		kind == "message" && (source == "resident" || source == "timer") || source == "messaging" && hasAttrs
}

func (e InboxEntry) autoSteerable() bool {
	return e.Source == "session_watch" && e.Kind == "session_watch" && e.ExpiresAt == nil
}

func (e InboxEntry) plainMessage() PreparedMessage {
	message := PreparedMessage{Text: e.Text, Payload: map[string]any{"text": e.Text}}
	if e.fromRuntimeSession() {
		// Only the Controller knows the authenticated sender. Suppress the Node's unattributed echo.
		message.Payload["controllerMessage"] = true
		message.EventData = map[string]any{"source": e.Source, "senderSessionId": e.SenderSessionID, "envelopeId": e.ID}
	}
	return message
}

func (e InboxEntry) checkReceiptHash(current, stored string) error {
	if current == stored {
		return nil
	}
	if e.fromRuntimeSession() && e.Kind == "message" && e.SenderUserID != "" {
		// Runtime receipts were already keyed by the authenticated session before
		// the envelope included its ID. Only accept the exact earlier encoding.
		e.SenderSessionID = ""
		legacy, err := json.Marshal(e)
		if err != nil {
			return err
		}
		if digest(legacy) == stored {
			return nil
		}
	}
	return conflict("INBOX_CONFLICT", "The inbox receipt already has different content.")
}

func (r *Repository) EnqueueInboxTx(ctx context.Context, tx pgx.Tx, id, receipt string, in InboxEntry, now time.Time) (InboxEntry, contract.CommittedChanges, error) {
	return r.enqueueInboxTx(ctx, tx, id, receipt, in, now, nil)
}

func (r *Repository) enqueueInboxTx(ctx context.Context, tx pgx.Tx, id, receipt string, in InboxEntry, now time.Time, reopening *Session) (InboxEntry, contract.CommittedChanges, error) {
	if in.ExpiresAt != nil {
		expires := in.ExpiresAt.UTC()
		if expires.Year() < 1 || expires.Year() > 9999 {
			return InboxEntry{}, nil, invalid("Invalid inbox expiration date.")
		}
		in.ExpiresAt = &expires
	}
	if !contract.EntityID(receipt).Valid() || len(in.Text) > 448<<10 || in.AutoHop < 0 || in.AutoHop > 15 ||
		len(in.Message) > 448<<10 || len(in.Attributes) > 448<<10 || len(in.Attributes) > 0 && !json.Valid(in.Attributes) {
		return InboxEntry{}, nil, invalid("Invalid inbox envelope.")
	}
	if in.SenderSessionID != "" && (!in.fromRuntimeSession() || !contract.EntityID(in.SenderSessionID).Valid() || len(in.Message) != 0) {
		return InboxEntry{}, nil, invalid("A session sender requires a valid runtime session ID and plain text.")
	}
	if len(in.Content) > 0 || len(in.Attachments) > 0 {
		if in.Source != "messaging" || in.Kind != "message" || len(in.Attributes) == 0 || len(in.Message) > 0 ||
			len(in.Content) > 256<<10 || !json.Valid(in.Content) || len(in.Attachments) > 16 {
			return InboxEntry{}, nil, invalid("Invalid inbound message content or attachments.")
		}
	}
	if in.Source == "work_case" {
		var attr struct {
			WorkCaseID string `json:"workCaseId"`
			WorkSeq    *int64 `json:"workSeq"`
		}
		if json.Unmarshal(in.Attributes, &attr) != nil || !contract.EntityID(attr.WorkCaseID).Valid() || len(in.Message) > 0 || attr.WorkSeq != nil && *attr.WorkSeq < 1 {
			return InboxEntry{}, nil, invalid("A Case notification requires a workCaseId and plain text.")
		}
	}
	// Receiving a notification never steers or interrupts a running turn.
	// Explicit user steering goes through SteerMessageTx or SteerInboxTx.
	s, err := readSession(ctx, tx, id, true)
	if err != nil {
		return InboxEntry{}, nil, err
	}
	in.ID, in.CreatedAt = "", time.Time{}
	canonical, err := json.Marshal(in)
	if err != nil {
		return InboxEntry{}, nil, err
	}
	hash := digest(canonical)
	var existingHash, existingID string
	err = tx.QueryRow(ctx, `SELECT payload_hash,entity_id FROM aib_cp_session_receipts
        WHERE session_id=$1 AND kind='inbox' AND receipt_id=$2`, id, receipt).Scan(&existingHash, &existingID)
	if err == nil {
		if err := in.checkReceiptHash(hash, existingHash); err != nil {
			return InboxEntry{}, nil, err
		}
		in.ID = existingID
		return in, nil, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return InboxEntry{}, nil, err
	}
	// Only the owner-message resume transaction can queue against a stopped
	// execution. Notifications and ordinary sends cannot revive it.
	if reopening != nil {
		if s.Version != reopening.Version || s.ExecutionEpoch != reopening.ExecutionEpoch || !terminal(s.Status) || s.ArchivedAt != nil {
			return InboxEntry{}, nil, conflict("SESSION_CHANGED", "The session changed before it could be resumed.")
		}
	} else if terminal(s.Status) || s.Status == "closing" || s.ArchivedAt != nil {
		return InboxEntry{}, nil, conflict("SESSION_TERMINAL", "The session has ended.")
	}
	if in.Source == "web" && s.WorkerMachineID == "" && s.Hibernated && s.Status == "running" {
		if err := recoverHibernatedSend(ctx, tx, s, now); err != nil {
			return InboxEntry{}, nil, err
		}
	}
	// Only a newly accepted owner message may release the hold. A receipt
	// replay, queued runtime notice or automatic wake must not spend quota.
	if in.ResumeAfterAccountFailure {
		if in.Source != "web" || in.SenderUserID != s.OwnerID || in.SenderShareID != "" || len(in.Message) == 0 {
			return InboxEntry{}, nil, conflict("SESSION_OWNER_REQUIRED", "An owner message is required to resume this conversation.")
		}
		if !s.AccountFailureHold {
			return InboxEntry{}, nil, conflict("SESSION_CHANGED", "The account failure has already been resolved.")
		}
		s.AccountFailureHold, s.Error = false, ""
		if err := saveSession(ctx, tx, s, now); err != nil {
			return InboxEntry{}, nil, err
		}
	}
	// Receipt replays returned above. A new arrival may rearm an exhausted
	// batch, but must not reset the retry counter during an active backoff.
	if s.residentWake != nil && s.Hibernated && s.Status == "idle" && s.residentWake.RetryAt == nil &&
		(in.ExpiresAt == nil || in.ExpiresAt.After(now)) {
		s.residentWake = &residentWake{RetryAt: &now}
		if err := saveSession(ctx, tx, s, now); err != nil {
			return InboxEntry{}, nil, err
		}
	}
	in.ID, in.CreatedAt = newID("inbox_"), now
	changes := sessionChanges(s)
	_, err = tx.Exec(ctx, `INSERT INTO aib_cp_session_inbox(session_id,id,record) VALUES($1,$2,$3)`, id, in.ID, in)
	if err != nil {
		return InboxEntry{}, nil, err
	}
	if _, err := tx.Exec(ctx, `INSERT INTO aib_cp_session_receipts(session_id,kind,receipt_id,payload_hash,entity_id) VALUES($1,'inbox',$2,$3,$4)`,
		id, receipt, hash, in.ID); err != nil {
		return InboxEntry{}, nil, err
	}
	return in, changes, nil
}

// A direct send to a reclaimed Node could mark a sleeping session running
// before the Node rejected the command. Under the session lock, only wake for
// the new envelope. Never replay the failed command.
func recoverHibernatedSend(ctx context.Context, tx pgx.Tx, s Session, now time.Time) error {
	var rejected bool
	err := tx.QueryRow(ctx, `SELECT
		coalesce((SELECT result->>'ok'='false' FROM aib_cp_commands
		 WHERE session_id=$1 AND session_epoch=$2 AND kind='message' AND NOT retired ORDER BY ord DESC LIMIT 1),false)
		AND NOT EXISTS (SELECT FROM aib_cp_commands WHERE session_id=$1 AND NOT retired AND result IS NULL)
		AND NOT EXISTS (SELECT FROM aib_cp_session_permissions WHERE session_id=$1)`, s.ID, s.ExecutionEpoch).Scan(&rejected)
	if err != nil {
		return err
	}
	if !rejected || s.turnStarted || s.CaseExecution != nil || !s.Capabilities.Resume || s.NativeSessionID == "" {
		return conflict("SESSION_BUSY", "The sleeping session has no confirmed pre-turn failure.")
	}
	s.Status = "idle"
	return saveSession(ctx, tx, s, now)
}

func (r *Repository) Inbox(ctx context.Context, id string, limit int) ([]InboxEntry, error) {
	if limit < 1 || limit > 500 {
		return nil, invalid("Invalid inbox page size.")
	}
	rows, err := r.pool.Query(ctx, inboxOrder, id, limit)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowTo[InboxEntry])
}

func (r *Repository) BindInboxTx(ctx context.Context, tx pgx.Tx, id, command string, ids []string) error {
	tag, err := tx.Exec(ctx, `UPDATE aib_cp_session_inbox SET command_id=$2 WHERE session_id=$1 AND id=ANY($3)
        AND command_id IS NULL AND EXISTS(SELECT 1 FROM aib_cp_commands WHERE id=$2 AND session_id=$1 AND kind IN ('message','steer')
          AND result IS NULL AND NOT retired)`, id, command, ids)
	if err != nil {
		return err
	}
	if tag.RowsAffected() != int64(len(ids)) {
		return conflict("INBOX_CHANGED", "A queued inbox entry is no longer available.")
	}
	return nil
}

type Watch struct {
	WatcherSessionID string    `json:"watcherSessionId"`
	CreatedAt        time.Time `json:"createdAt"`
	RootEventID      string    `json:"rootEventId,omitempty"`
	AutoHop          int       `json:"autoHop,omitempty"`
	AutomationScopes *[]string `json:"automationScopes,omitempty"`
}

func (r *Repository) Watches(ctx context.Context, id string) ([]Watch, error) {
	rows, err := r.pool.Query(ctx, `SELECT record FROM aib_cp_session_watches WHERE session_id=$1 ORDER BY watcher_session_id`, id)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowTo[Watch])
}

func (r *Repository) HasInbox(ctx context.Context, id string) (bool, error) {
	var pending bool
	err := r.pool.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM aib_cp_session_inbox WHERE session_id=$1)`, id).Scan(&pending)
	return pending, err
}

// A turn can finish before the dispatcher picks up the next queued
// instruction. A new submission should not jump ahead in that interval.
func (r *Repository) HasQueuedInstructionTx(ctx context.Context, tx pgx.Tx, id string) (bool, error) {
	var pending bool
	err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT FROM aib_cp_session_inbox
        WHERE session_id=$1 AND command_id IS NULL AND record?'message') OR `+pendingTailForkSQL, id).Scan(&pending)
	return pending, err
}

// EnqueueMessageTx accepts a user message and grants its device references to
// the current execution in the same transaction.
func (r *Repository) EnqueueMessageTx(ctx context.Context, tx pgx.Tx, previous Session, receipt string, in InboxEntry, devices []string, now time.Time) (InboxEntry, contract.CommittedChanges, error) {
	entry, changes, err := r.EnqueueInboxTx(ctx, tx, previous.ID, receipt, in, now)
	if err != nil || len(devices) == 0 {
		return entry, changes, err
	}
	current, err := readSession(ctx, tx, previous.ID, false)
	if err != nil {
		return InboxEntry{}, nil, err
	}
	if current.ExecutionEpoch != previous.ExecutionEpoch {
		return InboxEntry{}, nil, instanceChanged()
	}
	if !current.Hibernated {
		err = grantDevices(ctx, tx, current, devices)
	}
	return entry, changes, err
}

type InboxItem struct {
	Attachments     []Attachment `json:"attachments,omitempty"`
	ScheduledOnly   bool         `json:"scheduledOnly,omitempty"`
	ID              string       `json:"id"`
	Kind            string       `json:"kind"`
	Text            string       `json:"text"`
	Source          string       `json:"source"`
	SenderName      string       `json:"senderName"`
	SenderSessionID string       `json:"senderSessionId,omitempty"`
	CreatedAt       time.Time    `json:"createdAt"`
}

func (r *Repository) InboxItemsTx(ctx context.Context, tx pgx.Tx, id, owner string) ([]InboxItem, error) {
	rows, err := tx.Query(ctx, `SELECT id,record->>'kind',record->>'text',coalesce(record->>'source',''),
		coalesce(record->>'senderName',''),coalesce(record->>'senderSessionId',''),(record->>'createdAt')::timestamptz,
        record?'attributes',record?'expiresAt',
        CASE WHEN record->>'source'='web' AND record->>'kind'='message' AND record->>'senderUserId'=$2
             THEN record#>'{message,attachments}' END
		FROM aib_cp_session_inbox WHERE session_id=$1 AND command_id IS NULL
		ORDER BY (record->>'resumeAfterAccountFailure' IS DISTINCT FROM 'true'),ord`, id, owner)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (InboxItem, error) {
		var item InboxItem
		var attrs, expires bool
		err := row.Scan(&item.ID, &item.Kind, &item.Text, &item.Source, &item.SenderName, &item.SenderSessionID, &item.CreatedAt, &attrs, &expires, &item.Attachments)
		item.ScheduledOnly = scheduledOnly(item.Source, item.Kind, attrs, expires)
		return item, err
	})
}

func (r *Repository) OrderInboxTx(ctx context.Context, tx pgx.Tx, id string, ids []string) error {
	if ids == nil {
		return invalid("Provide envelopeIds.")
	}
	seen := make(map[string]bool, len(ids))
	for _, key := range ids {
		if !contract.EntityID(key).Valid() || seen[key] {
			return invalid("Envelope IDs must be valid and unique.")
		}
		seen[key] = true
	}
	if _, err := readSession(ctx, tx, id, true); err != nil {
		return err
	}
	// Finish at the existing maximum so future identity values stay behind the queue.
	_, err := tx.Exec(ctx, `WITH pending AS (
		SELECT id,ord FROM aib_cp_session_inbox WHERE session_id=$1 AND command_id IS NULL ORDER BY ord FOR UPDATE
	), ranked AS (
		SELECT p.id, max(p.ord) OVER () - count(*) OVER () +
			row_number() OVER (ORDER BY requested.pos NULLS LAST,p.ord) AS ord
		FROM pending p LEFT JOIN unnest($2::text[]) WITH ORDINALITY AS requested(id,pos) USING(id)
	)
	UPDATE aib_cp_session_inbox i SET ord=r.ord FROM ranked r
	WHERE i.session_id=$1 AND i.id=r.id AND i.ord<>r.ord`, id, ids)
	return err
}
