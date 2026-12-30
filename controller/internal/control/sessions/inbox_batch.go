package sessions

import (
	"encoding/json"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/yttydcs/forkself/controller/internal/contract"
)

// Only these fields of a trusted envelope affect batching. Never forward raw
// attributes, private user IDs or authenticated session IDs to a Harness.
type inboxContext struct {
	CaseID      string `json:"workCaseId"`
	NoticeKind  string `json:"noticeKind"`
	Reminder    string `json:"reminderDeliveryId"`
	SourceID    string `json:"sourceId"`
	Sender      string `json:"sender"`
	SubjectKind string `json:"subjectKind"`
	SubjectID   string `json:"subjectId"`
}

func (e InboxEntry) batchContext() (inboxContext, error) {
	var ref inboxContext
	if len(e.Attributes) > 0 && (e.Source == "work_case" || e.Source == "messaging") {
		if err := json.Unmarshal(e.Attributes, &ref); err != nil {
			return ref, err
		}
	}
	if e.Source == "work_case" && !contract.EntityID(ref.CaseID).Valid() {
		return ref, invalid("A Case notification requires a valid workCaseId.")
	}
	if e.Source == "messaging" && ref.CaseID == "" && ref.SubjectKind == "work_case" {
		ref.CaseID = ref.SubjectID
	}
	return ref, nil
}

func (e InboxEntry) Batchable() bool {
	if e.ResumeAfterAccountFailure || e.Conversation || len(e.Message) > 0 || len(e.Attachments) > 0 || e.Kind == "project_request" {
		return false
	}
	switch e.Source {
	case "work_case":
		// Delegation and answers have no notice. Failed-assignment recovery
		// also needs a one-to-one match between a task and its turn.
		ref, err := e.batchContext()
		return err == nil && (ref.NoticeKind != "" || ref.Reminder != "") && ref.NoticeKind != "task_assigned"
	case "messaging":
		return true
	case "session_watch":
		return e.Kind == "session_watch"
	case "runtime":
		return e.fromRuntimeSession()
	default:
		return e.Kind == "schedule" || e.Kind == "connector"
	}
}

func (e InboxEntry) canBatchWith(other InboxEntry) bool {
	if !e.Batchable() || !other.Batchable() || e.Source != other.Source || e.Kind != other.Kind ||
		e.SenderUserID != other.SenderUserID || e.SenderSessionID != other.SenderSessionID ||
		e.SenderName != other.SenderName || e.SenderShareID != other.SenderShareID {
		return false
	}
	first, err := e.batchContext()
	if err != nil {
		return false
	}
	next, err := other.batchContext()
	return err == nil && first.CaseID == next.CaseID && first.SourceID == next.SourceID && first.Sender == next.Sender
}

func (e InboxEntry) notification(s Session) (PreparedMessage, error) {
	msg := e.plainMessage()
	if e.fromRuntimeSession() {
		return msg, nil
	}
	data := map[string]any{"source": e.Source, "envelopeId": e.ID}
	switch {
	case e.Kind == recoveryKind:
		data["notification"], data["senderName"] = true, "平台通知"
		if e.Source == "work_case" {
			ref, err := e.batchContext()
			if err != nil {
				return PreparedMessage{}, err
			}
			data["workCaseId"] = ref.CaseID
		}
	case e.Source == "work_case":
		ref, err := e.batchContext()
		if err != nil {
			return PreparedMessage{}, err
		}
		data["workCaseId"] = ref.CaseID
		if ref.NoticeKind != "" {
			data["noticeKind"] = ref.NoticeKind
		}
	case e.Kind == "message" && e.Source == "public_share" && e.SenderShareID != "":
		data["senderName"], data["senderAnonymous"] = e.SenderName, true
		if e.SenderName == "" {
			data["senderName"] = "访客"
		}
	case e.Kind == "message" && e.Source == "timer":
		data["senderName"] = e.SenderName
	case e.Kind == "message" && e.Source == "resident":
		data["residentAgentId"] = s.ResidentID
	case strings.HasPrefix(e.Source, "interaction:"):
		// Preserve the reply's origin. The Node's plain echo would look like
		// a new human turn and could dismiss a more recent question.
		data["notification"], data["senderName"] = true, "平台通知"
	default:
		if !e.Batchable() && !e.Conversation && len(e.Attachments) == 0 {
			return msg, nil
		}
		name := e.SenderName
		if !e.Conversation {
			data["notification"] = true
		}
		if strings.TrimSpace(name) == "" {
			switch {
			case e.Conversation:
				name = "外部对话"
			case e.Source == "messaging":
				name = "平台通知"
			default:
				name = "外部通知"
			}
		}
		data["senderName"] = name
	}
	if e.Source == "messaging" {
		if len(e.Content) > 0 {
			data["content"] = e.Content
		}
		if len(e.Attachments) > 0 {
			data["attachments"] = e.Attachments
			msg.Payload["attachments"] = e.Attachments
		}
	}
	msg.EventData = data
	msg.Payload["controllerMessage"] = true
	return msg, nil
}

// Format an ordered prefix. A large next message stays pending in full; no
// slicing, summarization or acknowledgement of its receipt as delivered.
func bufferedPrompt(entries []InboxEntry) (string, int, error) {
	const end = "</inbox_events>\nHandle these events together."
	var prompt strings.Builder
	prompt.WriteString("<inbox_events>\n")
	chars := prompt.Len() + len(end)
	count := 0
	for _, e := range entries {
		line, err := json.Marshal(struct {
			Source    string    `json:"source"`
			Kind      string    `json:"kind"`
			Sender    string    `json:"senderName,omitempty"`
			CreatedAt time.Time `json:"createdAt"`
			Text      string    `json:"text"`
		}{e.Source, e.Kind, e.SenderName, e.CreatedAt, e.Text})
		if err != nil {
			return "", 0, err
		}
		chars += utf8.RuneCount(line) + 1
		if chars > 100000 {
			break
		}
		prompt.Write(line)
		prompt.WriteByte('\n')
		count++
	}
	if count < 2 {
		return entries[0].Text, 1, nil
	}
	prompt.WriteString(end)
	return prompt.String(), count, nil
}

// Keep one history event per envelope for attribution, revocation-aware
// redaction and exact replay. The Node receives a single command.
func inboxEvents(s Session, posts []InboxEntry) ([]proposedEvent, error) {
	return inboxEventsWithSteer(s, posts, false)
}

func inboxEventsWithSteer(s Session, posts []InboxEntry, steered bool) ([]proposedEvent, error) {
	events := make([]contract.IncomingEvent, 0, len(posts))
	for _, p := range posts {
		m, err := p.notification(s)
		if err != nil {
			return nil, err
		}
		if steered {
			if m.EventData == nil {
				m.EventData = map[string]any{}
			}
			m.EventData["steered"] = true
		}
		e := contract.IncomingEvent{EventID: newID("event_"), Type: "user_message", Text: p.Text, Data: m.EventData}
		if !p.CreatedAt.IsZero() {
			e.CreatedAt = p.CreatedAt.UTC().Format(time.RFC3339Nano)
		}
		events = append(events, e)
	}
	return prepareEvents(Ingest{Events: events})
}
