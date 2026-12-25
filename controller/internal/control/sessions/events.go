package sessions

import (
	"context"
	"encoding/json"
	"errors"
	"maps"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/contract"
	"github.com/yttydcs/forkself/controller/internal/pgutil"
)

type Ingest struct {
	Events           []contract.IncomingEvent `json:"events"`
	ExpectedSequence *int64                   `json:"expectedSequence,omitempty"`
}

type AppendResult struct {
	LastSeq, LastResultSeq int64
	Changes                contract.CommittedChanges
}

type proposedEvent struct {
	value contract.IncomingEvent
	hash  string
}

func prepareEvents(in Ingest) ([]proposedEvent, error) {
	if in.Events == nil || len(in.Events) > 128 || in.ExpectedSequence != nil && *in.ExpectedSequence < 0 {
		return nil, invalid("Invalid event batch or expected sequence.")
	}
	result := make([]proposedEvent, 0, len(in.Events))
	size := 0
	for _, e := range in.Events {
		e.Text = strings.Map(func(r rune) rune {
			if unicode.IsControl(r) && r != '\n' && r != '\r' && r != '\t' {
				return -1
			}
			return r
		}, e.Text)
		if !contract.EntityID(e.EventID).Valid() || !utf8.ValidString(e.Text) || utf8.RuneCountInString(e.Text) > 100000 {
			return nil, invalid("Each event needs a valid eventId and bounded text.")
		}
		if e.CreatedAt != "" {
			if _, err := time.Parse(time.RFC3339Nano, e.CreatedAt); err != nil {
				return nil, invalid("Event createdAt must be RFC3339.")
			}
		}
		switch e.Type {
		case "status", "native_session", "capabilities", "context_usage", "token_usage", "permission_request", "permission_resolved",
			"question_request", "question_canceled",
			"worktree_ready", "worktree_not_needed", "error", "assistant_delta", "assistant_message", "tool_call", "tool_result", "user_message", "notice", "file_delivery", "file_delivery_link":
		default:
			return nil, invalid("Unknown session event type.")
		}
		b, err := json.Marshal(e)
		size += len(b)
		if err != nil || size > 2<<20 {
			return nil, invalid("Invalid or oversized event data.")
		}
		result = append(result, proposedEvent{e, digest(b)})
	}
	return result, nil
}

func (r *Repository) Append(ctx context.Context, node Node, id string, in Ingest, now time.Time) (AppendResult, error) {
	for _, e := range in.Events {
		if _, claimed := e.Data["attachments"]; e.Type == "file_delivery" || e.Type == "file_delivery_link" || claimed && e.Type != "user_message" {
			return AppendResult{}, invalid("File deliveries are Controller events.")
		}
		if e.Type == "status" {
			for _, field := range []string{"actor", "actorSessionId", "turnOutcome"} {
				if _, claimed := e.Data[field]; claimed {
					return AppendResult{}, invalid("The Controller assigns turn outcome and actor.")
				}
			}
			if v, ok := e.Data["turnInterrupted"]; ok {
				command, _ := e.Data["turnCommandId"].(string)
				if _, valid := v.(bool); !valid || v == true && (e.Data["status"] != "idle" || e.Data["turnFailed"] == true || !contract.EntityID(command).Valid()) {
					return AppendResult{}, invalid("An interrupted turn requires idle, turnCommandId and no failure.")
				}
			}
			if v, ok := e.Data["interruptCommandId"]; ok {
				if id, valid := v.(string); !valid || id != "" && !contract.EntityID(id).Valid() || e.Data["turnInterrupted"] != true {
					return AppendResult{}, invalid("An interruptCommandId must identify an interrupt for a stopped turn.")
				}
			}
			if v, ok := e.Data["turnFailed"]; ok {
				if _, valid := v.(bool); !valid || v == true && e.Data["status"] != "idle" {
					return AppendResult{}, invalid("A failed turn must return to idle.")
				}
			}
		}
		if _, claimed := e.Data["senderSessionId"]; claimed && e.Type == "user_message" {
			return AppendResult{}, invalid("Session sender identity is assigned by the Controller.")
		}
		if id, ok := e.Data["requestId"].(string); ok && (e.Type == "permission_request" || e.Type == "permission_resolved") && strings.HasPrefix(id, "devperm_") {
			return AppendResult{}, invalid("Device approvals are Controller events.")
		}
	}
	prepared, err := prepareEvents(in)
	if err != nil {
		return AppendResult{}, err
	}
	var result AppendResult
	err = pgutil.Transact(ctx, r.pool, func(tx pgx.Tx) error {
		if err := authorizeNode(ctx, tx, node, true); err != nil {
			return err
		}
		s, err := readSession(ctx, tx, id, true)
		if err != nil {
			return err
		}
		if err := checkExecution(s, node.Instance); err != nil {
			return err
		}
		if s.CaseExecution != nil {
			if err := checkCase(ctx, tx, s); err != nil {
				return err
			}
		}
		for _, e := range in.Events {
			if echo := e.Data["attachments"]; echo != nil {
				if err := checkAttachmentEcho(ctx, tx, id, echo); err != nil {
					return err
				}
			}
		}
		result, err = appendTx(ctx, tx, &s, prepared, in.ExpectedSequence, now)
		return err
	})
	if err != nil {
		return AppendResult{}, err
	}
	return result, nil
}

func persistedEventHash(ctx context.Context, tx pgx.Tx, session, id string) (string, bool, error) {
	var hash string
	err := tx.QueryRow(ctx, `SELECT payload_hash FROM aib_cp_session_events WHERE session_id=$1 AND event_id=$2
        UNION ALL SELECT payload_hash FROM aib_cp_session_receipts WHERE session_id=$1 AND kind='event' AND receipt_id=$2 LIMIT 1`, session, id).Scan(&hash)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", false, nil
	}
	return hash, err == nil, err
}

func recordEventReceipt(ctx context.Context, tx pgx.Tx, session string, event proposedEvent) error {
	_, err := tx.Exec(ctx, `INSERT INTO aib_cp_session_receipts(session_id,kind,receipt_id,payload_hash)
                VALUES($1,'event',$2,$3)`, session, event.value.EventID, event.hash)
	return err
}

func appendTx(ctx context.Context, tx pgx.Tx, s *Session, batch []proposedEvent, expected *int64, now time.Time) (AppendResult, error) {
	initial := s.LastSeq
	overview, dirty := false, false
	for _, candidate := range batch {
		hash, exists, err := persistedEventHash(ctx, tx, s.ID, candidate.value.EventID)
		if err != nil {
			return AppendResult{}, err
		}
		if exists {
			if hash != candidate.hash {
				return AppendResult{}, conflict("EVENT_CONFLICT", "An eventId was already used with different content.")
			}
			continue
		}
		if expected != nil && *expected != initial {
			return AppendResult{}, conflict("SEQUENCE_CONFLICT", "The session event sequence changed.")
		}
		e := candidate.value
		// The adapter's idle exit arrives as two separate requests. Keep the
		// diagnostic out of the last turn's result, even across HTTP retries.
		exitReport := e.Data["reason"] == "harness_exited" && s.canHibernateAfterExit()
		deferExit := exitReport && e.Type == "error" && len(e.Data) == 1
		if deferExit || s.deferRestartReport(e) {
			if err := recordEventReceipt(ctx, tx, s.ID, candidate); err != nil {
				return AppendResult{}, err
			}
			if deferExit {
				s.idleExitPending, dirty = true, true
			}
			continue
		}
		if s.idleExitPending && (e.Type == "error" || e.Type == "status") {
			s.idleExitPending = false
			// Only the matching status confirms that the Node has removed the
			// old adapter. Use normal hibernation handling for in-flight sends.
			if exitReport && e.Type == "status" && e.Data["status"] == "interrupted" && len(e.Data) == 2 && e.Text == "" {
				e.Data = map[string]any{"status": "idle", "hibernated": true, "reason": "idle_harness_exit"}
				if _, err := tx.Exec(ctx, `UPDATE aib_cp_sessions SET runtime_token_hash=NULL WHERE id=$1`, s.ID); err != nil {
					return AppendResult{}, err
				}
			}
		}
		if e.CreatedAt == "" {
			e.CreatedAt = now.UTC().Format(time.RFC3339Nano)
		}
		priorStatus, priorTurnStarted := s.Status, s.turnStarted
		if e.Type == "status" && (e.Data["turnInterrupted"] == true || e.Data["status"] == "interrupted") {
			e.Data = maps.Clone(e.Data)
			current, err := identifyInterruption(ctx, tx, *s, e.Data)
			if err != nil {
				return AppendResult{}, err
			}
			if !current {
				continue
			}
		}
		if e.Type == "status" && e.Data["status"] == "idle" && priorTurnStarted && e.Data["turnInterrupted"] != true && e.Data["turnFailed"] != true {
			failed, account, err := rejectedBeforeIdle(ctx, tx, *s)
			if err != nil {
				return AppendResult{}, err
			}
			if account {
				if err := recordEventReceipt(ctx, tx, s.ID, candidate); err != nil {
					return AppendResult{}, err
				}
				continue
			}
			if failed {
				e.Data = maps.Clone(e.Data)
				e.Data["turnFailed"] = true
			}
		}
		changed, err := applyEvent(ctx, tx, s, e, now)
		if err != nil {
			return AppendResult{}, err
		}
		overview = overview || changed
		if err := projectUsage(ctx, tx, s, e, priorStatus, priorTurnStarted, now); err != nil {
			return AppendResult{}, err
		}
		dirty = dirty || e.Type != "token_usage"
		if e.Type == "context_usage" || e.Type == "token_usage" {
			// This Node observation has a receipt and updates the aggregate;
			// the existing browser timeline contains only visible events.
			if err := recordEventReceipt(ctx, tx, s.ID, candidate); err != nil {
				return AppendResult{}, err
			}
			continue
		}
		s.LastSeq++
		if isResult(e.Type) && !(e.Type == "file_delivery" && e.Data["retrieved"] == true) {
			s.LastResultSeq = s.LastSeq
		}
		event := contract.Event{IncomingEvent: e, Sequence: s.LastSeq, SessionID: s.ID}
		raw, err := json.Marshal(event)
		if err != nil {
			return AppendResult{}, err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO aib_cp_session_events(session_id,sequence,event_id,payload_hash,event_json)
            VALUES($1,$2,$3,$4,$5)`, s.ID, s.LastSeq, e.EventID, candidate.hash, pgutil.SanitizeJSONB(raw)); err != nil {
			return AppendResult{}, err
		}
		if err := projectHarnessQuestion(ctx, tx, s, e, priorStatus, priorTurnStarted, now); err != nil {
			return AppendResult{}, err
		}
		if err := projectMessageEvent(ctx, tx, *s, e, priorStatus, priorTurnStarted, now); err != nil {
			return AppendResult{}, err
		}
	}
	if dirty {
		if err := saveSession(ctx, tx, *s, now); err != nil {
			return AppendResult{}, err
		}
	}
	out := AppendResult{LastSeq: s.LastSeq, LastResultSeq: s.LastResultSeq}
	if s.LastSeq > initial {
		out.Changes = append(out.Changes, contract.Change{Kind: "session_events", ID: contract.EntityID(s.ID),
			MachineID: contract.EntityID(s.execution().MachineID), FirstSequence: initial + 1, LastSequence: s.LastSeq})
	}
	if overview {
		out.Changes = append(out.Changes, sessionChanges(*s)...)
	}
	return out, nil
}

func isResult(kind string) bool {
	return kind == "assistant_delta" || kind == "assistant_message" || kind == "tool_result" || kind == "error" || kind == "file_delivery"
}

func applyEvent(ctx context.Context, tx pgx.Tx, s *Session, e contract.IncomingEvent, now time.Time) (bool, error) {
	live := s.ArchivedAt == nil && !terminal(s.Status)
	switch e.Type {
	case "token_usage":
		return false, nil
	case "status":
		status, ok := e.Data["status"].(string)
		if !ok || !validStatus(status) {
			return false, invalid("A status event needs a valid data.status.")
		}
		if !live || s.Status == "closing" && !terminal(status) {
			return false, nil
		}
		if status == "closed" || status == "interrupted" || status == "error" || status == "idle" {
			var switching bool
			if err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM aib_cp_session_account_switches
                WHERE session_id=$1 AND execution_epoch=$2 AND status='pending')`, s.ID, s.ExecutionEpoch).Scan(&switching); err != nil {
				return false, err
			}
			if switching {
				return false, nil
			}
		}
		// Dispatch may already show running. Only the Node's first running
		// report starts a new turn; repeated reports must keep its errors.
		clearError := status == "running" && !s.turnStarted && s.Error != ""
		if status == "running" {
			var waiting bool
			if err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM aib_cp_session_permissions WHERE session_id=$1)`, s.ID).Scan(&waiting); err != nil {
				return false, err
			}
			s.turnStarted = true
			if waiting {
				status = "waiting_permission"
			}
		}
		// Reclaim removes the local session before emitting its final idle. Its
		// receipt can arrive after the rejection has already scheduled a new open.
		if status == "idle" && e.Data["hibernated"] == true && !s.Hibernated && (s.Status == "opening" || s.PendingRecovery()) {
			return false, nil
		}
		// Delayed idle from opening must not end a prompt that the Node has not started.
		if status == "idle" && s.Status == "running" && !s.turnStarted {
			if e.Data["hibernated"] == true {
				tag, err := tx.Exec(ctx, `UPDATE aib_cp_commands SET record=record||'{"observedHibernation":true}'::jsonb
					WHERE id=(SELECT id FROM aib_cp_commands WHERE session_id=$1 AND session_epoch=$2
						AND kind='message' AND NOT retired ORDER BY ord DESC LIMIT 1) AND result IS NULL`, s.ID, s.ExecutionEpoch)
				if err != nil || tag.RowsAffected() != 0 {
					return false, err
				}
			}
			var pending bool
			if err := tx.QueryRow(ctx, `SELECT coalesce((SELECT result IS NULL FROM aib_cp_commands
                WHERE session_id=$1 AND session_epoch=$2 AND kind='message' AND NOT retired
                ORDER BY ord DESC LIMIT 1),false)`, s.ID, s.ExecutionEpoch).Scan(&pending); err != nil {
				return false, err
			}
			if pending {
				return false, nil
			}
		}
		if status == "idle" && s.Status == "waiting_permission" {
			if err := cancelHarnessPermissions(ctx, tx, *s, now); err != nil {
				return false, err
			}
		}
		if status == "idle" || terminal(status) {
			// The initial idle of a resumed native thread precedes delivery
			// of its recovery notice and must not complete that instruction.
			stopped := terminal(status) || e.Data["turnInterrupted"] == true || e.Data["turnFailed"] == true
			if stopped || s.turnStarted || !s.recoveryAttempt {
				if stopped {
					s.WorkIntent = intentStop
				} else {
					s.WorkIntent = intentWait
				}
				if !terminal(status) {
					s.recoveryAttempt = false
				}
			}
			s.turnStarted = false
		}
		if terminal(status) {
			if _, err := tx.Exec(ctx, `DELETE FROM aib_cp_session_permissions WHERE session_id=$1`, s.ID); err != nil {
				return false, err
			}
		}
		hibernated, _ := e.Data["hibernated"].(bool)
		hibernated = hibernated && status == "idle"
		changed := clearError || s.Status != status || s.Hibernated != hibernated
		if clearError {
			s.Error = ""
		}
		s.Status, s.Hibernated = status, hibernated
		return changed, nil
	case "context_usage":
		var usage ContextUsage
		b, _ := json.Marshal(e.Data)
		if json.Unmarshal(b, &usage) != nil || usage.UsedTokens < 0 || usage.ContextWindow < 0 || usage.InputTokens < 0 ||
			usage.CachedTokens < 0 || usage.OutputTokens < 0 || usage.TotalTokens < 0 {
			return false, invalid("Context usage must contain nonnegative token counts.")
		}
		if !live {
			return false, nil
		}
		old := s.ContextUsage
		if old != nil && old.UsedTokens == usage.UsedTokens && old.ContextWindow == usage.ContextWindow && old.TotalTokens == usage.TotalTokens &&
			old.CachedTokens == usage.CachedTokens && old.InputTokens == usage.InputTokens && old.OutputTokens == usage.OutputTokens {
			return false, nil
		}
		usage.UpdatedAt = now
		s.ContextUsage = &usage
		return true, nil
	case "native_session":
		id, ok := e.Data["nativeSessionId"].(string)
		if !ok || strings.TrimSpace(id) == "" || len(id) > 4096 {
			return false, invalid("Invalid native session identity.")
		}
		if s.NativeSessionID != "" && s.NativeSessionID != id && !s.AllowNativeIDReset {
			return false, conflict("NATIVE_SESSION_CHANGED", "The native conversation identity cannot change.")
		}
		if !live {
			return false, nil
		}
		changed := s.NativeSessionID != id
		if !changed {
			s.PortableThrough = 0
		}
		s.NativeSessionID, s.AllowNativeIDReset, s.NeedsArchiveRestore = id, false, false
		return changed, nil
	case "capabilities":
		b, _ := json.Marshal(e.Data)
		var caps Capabilities
		if e.Data == nil || json.Unmarshal(b, &caps) != nil {
			return false, invalid("Invalid session capabilities.")
		}
		if !live {
			return false, nil
		}
		changed := s.Capabilities != caps
		s.Capabilities = caps
		return changed, nil
	case "permission_request", "permission_resolved":
		id, ok := e.Data["requestId"].(string)
		if !ok || !contract.EntityID(id).Valid() {
			return false, invalid("Invalid permission request identifier.")
		}
		if !live || s.Status == "closing" {
			return false, nil
		}
		if e.Type == "permission_request" {
			options, ok := e.Data["options"].([]any)
			if !ok || len(options) == 0 || len(options) > 32 {
				return false, invalid("Permission requests need 1..32 options.")
			}
			_, err := tx.Exec(ctx, `INSERT INTO aib_cp_session_permissions(session_id,request_id,record) VALUES($1,$2,$3)
                ON CONFLICT(session_id,request_id) DO UPDATE SET record=excluded.record`, s.ID, id, e.Data)
			if err != nil {
				return false, err
			}
			s.Status = "waiting_permission"
		} else {
			if _, err := tx.Exec(ctx, `DELETE FROM aib_cp_session_permissions WHERE session_id=$1 AND request_id=$2`, s.ID, id); err != nil {
				return false, err
			}
			var pending bool
			if err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM aib_cp_session_permissions WHERE session_id=$1)`, s.ID).Scan(&pending); err != nil {
				return false, err
			}
			if !pending && s.Status == "waiting_permission" {
				s.Status = "running"
			}
		}
		return true, nil
	case "worktree_ready":
		cwd, cwdOK := e.Data["cwd"].(string)
		branch, branchOK := e.Data["branch"].(string)
		var os string
		if err := tx.QueryRow(ctx, `SELECT coalesce(record#>>'{machine,os}','') FROM aib_cp_machines WHERE id=$1`, s.execution().MachineID).Scan(&os); err != nil {
			return false, err
		}
		current, currentOK := contract.MachinePath(cwd, os == "windows")
		expected, expectedOK := contract.MachinePath(s.ExpectedWorktreePath, os == "windows")
		wantBranch := "aib/" + s.ID
		if s.CaseExecution != nil {
			wantBranch = "aib/case-" + s.CaseExecution.CaseID
			raw, err := json.Marshal(e.Data["caseExecution"])
			var execution CaseExecution
			if err != nil || json.Unmarshal(raw, &execution) != nil || execution != *s.CaseExecution {
				return false, staleCase()
			}
			base, _ := e.Data["baseCommit"].(string)
			if base == "" || s.CaseBaseCommit != "" && s.CaseBaseCommit != base {
				return false, invalid("Case worktree baseline missing or changed.")
			}
		}
		if !s.Worktree || !cwdOK || !branchOK || branch != wantBranch || !currentOK || !expectedOK || current != expected {
			return false, invalid("Invalid session worktree directory or branch.")
		}
		if !live {
			return false, nil
		}
		if base, _ := e.Data["baseCommit"].(string); s.CaseID != "" && s.CaseBaseCommit == "" && base != "" {
			if len(base) != 40 && len(base) != 64 || strings.IndexFunc(base, func(c rune) bool {
				return !strings.ContainsRune("0123456789abcdefABCDEF", c)
			}) >= 0 {
				return false, invalid("Invalid worktree base commit.")
			}
			s.CaseBaseCommit = base
		}
		s.Cwd, s.WorktreeBranch = cwd, branch
		return true, nil
	case "worktree_not_needed":
		if !live {
			return false, nil
		}
		if s.CaseExecution != nil || !s.Worktree || s.WorktreeBranch != "" {
			return false, invalid("Unexpected worktree result.")
		}
		s.Worktree = false
		return true, nil
	case "notice":
		// Older Nodes confirm an automatic model substitution in a notice.
		// Ignore unrelated notices and late reports for a different selection.
		if live && !s.Hibernated && e.Data["kind"] == "model_fallback" && s.ModelID != "" && e.Data["requestedModelId"] == s.ModelID {
			model, _ := e.Data["modelId"].(string)
			if model != s.ModelID && len(model) <= 256 && strings.TrimSpace(model) != "" && strings.IndexFunc(model, unicode.IsControl) < 0 {
				s.ModelID = model
				return true, nil
			}
		}
	case "error":
		if live && s.Error != e.Text {
			s.Error = e.Text
			return true, nil
		}
	}
	return false, nil
}

// RecordNoticeTx appends a Controller-authored timeline event in the caller's transaction.
func (r *Repository) RecordNoticeTx(ctx context.Context, tx pgx.Tx, session, event, text string, data map[string]any, now time.Time) (contract.CommittedChanges, error) {
	s, err := readSession(ctx, tx, session, true)
	if err != nil {
		return nil, err
	}
	if s.ArchivedAt != nil {
		return nil, nil
	}
	batch, err := prepareEvents(Ingest{Events: []contract.IncomingEvent{{EventID: event, Type: "notice", Text: text, Data: data}}})
	if err != nil {
		return nil, err
	}
	out, err := appendTx(ctx, tx, &s, batch, nil, now)
	return out.Changes, err
}
