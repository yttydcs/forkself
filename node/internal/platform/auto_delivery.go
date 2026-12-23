package platform

import (
	"bytes"
	"context"
	"errors"
	"log/slog"
	"path/filepath"
	"strings"
	"time"

	"github.com/yuin/goldmark"
	"github.com/yuin/goldmark/ast"
	"github.com/yuin/goldmark/text"
	"github.com/yuin/goldmark/util"
)

const (
	maxReplyBytes        = 256 << 10
	maxDeliveryLinks     = 16
	maxTurnDeliveryBytes = 64 << 20
)

// Only the last uninterrupted assistant message can deliver files. This
// buffer lives for one live prompt, never for native history replay.
type replyFiles struct {
	since      time.Time
	firstEvent string
	text       []byte
	overflow   bool
	complete   bool
}

func (t *replyFiles) observe(e Event) {
	switch e.Type {
	case "assistant_delta", "assistant_message":
		if t.complete || e.Type == "assistant_message" {
			t.reset()
		}
		t.complete = e.Type == "assistant_message"
		if t.firstEvent == "" {
			t.firstEvent = e.EventID
		}
		if len(e.Text) > maxReplyBytes-len(t.text) {
			t.overflow = true
		}
		if !t.overflow {
			t.text = append(t.text, e.Text...)
		}
	case "tool_call", "tool_result", "user_message", "permission_request", "question_request", "error":
		t.reset()
	}
}

func (t *replyFiles) reset() {
	t.text = t.text[:0]
	t.firstEvent = ""
	t.complete = false
	t.overflow = false
}

func replyDestinations(body []byte) ([]string, bool) {
	if !bytes.Contains(body, []byte("[")) {
		return nil, false
	}
	tree := goldmark.DefaultParser().Parse(text.NewReader(body))
	seen := make(map[string]bool)
	var links []string
	overflow := false
	// A text search would also match commands, quoted transcripts and
	// Markdown examples inside code spans or fences.
	_ = ast.Walk(tree, func(n ast.Node, entering bool) (ast.WalkStatus, error) {
		if !entering {
			return ast.WalkContinue, nil
		}
		var dest []byte
		switch node := n.(type) {
		case *ast.Blockquote:
			return ast.WalkSkipChildren, nil
		case *ast.Link:
			dest = node.Destination
		case *ast.Image:
			dest = node.Destination
		default:
			return ast.WalkContinue, nil
		}
		if len(dest) == 0 || len(dest) > 4096 {
			return ast.WalkContinue, nil
		}
		ref, _, _ := strings.Cut(string(util.UnescapePunctuations(dest)), "#")
		path, ok := autoDeliveryPath(ref)
		if !ok || seen[path] || autoDeliveryType(strings.ToLower(filepath.Ext(path))) == "" {
			return ast.WalkContinue, nil
		}
		if len(links) >= maxDeliveryLinks {
			overflow = true
			return ast.WalkStop, nil
		}
		seen[path] = true
		links = append(links, ref)
		return ast.WalkContinue, nil
	})
	return links, overflow
}

func (r *Runtime) finishReplyFiles(ctx context.Context, sessionID string, s *ownedSession, promptErr error) {
	// Freeze the eligibility window before the first network round trip.
	// Another session can write to this workspace during delivery.
	finished := time.Now()
	r.mu.Lock()
	reply := s.reply
	s.reply = nil
	eligible := reply != nil && promptErr == nil && ctx.Err() == nil && !s.closed && !s.processExited && s.interrupt == nil && s.lastErrorEvent == "" && r.sessions[sessionID] == s
	native := s.nativeSessionID
	r.mu.Unlock()
	if !eligible || reply.firstEvent == "" {
		return
	}
	if reply.overflow {
		r.deliveryWarning(sessionID, "回复过长，已跳过自动交付。可使用 forkself file deliver 单独交付文件。")
		return
	}
	links, overflow := replyDestinations(reply.text)
	if len(links) == 0 {
		return
	}
	ctx, cancel := context.WithTimeout(ctx, 45*time.Second)
	defer cancel()
	client, err := newAIBClient(s.deliveryCredentials)
	if err != nil {
		r.deliveryWarning(sessionID, "无法验证文件交付身份，请检查当前会话。")
		return
	}
	remaining := int64(maxTurnDeliveryBytes)
	ready := false
	failed := false
	for _, ref := range links {
		if ctx.Err() != nil || remaining <= 0 {
			overflow = true
			break
		}
		name, content, err := readAutoDeliveryFile(s.cwd, s.harnessID, native, ref, reply.since, finished, remaining)
		if err != nil {
			if errors.Is(err, errAutoDeliverySize) || errors.Is(err, errAutoDeliveryRead) {
				failed = true
			}
			continue
		}
		remaining -= int64(len(content))
		if !ready {
			// The direct HTTP mutation must not overtake the final text in
			// the durable event queue, or split a streaming reply in two.
			id, _ := r.store.Credentials()
			path := "/machines/" + id + "/sessions/" + sessionID + "/events"
			for r.store.hasPendingDelivery(path) {
				if !wait(ctx, 100*time.Millisecond) {
					break
				}
			}
			ready = true
		}
		if ctx.Err() != nil {
			failed = true
			break
		}
		if _, _, err = client.deliverFile(ctx, name, content, reply.firstEvent); err != nil {
			failed = true
			var httpErr *aibHTTPError
			if errors.As(err, &httpErr) && (httpErr.status == 401 || httpErr.status == 403 || httpErr.status == 404) {
				break
			}
		}
	}
	if (failed || overflow) && !errors.Is(ctx.Err(), context.Canceled) {
		r.deliveryWarning(sessionID, "部分本地文件未能确认自动交付。请查看产出物，缺少的文件可使用 forkself file deliver 单独交付。")
	}
}

func (r *Runtime) deliveryWarning(sessionID, message string) {
	if err := r.emit(sessionID, "notice", message, map[string]any{"kind": "file_delivery_incomplete"}); err != nil {
		slog.Warn("could not queue file delivery notice", "sessionId", sessionID, "error", err)
	}
}
