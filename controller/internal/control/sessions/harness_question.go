package sessions

import (
	"context"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/contract"
)

// Keep only the last candidate across event batches. The tool update and
// turn outcome can arrive separately, even after a Controller restart.
type harnessQuestion struct {
	EventID    string                `json:"eventId"`
	ToolCallID string                `json:"toolCallId"`
	Pending    bool                  `json:"pending"`
	Questions  []harnessQuestionItem `json:"questions"`
}

type harnessQuestionItem struct {
	Question string   `json:"question"`
	Options  []string `json:"options"`
	Multiple bool     `json:"multiple"`
}

// Unknown or malformed presentations remain ordinary transcript entries.
// Never copy arbitrary tool fields into the message or its routing metadata.
func parseHarnessQuestions(raw any) []harnessQuestionItem {
	input, _ := raw.(map[string]any)
	items, _ := input["questions"].([]any)
	if len(items) == 0 || len(items) > 16 {
		return nil
	}
	remaining := 6500
	valid := func(text string) bool {
		remaining -= len(text)
		return remaining >= 0 && len(text) <= 4096 && strings.TrimSpace(text) != "" &&
			utf8.ValidString(text) && !strings.ContainsFunc(text, unicode.IsControl)
	}
	questions := make([]harnessQuestionItem, 0, len(items))
	for _, item := range items {
		obj, _ := item.(map[string]any)
		title, _ := obj["question"].(string)
		multiple, ok := obj["is_multi_select"].(bool)
		if _, present := obj["is_multi_select"]; !valid(title) || (present && !ok) {
			return nil
		}
		options, ok := obj["options"].([]any)
		if !ok || len(options) > 32 {
			return nil
		}
		q := harnessQuestionItem{Question: title, Multiple: multiple, Options: make([]string, 0, len(options))}
		seen := make(map[string]bool, len(options))
		for _, rawOption := range options {
			option, _ := rawOption.(string)
			if !valid(option) || seen[strings.TrimSpace(option)] {
				return nil
			}
			seen[strings.TrimSpace(option)] = true
			q.Options = append(q.Options, option)
		}
		questions = append(questions, q)
	}
	return questions
}

func trackQuestionTool(previous *harnessQuestion, e contract.IncomingEvent) *harnessQuestion {
	data := e.Data
	id, _ := data["toolCallId"].(string)
	if data["name"] != "ask_question" || !contract.EntityID(id).Valid() || toolFailure(data) || data["rawOutput"] != nil {
		return nil
	}
	raw, present := data["rawInput"]
	if !present {
		raw, present = data["args"]
	}
	if e.Type == "tool_call" {
		if data["sessionUpdate"] != "tool_call" || (data["status"] != "in_progress" && data["status"] != "pending") ||
			!contract.EntityID("ask_"+e.EventID).Valid() || strings.HasPrefix(e.EventID, "codex-question-") {
			return nil
		}
		questions := parseHarnessQuestions(raw)
		if questions == nil {
			return nil
		}
		return &harnessQuestion{EventID: e.EventID, ToolCallID: id, Questions: questions}
	}
	if previous == nil || previous.ToolCallID != id || data["sessionUpdate"] != "tool_call_update" || data["status"] != "pending" {
		return nil
	}
	if present {
		previous.Questions = parseHarnessQuestions(raw)
		if previous.Questions == nil {
			return nil
		}
	}
	previous.Pending = true
	return previous
}

func supersedeHarnessQuestion(ctx context.Context, tx pgx.Tx, s *Session, key string, now time.Time) error {
	if s.openHarnessQuestion == "" {
		return nil
	}
	request := s.openHarnessQuestion
	s.openHarnessQuestion = ""
	return queueMessageChange(ctx, tx, *s, key, "harness_question_superseded", map[string]any{"requestId": request}, now)
}

func (s *Session) nativeQuestionOpen() bool {
	return strings.HasPrefix(s.openHarnessQuestion, "ask_codex-question-")
}

func (s *Session) nativeQuestionActive() bool {
	return !s.Hibernated && s.ArchivedAt == nil && (s.Status == "running" || s.Status == "waiting_permission")
}

func cancelOpenQuestion(ctx context.Context, tx pgx.Tx, s *Session, now time.Time) error {
	ref := s.openHarnessQuestion
	s.openHarnessQuestion = ""
	return queueMessageChange(ctx, tx, *s, "cancel_"+ref, "harness_question_canceled", map[string]any{"requestId": ref}, now)
}

func openQuestion(ctx context.Context, tx pgx.Tx, s *Session, key, eventID string, questions []harnessQuestionItem, now time.Time) error {
	if err := supersedeHarnessQuestion(ctx, tx, s, key+"_superseded", now); err != nil {
		return err
	}
	details := map[string]any{"questions": questions, "sourceEventId": eventID}
	if s.ParentSessionID != "" {
		details["parentSessionId"] = s.ParentSessionID
	}
	s.openHarnessQuestion = "ask_" + key
	if s.nativeQuestionOpen() {
		details["nativeRequestId"] = key
	}
	return queueMessageChange(ctx, tx, *s, key, "harness_question", map[string]any{
		"requestId": s.openHarnessQuestion, "workCaseId": s.ActiveWorkCaseID, "title": "会话提问", "details": details,
	}, now)
}

func projectHarnessQuestion(ctx context.Context, tx pgx.Tx, s *Session, e contract.IncomingEvent, priorStatus string, priorTurnStarted bool, now time.Time) error {
	if e.Data["replayed"] == true {
		return nil
	}
	switch e.Type {
	case "question_request", "question_canceled":
		id, _ := e.Data["requestId"].(string)
		if !strings.HasPrefix(id, "codex-question-") || !contract.EntityID("ask_"+id).Valid() {
			return invalid("Invalid native question request.")
		}
		if e.Type == "question_canceled" {
			if s.openHarnessQuestion != "ask_"+id {
				return nil
			}
			return cancelOpenQuestion(ctx, tx, s, now)
		}
		if !s.nativeQuestionActive() || s.openHarnessQuestion == "ask_"+id {
			return nil
		}
		questions := parseHarnessQuestions(e.Data)
		if questions == nil {
			return invalid("Malformed native questions.")
		}
		for _, q := range questions {
			if q.Multiple {
				return invalid("A native question accepts only one answer.")
			}
		}
		return openQuestion(ctx, tx, s, id, e.EventID, questions, now)
	case "tool_call", "tool_result":
		if s.HarnessID == "antigravity" && s.Status == "running" && s.turnStarted {
			s.pendingQuestion = trackQuestionTool(s.pendingQuestion, e)
		}
	case "error", "permission_request":
		s.pendingQuestion = nil
	case "user_message":
		if s.nativeQuestionOpen() || strings.HasPrefix(s.openHarnessQuestion, "ask_cli_") {
			return nil
		}
		// Inbox deliveries also create user_message and running events. Only
		// direct input can displace an open question without a replacement.
		if source := e.Data["source"]; source != nil && source != "web" ||
			e.Data["notification"] == true || e.Data["senderSessionId"] != nil || e.Data["envelopeId"] != nil {
			return nil
		}
		s.pendingQuestion = nil
		return supersedeHarnessQuestion(ctx, tx, s, e.EventID, now)
	case "status":
		candidate := s.pendingQuestion
		s.pendingQuestion = nil
		// Another turn can start in this same batch before saveSession runs.
		if s.nativeQuestionOpen() && !s.nativeQuestionActive() {
			return cancelOpenQuestion(ctx, tx, s, now)
		}
		if priorStatus != "running" || !priorTurnStarted || e.Data["status"] != "idle" || s.Status != "idle" ||
			s.Hibernated || s.ArchivedAt != nil || e.Data["turnFailed"] == true ||
			e.Data["turnInterrupted"] == true || candidate == nil || !candidate.Pending {
			return nil
		}
		return openQuestion(ctx, tx, s, candidate.EventID, candidate.EventID, candidate.Questions, now)
	}
	return nil
}
