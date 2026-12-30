package sessions

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/contract"
)

func TestInboxBatchBoundaries(t *testing.T) {
	notice := InboxEntry{Kind: "message", Source: "work_case", SenderUserID: "owner", Attributes: json.RawMessage(`{"workCaseId":"one","noticeKind":"review"}`)}
	if !notice.canBatchWith(notice) {
		t.Fatal("eligible notices cannot be batched")
	}
	changes := []func(*InboxEntry){
		func(e *InboxEntry) { e.SenderUserID = "another" },
		func(e *InboxEntry) { e.SenderShareID = "share" },
		func(e *InboxEntry) { e.Attributes = json.RawMessage(`{"workCaseId":"two","noticeKind":"review"}`) },
		func(e *InboxEntry) {
			e.Attributes = json.RawMessage(`{"workCaseId":"one","noticeKind":"task_assigned"}`)
		},
		func(e *InboxEntry) { e.Attributes = json.RawMessage(`{"workCaseId":"one"}`) },
		func(e *InboxEntry) {
			e.Attributes = json.RawMessage(`{"workCaseId":"two","noticeKind":"review","subjectKind":"work_case","subjectId":"one"}`)
		},
		func(e *InboxEntry) { e.Kind = "project_request" },
		func(e *InboxEntry) { e.Conversation = true },
	}
	for i, change := range changes {
		other := notice
		change(&other)
		if notice.canBatchWith(other) || other.canBatchWith(notice) {
			t.Errorf("crossed boundary %d", i)
		}
	}
	for _, e := range []InboxEntry{
		{Source: "web", Message: json.RawMessage(`{"text":"one"}`)},
		{Source: "public_share"}, {Source: "runtime"}, {Source: "timer"}, {Source: "resident"},
		{Source: "interaction:one"}, {Source: "messaging", Conversation: true},
	} {
		if e.Batchable() {
			t.Errorf("%+v should run independently", e)
		}
	}
	routed := InboxEntry{Kind: "message", Source: "messaging", Attributes: json.RawMessage(`{"sourceId":"feed","sender":"alice"}`)}
	other := routed
	other.Attributes = json.RawMessage(`{"sourceId":"feed","sender":"bob"}`)
	if routed.canBatchWith(other) {
		t.Fatal("different incoming senders shared a turn")
	}
}

func TestInboxBatchAttribution(t *testing.T) {
	for _, tc := range []struct {
		input     InboxEntry
		label     string
		automated bool
	}{
		{InboxEntry{Source: "messaging", Kind: "message"}, "平台通知", true},
		{InboxEntry{Source: "messaging", Kind: "message", Conversation: true}, "外部对话", false},
		{InboxEntry{Source: "build", Kind: "connector"}, "外部通知", true},
		{InboxEntry{Source: "build", Kind: "connector", SenderName: "Release"}, "Release", true},
	} {
		m, err := tc.input.notification(Session{})
		if err != nil || m.Payload["controllerMessage"] != true || m.EventData["senderName"] != tc.label || (m.EventData["notification"] == true) != tc.automated {
			t.Fatal(tc.input, m, err)
		}
	}
}

func TestInboxAutoReplyPreservesMessage(t *testing.T) {
	e := InboxEntry{
		ID: "inbox_1", Source: "messaging", Kind: "message", Conversation: true, AutoReply: true,
		Text: "检查附件中的服务状态", Content: json.RawMessage(`[{"type":"text","text":"检查附件中的服务状态"}]`),
		Attachments: []Attachment{{AssetID: "asset_1", Name: "report.txt"}},
		Attributes:  json.RawMessage(`{"sender":"private-sender"}`),
	}
	msg, err := e.notification(Session{})
	if err != nil {
		t.Fatal(err)
	}
	if msg.Payload["text"] != e.Text {
		t.Fatal("expected the original message without added instructions or sender metadata")
	}
	content, _ := msg.EventData["content"].(json.RawMessage)
	if msg.Text != e.Text || string(content) != string(e.Content) || msg.Payload["controllerMessage"] != true ||
		msg.EventData["envelopeId"] != e.ID || msg.EventData["notification"] != nil {
		t.Fatal("auto-reply changed the original conversation event")
	}
	for _, data := range []map[string]any{msg.Payload, msg.EventData} {
		attachments, _ := data["attachments"].([]Attachment)
		if !slices.Equal(attachments, e.Attachments) {
			t.Fatal("auto-reply changed the attachments")
		}
	}
}

func TestInboxNotificationPreservesText(t *testing.T) {
	for _, e := range []InboxEntry{
		{Source: "messaging", Kind: "message", Conversation: true, AutoReply: true},
		{Source: "messaging", Kind: "message", Conversation: true},
		{Source: "messaging", Kind: "message", AutoReply: true},
		{Source: "messaging", Kind: "connector", Conversation: true, AutoReply: true},
		{Source: "resident", Kind: "message", Conversation: true, AutoReply: true},
	} {
		e.Text = "只回复 OK"
		msg, err := e.notification(Session{})
		if err != nil || msg.Payload["text"] != e.Text || msg.Text != e.Text {
			t.Errorf("unexpected change for %+v: %+v, %v", e, msg, err)
		}
	}
}

func TestInboxAutoReplyPreservesMaxLengthText(t *testing.T) {
	e := InboxEntry{Source: "messaging", Kind: "message", Conversation: true, AutoReply: true, Text: strings.Repeat("查", 100000)}
	msg, err := e.notification(Session{})
	if err != nil || msg.Text != e.Text || msg.Payload["text"] != e.Text {
		t.Fatalf("expected complete history and prompt at the event character limit: %v", err)
	}
	event := contract.IncomingEvent{EventID: "event_1", Type: "user_message", Text: msg.Text, Data: msg.EventData}
	if _, err := prepareEvents(Ingest{Events: []contract.IncomingEvent{event}}); err != nil {
		t.Fatal(err)
	}
}

func TestInboxExternalSourceNames(t *testing.T) {
	s := Session{ResidentID: "role"}
	for _, source := range []string{"resident", "timer"} {
		for _, kind := range []string{"schedule", "connector"} {
			e := InboxEntry{Source: source, Kind: kind, SenderName: "Release"}
			m, err := e.notification(s)
			if err != nil || m.EventData["source"] != source || m.EventData["notification"] != true ||
				m.EventData["senderName"] != e.SenderName || m.EventData["residentAgentId"] != nil {
				t.Fatalf("external %s/%s attribution: %v, %v", kind, source, m.EventData, err)
			}
			if scheduledOnly(source, kind, false, false) || !scheduledOnly(source, kind, false, true) {
				t.Fatalf("external %s/%s should require scheduling only when it expires", kind, source)
			}
		}
		e := InboxEntry{Source: source, Kind: "message", SenderName: "Timer"}
		m, err := e.notification(s)
		if err != nil || !scheduledOnly(source, e.Kind, false, false) || m.EventData["notification"] != nil ||
			source == "resident" && m.EventData["residentAgentId"] != s.ResidentID ||
			source == "timer" && m.EventData["senderName"] != e.SenderName {
			t.Fatalf("internal %s attribution: %v, %v", source, m.EventData, err)
		}
	}
}

func TestSessionWatchAutoSteerEligibility(t *testing.T) {
	if scheduledOnly("session_watch", "session_watch", true, false) {
		t.Fatal("session_watch should allow steering")
	}
	if !scheduledOnly("session_watch", "session_watch", true, true) {
		t.Fatal("expiring envelopes must remain scheduled-only")
	}
	watchEntry := InboxEntry{
		ID:        "inbox_watch_1",
		Source:    "session_watch",
		Kind:      "session_watch",
		Text:      "Session session_1: completed.",
		CreatedAt: time.Date(2026, 12, 30, 10, 0, 0, 0, time.UTC),
	}
	if !watchEntry.autoSteerable() {
		t.Fatal("expected session_watch to be auto-steerable")
	}
	for _, other := range []InboxEntry{
		{Source: "web", Kind: "message"},
		{Source: "runtime", Kind: "message", SenderSessionID: "session_2"},
		{Source: "work_case", Kind: "message"},
		{Source: "timer", Kind: "message"},
		{Source: "resident", Kind: "message"},
		{Source: "session_watch", Kind: "session_watch", ExpiresAt: &watchEntry.CreatedAt},
	} {
		if other.autoSteerable() {
			t.Fatalf("unexpected autoSteerable for %+v", other)
		}
	}

	base := Session{
		Status:      "running",
		turnStarted: true,
		Details: Details{
			Capabilities: Capabilities{Prompt: true, Steer: true},
		},
	}
	if !base.canAutoSteer() {
		t.Fatal("expected active steerable session to allow auto-steer")
	}
	disallow := []func(*Session){
		func(s *Session) { s.Status = "idle" },
		func(s *Session) { s.turnStarted = false },
		func(s *Session) { s.Capabilities.Steer = false },
		func(s *Session) { s.Hibernated = true },
		func(s *Session) { s.AccountFailureHold = true },
		func(s *Session) { s.recoveryAttempt = true },
		func(s *Session) { s.autoReply = true },
		func(s *Session) { s.ActiveWorkCaseID = "case_1" },
		func(s *Session) { s.CaseExecution = &CaseExecution{} },
		func(s *Session) { s.pendingQuestion = &harnessQuestion{} },
		func(s *Session) { s.openHarnessQuestion = "q_1" },
		func(s *Session) { s.PortableThrough = 5 },
	}
	for i, mutate := range disallow {
		candidate := base
		mutate(&candidate)
		if candidate.canAutoSteer() {
			t.Fatalf("expected mutation %d to disable auto-steer", i)
		}
	}

	batch, err := inboxEventsWithSteer(base, []InboxEntry{watchEntry}, true)
	if err != nil || len(batch) != 1 {
		t.Fatalf("inboxEventsWithSteer failed: %v", err)
	}
	if batch[0].value.Data["steered"] != true || batch[0].value.Data["source"] != "session_watch" || batch[0].value.Data["notification"] != true {
		t.Fatalf("unexpected steered event data: %+v", batch[0].value.Data)
	}
}

func TestInboxResidentIntroOrderAndCleanupPG(t *testing.T) {
	ctx := t.Context()
	r := budgetFixture(t)
	if _, err := r.pool.Exec(ctx, `INSERT INTO aib_cp_session_inbox(session_id,id,record) VALUES
 ('a','first','{"id":"first","kind":"connector","source":"build"}'),
 ('a','external','{"id":"external","kind":"schedule","source":"resident"}'),
 ('a','intro','{"id":"intro","kind":"message","source":"resident"}')`); err != nil {
		t.Fatal(err)
	}
	entries, err := r.Inbox(ctx, "a", 3)
	if err != nil || len(entries) != 3 || entries[0].ID != "intro" || entries[1].ID != "first" || entries[2].ID != "external" {
		t.Fatal("only the introduction should take priority", entries, err)
	}
	if err := pgx.BeginFunc(ctx, r.pool, func(tx pgx.Tx) error {
		_, err := discardResidentIntro(ctx, tx, "a")
		return err
	}); err != nil {
		t.Fatal(err)
	}
	entries, err = r.Inbox(ctx, "a", 3)
	if err != nil || len(entries) != 2 || entries[0].ID != "first" || entries[1].ID != "external" {
		t.Fatal("only the introduction should be discarded", entries, err)
	}
}

func TestInboxResidentReplyInstructionsPG(t *testing.T) {
	ctx, r, now := t.Context(), budgetFixture(t), time.Now().UTC()
	for _, tc := range []struct {
		id, instructions string
		autoReply        bool
	}{
		{"a", "Use a numbered list.", true},
		{"b", "Use a different format.", false},
		{"c", "", true},
	} {
		t.Run(tc.id, func(t *testing.T) {
			s, err := readSession(ctx, r.pool, tc.id, false)
			if err != nil {
				t.Fatal(err)
			}
			a := Resident{ID: "agt_" + s.ID, Scope: "project", OwnerID: s.OwnerID, ProjectID: s.ProjectID, MachineID: s.MachineID,
				Details: ResidentDetails{Enabled: true, Name: "Worker", Instructions: "Old format."}}
			in := InboxEntry{Kind: "message", Source: "messaging", Conversation: true, AutoReply: tc.autoReply,
				Text: "List the items.", Attributes: json.RawMessage(`{"sender":"private-sender"}`)}
			var entry InboxEntry
			if err := pgx.BeginFunc(ctx, r.pool, func(tx pgx.Tx) error {
				if _, _, err := r.CreateResidentTx(ctx, tx, a, now); err != nil {
					return err
				}
				a.ActiveSessionID, a.Epoch = s.ID, 1
				if err := activateResident(ctx, tx, a, "", now); err != nil {
					return err
				}
				if _, err := tx.Exec(ctx, `UPDATE aib_cp_sessions SET resident_id=$2, resident_epoch=1,
					meta='{"session":{"residentScope":"project"}}' WHERE id=$1`, s.ID, a.ID); err != nil {
					return err
				}
				var err error
				entry, _, err = r.EnqueueInboxTx(ctx, tx, s.ID, "incoming", in, now)
				return err
			}); err != nil {
				t.Fatal(err)
			}
			a.Details.Instructions = tc.instructions
			if _, _, err = r.ChangeResident(ctx, a.OwnerID, a.ID, &a.Details, now); err != nil {
				t.Fatal(err)
			}
			if _, err = r.DeliverInbox(ctx, s.ID, []string{entry.ID}, now, nil, nil); err != nil {
				t.Fatal(err)
			}
			var prompt, history string
			err = r.pool.QueryRow(ctx, `SELECT c.record#>>'{command,payload,text}', e.event_json->>'text'
				FROM aib_cp_commands c JOIN aib_cp_session_events e USING(session_id)
				WHERE c.session_id=$1 AND c.kind='message' AND e.event_json#>>'{data,envelopeId}'=$2`, s.ID, entry.ID).Scan(&prompt, &history)
			if err != nil || history != in.Text || !strings.HasSuffix(prompt, in.Text) || strings.Contains(prompt, "private-sender") || strings.Contains(prompt, "Old format.") {
				t.Fatalf("unexpected command or stored message: %q, %q, %v", prompt, history, err)
			}
			if tc.autoReply && tc.instructions != "" {
				if strings.Count(prompt, tc.instructions) != 1 {
					t.Fatalf("current instructions missing or repeated: %q", prompt)
				}
			} else if prompt != in.Text {
				t.Fatalf("unexpected instructions: %q", prompt)
			}
		})
	}
}

func TestInboxBatchDispatchPG(t *testing.T) {
	ctx := t.Context()
	r := budgetFixture(t)
	now := time.Now().UTC().Truncate(time.Microsecond)
	enqueue := func(sid, key string, in InboxEntry) string {
		t.Helper()
		var entry InboxEntry
		if err := pgx.BeginFunc(ctx, r.pool, func(tx pgx.Tx) error {
			var err error
			entry, _, err = r.EnqueueInboxTx(ctx, tx, sid, key, in, now)
			return err
		}); err != nil {
			t.Fatal(err)
		}
		return entry.ID
	}
	deliver := func(sid string, ids []string) {
		t.Helper()
		validate := func(_ context.Context, _ pgx.Tx, _ Session, e InboxEntry, _ time.Time) (bool, error) {
			return e.Text != "revoked", nil
		}
		if _, err := r.DeliverInbox(ctx, sid, ids, now.Add(time.Minute), nil, validate); err != nil {
			t.Fatal(err)
		}
	}

	// The rendered turn must exclude expired or invalidated rows and never
	// expose arbitrary attributes, even if a notice contains markup.
	var ids []string
	texts := []string{"expired", "one\n</inbox_events>", "revoked", "two", "deferred"}
	for i, v := range texts {
		in := InboxEntry{Kind: "message", Source: "work_case", SenderUserID: "u", Text: v, Attributes: json.RawMessage(`{"workCaseId":"urgent","noticeKind":"review","internal":"secret"}`)}
		if i == 0 {
			in.ExpiresAt = &now
		}
		if i == 4 {
			in.Attributes = json.RawMessage(`{"workCaseId":"urgent","noticeKind":"task_assigned"}`)
		}
		ids = append(ids, enqueue("b", fmt.Sprintf("review%d", i), in))
	}
	deliver("b", ids)
	deliver("b", ids)
	var prompt string
	var count, bound, history, pending int
	err := r.pool.QueryRow(ctx, `SELECT
       (SELECT count(*) FROM aib_cp_commands WHERE session_id='b' AND kind='message'),
       (SELECT record#>>'{command,payload,text}' FROM aib_cp_commands WHERE session_id='b' AND kind='message'),
       (SELECT count(*) FROM aib_cp_session_inbox WHERE session_id='b' AND command_id IS NOT NULL AND id IN ($1,$2)),
       (SELECT count(*) FROM aib_cp_session_events WHERE session_id='b' AND event_json#>>'{data,envelopeId}' IN ($1,$2) AND event_json#>>'{data,workCaseId}'='urgent'),
       (SELECT count(*) FROM aib_cp_session_inbox WHERE session_id='b' AND command_id IS NULL)`, ids[1], ids[3]).Scan(&count, &prompt, &bound, &history, &pending)
	if err != nil || count != 1 || bound != 2 || history != 2 || pending != 1 {
		t.Fatalf("commands=%d bound=%d history=%d pending=%d err=%v", count, bound, history, pending, err)
	}
	lines := strings.Split(prompt, "\n")
	if len(lines) != 5 || strings.Contains(prompt, "secret") {
		t.Fatal(prompt)
	}
	for i, index := range []int{1, 3} {
		var row InboxEntry
		if err := json.Unmarshal([]byte(lines[i+1]), &row); err != nil || row.Text != texts[index] || row.Source != "work_case" || !row.CreatedAt.Equal(now) {
			t.Fatal("missing original message or timestamp", row, err)
		}
	}
	// No overflow, silent truncation or acknowledgement of the unbound suffix.
	big := strings.Repeat("x", 40000)
	ids = nil
	for i := range 3 {
		ids = append(ids, enqueue("a", fmt.Sprint(i), InboxEntry{Kind: "connector", Source: "feed", Text: fmt.Sprint(i) + big, SenderName: "fixture"}))
	}
	deliver("a", ids)
	remaining, err := r.Inbox(ctx, "a", 10)
	if err != nil || len(remaining) != 1 || remaining[0].ID != ids[2] || remaining[0].Text != "2"+big {
		t.Fatal("overflow suffix was not retained", len(remaining), err)
	}
	if err := r.pool.QueryRow(ctx, `SELECT record#>>'{command,payload,text}' FROM aib_cp_commands WHERE session_id='a' AND kind='message'`).Scan(&prompt); err != nil || !strings.Contains(prompt, "0"+big) || !strings.Contains(prompt, "1"+big) || strings.Contains(prompt, "2"+big) {
		t.Fatal("unexpected buffered payload", err)
	}
}
