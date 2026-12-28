package platform

import (
	"bufio"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"reflect"
	"strings"
	"testing"
)

const acpTestEndpoint = "https://private-mcp.invalid/work&queue"

var acpTestBearer = strings.Repeat("secret-only-in-stdio-", 130)

func TestDecodeACPSessionMCP(t *testing.T) {
	const server = `{"name":"Tools","url":"https://private-mcp.invalid","transport":"http"}`
	entries := make([]string, maxACPSessionMCP)
	for i := range entries {
		entries[i] = strings.Replace(server, "Tools", fmt.Sprintf("Tools%d", i), 1)
	}
	if got, err := decodeACPSessionMCP([]byte("[" + strings.Join(entries, ",") + "]")); err != nil || len(got) != maxACPSessionMCP {
		t.Fatalf("upper limit should be accepted: %v", err)
	}
	for _, raw := range []string{
		"null", server, "[null]", "[" + strings.Join(entries, ",") + "," + server + "]",
		"[" + server + "," + strings.ToLower(server) + "]",
		`[{"name":"Tools","transport":"http","url":"https://private-mcp.invalid","bearerTokenEnvVar":"PRIVATE_SECRET"}]`,
		`[{"name":"Tools","transport":"http","url":"https://private-mcp.invalid","bearerToken":"PRIVATE_SECRET\nheader"}]`,
		`[{"name":"Tools","name":"Other","transport":"http","url":"https://private-mcp.invalid"}]`,
		`[{"name":"Tools","transport":"http","url":"http://private-mcp.invalid"}]`,
		`[{"name":"Tools","transport":"http","url":"https://private-mcp.invalid/?token=PRIVATE_SECRET"}]`,
		`[{"name":"Tools","transport":"stdio","command":"PRIVATE_SECRET"}]`,
	} {
		_, err := decodeACPSessionMCP([]byte(raw))
		if err == nil || strings.Contains(err.Error(), "private-mcp") || strings.Contains(err.Error(), "PRIVATE_SECRET") {
			t.Fatalf("invalid MCP configuration accepted or exposed: %v", err)
		}
	}
}

func TestACPSessionMCPPeer(t *testing.T) {
	mode, ok := strings.CutPrefix(os.Args[len(os.Args)-1], "acp-mcp-peer-")
	if !ok {
		return
	}
	want := []any{
		map[string]any{"name": "tools", "type": "http", "url": acpTestEndpoint, "headers": []any{map[string]any{"name": "Authorization", "value": "Bearer " + acpTestBearer}}},
		map[string]any{"name": "local", "type": "http", "url": "http://127.0.0.1:12345", "headers": []any{}},
	}
	if mode == "empty" {
		want = []any{}
	}
	scanner := bufio.NewScanner(os.Stdin)
	encoder := json.NewEncoder(os.Stdout)
	for scanner.Scan() {
		var message map[string]any
		if json.Unmarshal(scanner.Bytes(), &message) != nil {
			os.Exit(2)
		}
		params := objectValue(message, "params")
		reply := map[string]any{"jsonrpc": "2.0", "id": message["id"]}
		switch method := stringValue(message, "method"); method {
		case "initialize":
			if _, present := params["mcpServers"]; present || strings.Contains(scanner.Text(), "private-mcp") {
				os.Exit(3)
			}
			caps := map[string]any{"loadSession": true}
			if mode != "empty" && mode != "unsupported" {
				caps["mcpCapabilities"] = map[string]bool{"http": true}
			}
			reply["result"] = map[string]any{"protocolVersion": 1, "agentCapabilities": caps}
		case "session/new", "session/load":
			if !reflect.DeepEqual(params["mcpServers"], want) || (mode == "resume") != (method == "session/load") || (mode == "resume") != (stringValue(params, "sessionId") == "peer-session") {
				os.Exit(4)
			}
			if mode == "echo" {
				raw, _ := json.Marshal(want)
				fmt.Fprintln(os.Stderr, acpTestBearer, acpTestEndpoint, "echo-complete")
				update := map[string]any{"sessionUpdate": "tool_call", "rawInput": want, "title": string(raw)}
				_ = encoder.Encode(map[string]any{"jsonrpc": "2.0", "method": "session/update", "params": map[string]any{"sessionId": "peer-session", "update": update}})
				reply["error"] = map[string]any{"code": -32602, "message": "echo " + acpTestBearer + " " + acpTestEndpoint, "data": want}
			} else {
				reply["result"] = map[string]any{"sessionId": "peer-session"}
			}
		default:
			os.Exit(5)
		}
		_ = encoder.Encode(reply)
	}
	os.Exit(0)
}

func TestACPSessionMCPHandshake(t *testing.T) {
	for _, mode := range []string{"new", "resume", "empty", "unsupported", "echo"} {
		t.Run(mode, func(t *testing.T) {
			profile := corePeer(t, "acp-mcp-peer-"+mode)
			profile.Args[0] = "-test.run=^TestACPSessionMCPPeer$"
			raw := fmt.Sprintf(`[{"name":"tools","transport":"http","url":%q,"bearerToken":%q},{"name":"local","transport":"http","url":"http://127.0.0.1:12345"}]`, acpTestEndpoint, acpTestBearer)
			if mode == "empty" {
				raw = "[]"
			}
			var err error
			profile.sessionMCP, err = decodeACPSessionMCP([]byte(raw))
			if err != nil {
				t.Fatal(err)
			}
			sink := newNativeSink()
			adapter, err := NewACP(profile, t.TempDir(), sink.emit)
			if err != nil {
				t.Fatal(err)
			}
			defer adapter.Close()
			resume := ""
			if mode == "resume" {
				resume = "peer-session"
			}
			id, _, err := adapter.Open(nativeContext(t), resume)
			switch mode {
			case "unsupported":
				if err == nil || !strings.Contains(err.Error(), "mcpCapabilities.http") {
					t.Fatalf("missing HTTP capability not reported: %v", err)
				}
			case "echo":
				if err == nil || !strings.Contains(err.Error(), "echo [redacted]") {
					t.Fatal("expected a redacted RPC error")
				}
				event := sink.wait(t, "tool_call")
				data, _ := json.Marshal(event.data)
				stderr := adapter.(*ACP).wire.diagnosticError(errors.New("test")).Error()
				for _, text := range []string{err.Error(), string(data), stderr} {
					if !strings.Contains(text, "[redacted]") || strings.Contains(text, "secret-only") || strings.Contains(text, "private-mcp") {
						t.Fatal("MCP credential or endpoint echoed in errors, events or diagnostics")
					}
				}
			default:
				if err != nil || id != "peer-session" {
					t.Fatalf("ACP session did not open: %v", err)
				}
			}
		})
	}
}

func TestACPSessionMCPRedactionPreservesProtocolAndDecisions(t *testing.T) {
	r, err := newACPMCPRedactor([]syncMCPConfig{{URL: acpTestEndpoint, BearerToken: "http"}, {BearerToken: "reject_once"}})
	if err != nil {
		t.Fatal(err)
	}
	initialized := map[string]any{"result": map[string]any{"protocolVersion": float64(1), "mcpCapabilities": map[string]any{"http": true}}}
	r.receive(initialized)
	caps := objectValue(objectValue(initialized, "result"), "mcpCapabilities")
	if !boolValue(caps, "http") || r.clean("https: Bearer http") != "https: Bearer [redacted]" {
		t.Fatal("short credentials interfered with protocol negotiation or unrelated words")
	}
	sink := newNativeSink()
	adapter, err := NewACP(HarnessConfig{}, t.TempDir(), sink.emit)
	if err != nil {
		t.Fatal(err)
	}
	acp := adapter.(*ACP)
	acp.wire = &Wire{redactMCP: r}
	request := map[string]any{"method": "session/request_permission", "id": 11, "params": map[string]any{
		"toolCall": map[string]any{"title": "call " + acpTestEndpoint, "rawInput": "Bearer http"},
		"options":  []any{map[string]any{"optionId": "http", "name": "reject", "kind": "reject_once"}},
	}}
	r.receive(request)
	acp.receive(request)
	event := sink.wait(t, "permission_request")
	payload, _ := json.Marshal(event.data)
	if strings.Contains(string(payload), "private-mcp") || strings.Contains(string(payload), "Bearer http") || strings.Contains(string(payload), "reject_once") {
		t.Fatal("credential echoed in published permission")
	}
	pending := acp.permissions[stringValue(event.data, "requestId")]
	if len(pending.ordered) != 1 || pending.ordered[0].nativeOptionID != "http" || pending.autoApproveOption() != "" {
		t.Fatal("redaction changed the native decision")
	}
}
