package platform

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"path/filepath"
)

// Pi assigns the entry ID after message_end. Match the settled message in
// get_entries on demand instead of rereading the entire tree on every turn.
func piForkAnchor(message map[string]any, text string) string {
	stamp, ok := message["timestamp"].(float64)
	if !ok || stamp <= 0 || stamp != float64(int64(stamp)) || text == "" ||
		stringValue(message, "role") != "assistant" || stringValue(message, "stopReason") != "stop" {
		return ""
	}
	return fmt.Sprintf("pi:%d:%x", int64(stamp), sha256.Sum256([]byte(text)))
}

func piForkPoint(message map[string]any, text string) map[string]any {
	if anchor := piForkAnchor(message, text); anchor != "" {
		return map[string]any{"forkAnchor": anchor}
	}
	return nil
}

// RPC fork cuts immediately before a user entry. Only the next user on
// the active path identifies that boundary. clone handles the current leaf.
func piForkBoundary(tree map[string]any, anchor string) (string, error) {
	entries := make(map[string]map[string]any)
	for _, raw := range arrayValue(tree, "entries") {
		entry, _ := raw.(map[string]any)
		id := stringValue(entry, "id")
		if id == "" || entries[id] != nil {
			return "", errors.New("Pi returned invalid session entries")
		}
		entries[id] = entry
	}
	var next map[string]any
	var target string
	matched := false
	for id := stringValue(tree, "leafId"); id != ""; {
		entry := entries[id]
		if entry == nil {
			return "", errors.New("Pi session history is incomplete or cyclic")
		}
		delete(entries, id)
		msg := objectValue(entry, "message")
		if stringValue(msg, "role") == "assistant" && piForkAnchor(msg, piText(msg["content"])) == anchor {
			if matched {
				return "", errors.New("selected Pi branch point is ambiguous")
			}
			matched = true
			if next != nil {
				if stringValue(objectValue(next, "message"), "role") != "user" {
					return "", errors.New("Pi cannot fork directly after the selected message")
				}
				target = stringValue(next, "id")
			}
		}
		// These settings do not add messages to the model context. Pi can
		// append a thinking-level change while loading an older session.
		switch stringValue(entry, "type") {
		case "thinking_level_change", "model_change", "label":
		default:
			next = entry
		}
		id = stringValue(entry, "parentId")
	}
	if !matched {
		return "", errors.New("selected Pi reply is missing from the active branch")
	}
	return target, nil
}

func (p *Pi) forkSession(ctx context.Context, fork *nativeFork) (map[string]any, error) {
	boundary := func() (string, error) {
		tree, err := p.call(ctx, "get_entries", nil)
		if err != nil {
			return "", fmt.Errorf("Pi cannot verify the branch point: %w", err)
		}
		return piForkBoundary(tree, fork.anchor)
	}
	command := "clone"
	var params map[string]any
	if fork.anchor != "" {
		entry, err := boundary()
		if err != nil {
			return nil, err
		}
		if entry != "" {
			command = "fork"
			params = map[string]any{"entryId": entry}
		}
	}
	reply, err := p.call(ctx, command, params)
	if err != nil {
		return nil, err
	}
	if boolValue(reply, "cancelled") {
		return nil, errors.New("Pi extension cancelled the requested branch")
	}
	state, err := p.call(ctx, "get_state", nil)
	if err != nil {
		return nil, err
	}
	id := stringValue(state, "sessionFile")
	if !filepath.IsAbs(id) || sameDirectory(fork.nativeID, id) || boolValue(state, "isStreaming") || boolValue(state, "isCompacting") {
		return nil, errors.New("Pi did not switch to a new idle session file")
	}
	if fork.anchor != "" {
		entry, err := boundary()
		if err != nil {
			return nil, err
		}
		if entry != "" {
			return nil, errors.New("Pi included later messages in the requested branch")
		}
	}
	return state, nil
}
