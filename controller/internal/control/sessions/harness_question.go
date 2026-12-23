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
			!contract.EntityID("ask_"+e.EventID).Valid() {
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

func projectHarnessQuestion(ctx context.Context, tx pgx.Tx, s *Session, e contract.IncomingEvent, priorStatus string, priorTurnStarted bool, now time.Time) error {
	if e.Data["replayed"] == true {
		return nil
	}
	switch e.Type {
	case "tool_call", "tool_result":
		if s.Status == "running" && s.turnStarted {
			s.pendingQuestion = trackQuestionTool(s.pendingQuestion, e)
		}
	case "error", "permission_request":
		s.pendingQuestion = nil
	case "user_message":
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
		if priorStatus != "running" || !priorTurnStarted || e.Data["status"] != "idle" || s.Status != "idle" ||
			s.Hibernated || s.ArchivedAt != nil || e.Data["turnFailed"] == true ||
			e.Data["turnInterrupted"] == true || candidate == nil || !candidate.Pending {
			return nil
		}
		if err := supersedeHarnessQuestion(ctx, tx, s, candidate.EventID+"_superseded", now); err != nil {
			return err
		}
		details := map[string]any{"questions": candidate.Questions, "sourceEventId": candidate.EventID}
		if s.ParentSessionID != "" {
			details["parentSessionId"] = s.ParentSessionID
		}
		s.openHarnessQuestion = "ask_" + candidate.EventID
		return queueMessageChange(ctx, tx, *s, candidate.EventID, "harness_question", map[string]any{
			"requestId": s.openHarnessQuestion, "workCaseId": s.ActiveWorkCaseID, "title": "会话提问", "details": details,
		}, now)
	}
	return nil
}
