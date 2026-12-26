package platform

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"strings"
	"unicode"
	"unicode/utf8"
)

// The native identifiers live only as long as this app-server turn. The
// Controller sees an opaque handle and the display text, never the RPC params.
type codexQuestion struct {
	rpcID     any
	requestID string
	questions []sessionQuestion
	ids       []string
	labels    []map[string]string
	published chan struct{}
}

func decodeCodexQuestion(id any, params map[string]any) (*codexQuestion, error) {
	var input []struct {
		ID       string
		Header   string
		Question string
		IsSecret bool
		Options  []struct{ Label, Description string }
	}
	raw, err := json.Marshal(params["questions"])
	if err != nil || json.Unmarshal(raw, &input) != nil || len(input) == 0 || len(input) > 16 {
		return nil, errors.New("expected 1 to 16 valid Codex questions")
	}
	q := &codexQuestion{rpcID: id, requestID: "codex-question-" + randomID()}
	seen := map[string]bool{}
	for i, item := range input {
		if item.IsSecret {
			return nil, errors.New("ForkSelf does not accept secret questions")
		}
		if strings.TrimSpace(item.ID) == "" || len(item.ID) > 4096 || seen[item.ID] || strings.TrimSpace(item.Question) == "" || len(item.Options) > 32 {
			return nil, fmt.Errorf("invalid Codex question %d or duplicate ID", i+1)
		}
		seen[item.ID] = true
		card := sessionQuestion{Question: strings.TrimSpace(item.Question), Options: []string{}}
		if header := strings.TrimSpace(item.Header); header != "" && header != card.Question {
			card.Question = header + " · " + card.Question
		}
		labels := map[string]string{}
		for _, option := range item.Options {
			label := strings.TrimSpace(option.Label)
			display := label
			if description := strings.TrimSpace(option.Description); description != "" && description != label {
				display += " — " + description
			}
			if label == "" || labels[label] != "" || labels[display] != "" {
				return nil, fmt.Errorf("empty or ambiguous option in Codex question %d", i+1)
			}
			labels[label], labels[display] = option.Label, option.Label
			card.Options = append(card.Options, display)
		}
		q.questions = append(q.questions, card)
		q.ids = append(q.ids, item.ID)
		q.labels = append(q.labels, labels)
	}
	return q, validateSessionQuestions(q.questions)
}

func validCodexRequestID(id any) bool {
	switch v := id.(type) {
	case string:
		return v != ""
	case float64:
		// Wire decodes JSON numbers as float64. Never reply to a rounded ID.
		return v == math.Trunc(v) && math.Abs(v) <= 1<<53-1
	case int, int64:
		return true
	default:
		return false
	}
}

func (c *Codex) registerInteractionLocked(id any) bool {
	if c.interactionIDs[id] {
		return false
	}
	if c.interactionIDs == nil {
		c.interactionIDs = map[any]bool{}
	}
	c.interactionIDs[id] = true
	return true
}

func (c *Codex) requestUserInput(id any, params map[string]any) {
	if !validCodexRequestID(id) {
		return
	}
	q, err := decodeCodexQuestion(id, params)
	c.mu.Lock()
	w := c.wire
	thread, turn := stringValue(params, "threadId"), stringValue(params, "turnId")
	if w == nil || c.closed || c.failure != nil || thread == "" || thread != c.nativeID ||
		turn == "" || c.turnDone == nil || c.questionsClosed || c.turnID != "" && c.turnID != turn || !c.registerInteractionLocked(id) {
		c.mu.Unlock()
		return
	}
	if c.nativeQuestions != nil && !c.nativeQuestions.Load() {
		err = errors.New("Controller does not support native questions")
	} else if c.questions[turn] != nil {
		err = errors.New("answer the outstanding Codex question first")
	}
	if err != nil {
		c.mu.Unlock()
		if replyErr := w.Reply(id, nil, map[string]any{"code": -32602, "message": err.Error()}); replyErr != nil {
			_ = c.publish("error", "Unable to reject invalid Codex question.", nil)
		}
		return
	}
	if c.questions == nil {
		c.questions = map[string]*codexQuestion{}
	}
	c.questions[turn] = q
	ready := c.turnID != ""
	if ready {
		q.published = make(chan struct{})
	}
	c.mu.Unlock()
	if ready {
		c.publishQuestion(q)
	}
}

// A request can reach the reader before turn/start returns to the submitter.
// Do not bind a replayed turn or wait for the RPC on its own reader goroutine.
func (c *Codex) activateQuestionLocked(completed bool) *codexQuestion {
	if completed {
		c.endQuestionsLocked()
		return nil
	}
	for turn := range c.questions {
		if turn != c.turnID {
			delete(c.questions, turn)
		}
	}
	q := c.questions[c.turnID]
	if q != nil {
		q.published = make(chan struct{})
	}
	return q
}

func (c *Codex) publishQuestion(q *codexQuestion) {
	defer close(q.published)
	_ = c.publish("question_request", "", map[string]any{"requestId": q.requestID, "questions": q.questions})
}

func (c *Codex) endQuestionsLocked() *codexQuestion {
	q := c.questions[c.turnID]
	c.questions = nil
	c.interactionIDs = nil
	c.questionsClosed = true
	return q
}

func (c *Codex) cancelQuestion(q *codexQuestion) {
	if q != nil && q.published != nil {
		<-q.published
		_ = c.publish("question_canceled", "", map[string]any{"requestId": q.requestID})
	}
}

func (c *Codex) HasPendingQuestion() bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return len(c.questions) != 0
}

func (c *Codex) AnswerQuestion(ctx context.Context, requestID string, answers [][]string) error {
	c.mu.Lock()
	q := c.questions[c.turnID]
	if q == nil || q.requestID != requestID || q.published == nil || c.failure != nil {
		c.mu.Unlock()
		return errors.New("Codex question is no longer pending")
	}
	c.mu.Unlock()
	select {
	case <-q.published:
	case <-ctx.Done():
		return ctx.Err()
	}
	if len(answers) != len(q.questions) {
		return errors.New("expected one answer per Codex question")
	}
	reply := make(map[string]any, len(answers))
	remaining := 8000
	invalidControl := func(r rune) bool { return unicode.IsControl(r) && r != '\n' && r != '\r' && r != '\t' }
	for i, row := range answers {
		if len(row) != 1 || strings.TrimSpace(row[0]) == "" || !utf8.ValidString(row[0]) || strings.ContainsFunc(row[0], invalidControl) {
			return fmt.Errorf("expected one nonempty answer for Codex question %d", i+1)
		}
		remaining -= utf8.RuneCountInString(row[0])
		if remaining < 0 {
			return errors.New("Codex answers exceed 8000 characters")
		}
		value := row[0]
		if label := q.labels[i][strings.TrimSpace(value)]; label != "" {
			value = label
		}
		reply[q.ids[i]] = map[string]any{"answers": []string{value}}
	}
	c.mu.Lock()
	if c.questions[c.turnID] != q || c.failure != nil {
		c.mu.Unlock()
		return errors.New("Codex question is no longer pending")
	}
	if err := ctx.Err(); err != nil {
		c.mu.Unlock()
		return err
	}
	w := c.wire
	delete(c.questions, c.turnID)
	c.mu.Unlock()
	if err := w.Reply(q.rpcID, map[string]any{"answers": reply}, nil); err != nil {
		c.cancelQuestion(q)
		return err
	}
	return nil
}
