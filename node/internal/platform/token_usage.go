package platform

import (
	"crypto/sha256"
	"fmt"
	"math"
)

// Each token belongs to one bucket. Reasoning is already in output.
type tokenCounts struct {
	input, read, write, output int64
}

func (n tokenCounts) total() int64 {
	return n.input + n.read + n.write + n.output
}

func (n tokenCounts) valid() bool {
	return min(n.input, n.read, n.write, n.output) >= 0 && n.total() < 1<<53
}

func (n tokenCounts) event(model, usageID string) map[string]any {
	if !n.valid() || n.total() == 0 {
		return nil
	}
	data := map[string]any{
		"inputTokens": n.input, "cachedTokens": n.read, "cacheWriteTokens": n.write,
		"outputTokens": n.output, "totalTokens": n.total(),
	}
	if validConfigIdentity(model) {
		data["modelId"] = model
	}
	if validConfigIdentity(usageID) {
		data["usageId"] = usageID
	}
	return data
}

// Wire decodes JSON numbers as float64. An invalid count invalidates the
// observation, while a missing optional cache component contributes zero.
func tokenField(src map[string]any, required bool, keys ...string) int64 {
	for _, key := range keys {
		if src[key] == nil {
			continue
		}
		v, ok := src[key].(float64)
		if !ok || v < 0 || v >= 1<<53 || math.Trunc(v) != v {
			return -1
		}
		return int64(v)
	}
	if required {
		return -1
	}
	return 0
}

func piTokenUsage(message map[string]any) map[string]any {
	u := objectValue(message, "usage")
	n := tokenCounts{
		input: tokenField(u, true, "input"), output: tokenField(u, true, "output"),
		read: tokenField(u, false, "cacheRead"), write: tokenField(u, false, "cacheWrite"),
	}
	if u["totalTokens"] != nil && tokenField(u, true, "totalTokens") != n.total() {
		return nil
	}
	model := stringValue(message, "responseModel")
	if model == "" {
		model = stringValue(message, "model")
	}
	provider := stringValue(message, "provider")
	if provider != "" && model != "" {
		model = provider + "/" + model
	}
	usageID := ""
	if id := stringValue(message, "responseId"); id != "" {
		// Response IDs are provider-scoped. A length-prefixed pair avoids
		// ambiguous delimiters and its digest fits the 256-byte receipt key.
		key := fmt.Sprintf("%d:%s%s", len(provider), provider, id)
		usageID = fmt.Sprintf("pi:%x", sha256.Sum256([]byte(key)))
	}
	return n.event(model, usageID)
}

func acpTokenUsage(update map[string]any) map[string]any {
	u := objectValue(update, "usage")
	n := tokenCounts{
		input: tokenField(u, true, "inputTokens"), output: tokenField(u, true, "outputTokens"),
		read: tokenField(u, false, "cachedReadTokens"), write: tokenField(u, false, "cachedWriteTokens"),
	}
	n.input -= n.read + n.write
	if tokenField(u, true, "totalTokens") != n.total() {
		return nil
	}
	return n.event(stringValue(update, "model"), "")
}

// Codex can rewrite totalTokens to represent a full context window, or
// repeat last during rate-limit updates. Only the cumulative breakdown
// measures newly processed tokens across notifications and turns.
func codexTokenCounts(u map[string]any) tokenCounts {
	n := tokenCounts{
		input:  tokenField(u, true, "inputTokens", "input_tokens"),
		read:   tokenField(u, false, "cachedInputTokens", "cached_input_tokens"),
		write:  tokenField(u, false, "cacheWriteInputTokens", "cache_write_input_tokens"),
		output: tokenField(u, true, "outputTokens", "output_tokens"),
	}
	n.input -= n.read + n.write
	return n
}

type codexTokenMeter struct {
	total         tokenCounts
	resumingID    string
	needsBaseline bool
	model         string
	pending       []codexTokenUpdate
}

type codexTokenUpdate struct {
	turnID string
	model  string // A reroute changes attribution for subsequent observations.
	total  tokenCounts
}

func (c *Codex) observeUsage(params map[string]any, update codexTokenUpdate) {
	threadID := stringValue(params, "threadId")
	update.turnID = stringValue(params, "turnId")
	c.mu.Lock()
	if c.closed || threadID == "" || (threadID != c.nativeID && threadID != c.usage.resumingID) || (c.turnDone != nil && update.turnID == "") {
		c.mu.Unlock()
		return
	}
	data := c.consumeUsageLocked(update)
	c.mu.Unlock()
	if data != nil {
		_ = c.publish("token_usage", "", data)
	}
}

func (c *Codex) consumeUsageLocked(update codexTokenUpdate) map[string]any {
	if c.turnDone != nil {
		if c.turnID == "" {
			// As with early completions, wait for the RPC to identify our turn.
			c.usage.pending = append(c.usage.pending, update)
			return nil
		}
		if update.turnID != c.turnID {
			return nil
		}
	}
	if update.model != "" {
		c.usage.model = update.model
		return nil
	}
	prev, next := c.usage.total, update.total
	delta := tokenCounts{
		input: next.input - prev.input, read: next.read - prev.read,
		write: next.write - prev.write, output: next.output - prev.output,
	}
	if !delta.valid() {
		return nil // A stale snapshot must never lower the high-water mark.
	}
	c.usage.total = next
	if c.usage.needsBaseline || c.turnDone == nil {
		// Without a resume snapshot we cannot attribute the first cumulative
		// observation to this turn. Use it only as the starting point.
		c.usage.needsBaseline = false
		return nil
	}
	return delta.event(c.usage.model, "")
}
