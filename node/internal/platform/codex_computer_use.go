package platform

import (
	"strings"
	"unicode"
)

const codexAppAllowOnce = "mcp-allow-once"

func (c *Codex) liveTurnLocked(turn string) bool {
	return turn != "" && turn == c.turnID && c.turnDone != nil && !c.questionsClosed &&
		c.wire != nil && !c.closed && c.failure == nil
}

func validCodexAppLabel(s string) bool {
	return s != "" && len(s) <= 512 && strings.TrimSpace(s) == s &&
		strings.IndexFunc(s, func(r rune) bool { return !unicode.IsPrint(r) }) == -1
}

// Only a zero-input Computer Use app consent fits the permission card.
// Other MCP forms can request secrets, extra inputs or URL navigation.
func (c *Codex) computerUseApproval(id any, params map[string]any) bool {
	if !validCodexRequestID(id) {
		return true
	}
	meta := objectValue(params, "_meta")
	schema := objectValue(params, "requestedSchema")
	properties := objectValue(schema, "properties")
	if stringValue(params, "mode") != "form" || stringValue(params, "serverName") != "cua_repl" ||
		stringValue(meta, "codex_approval_kind") != "mcp_tool_call" || stringValue(meta, "connector_id") != "computer-use" ||
		stringValue(schema, "type") != "object" || len(schema) != 2 || properties == nil || len(properties) != 0 {
		return false
	}
	args := objectValue(meta, "tool_params")
	display := arrayValue(meta, "tool_params_display")
	if len(args) != 1 || len(display) != 1 {
		return false
	}
	field, _ := display[0].(map[string]any)
	app, name := stringValue(args, "app"), stringValue(field, "value")
	if stringValue(field, "name") != "app" || !validCodexAppLabel(app) || !validCodexAppLabel(name) {
		return false
	}
	turn, thread := stringValue(params, "turnId"), stringValue(params, "threadId")
	c.mu.Lock()
	if thread == "" || thread != c.nativeID || !c.liveTurnLocked(turn) {
		c.mu.Unlock()
		return false
	}
	fresh := c.registerInteractionLocked(id)
	c.mu.Unlock()
	if !fresh {
		return true
	}

	// Even when auto-approval is enabled, grant only this operation. Omitting
	// persistence metadata lets the next request observe a disabled switch.
	options := []any{
		map[string]any{"id": codexAppAllowOnce, "name": "允许这一次", "kind": "allow_once"},
		map[string]any{"id": "mcp-decline", "name": "拒绝", "kind": "reject_once"},
	}
	p := codexPermission{id: id, turnID: turn, responses: map[string]any{
		codexAppAllowOnce: map[string]any{"action": "accept", "content": map[string]any{}},
		"mcp-decline":     map[string]any{"action": "decline", "content": nil},
	}}
	details := map[string]any{"serverName": "cua_repl", "app": app, "applicationName": name, "scope": "once"}
	c.publishPermission("codex-cua-"+randomID(), "允许 Computer Use 本次操作「"+name+"」？", options, details, p)
	return true
}
