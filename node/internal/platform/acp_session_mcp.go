package platform

import (
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"
)

const maxACPSessionMCP = 8

func decodeACPSessionMCP(raw []byte) ([]syncMCPConfig, error) {
	var entries []json.RawMessage
	if len(raw) > maxACPSessionMCP*resourceSyncMaxBytes || !utf8.Valid(raw) || json.Unmarshal(raw, &entries) != nil || entries == nil || len(entries) > maxACPSessionMCP {
		return nil, fmt.Errorf("ACP session MCP requires a JSON array of at most %d HTTP servers", maxACPSessionMCP)
	}
	configs := make([]syncMCPConfig, 0, len(entries))
	seen := make(map[string]bool, len(entries))
	for i, entry := range entries {
		config, err := decodeSyncMCP(entry, "acp")
		if err != nil {
			return nil, fmt.Errorf("ACP session MCP server %d: %w", i+1, err)
		}
		if config.BearerTokenEnvVar != "" {
			return nil, errors.New("ACP session MCP cannot use environment variables; supply bearerToken directly or omit authentication")
		}
		name := strings.ToLower(config.Name)
		if seen[name] {
			return nil, errors.New("ACP session MCP server names must be unique ignoring case")
		}
		seen[name] = true
		configs = append(configs, config)
	}
	return configs, nil
}

func acpSessionServers(configs []syncMCPConfig, capabilities map[string]any) ([]map[string]any, error) {
	servers := make([]map[string]any, 0, len(configs))
	if len(configs) == 0 {
		return servers, nil
	}
	if !boolValue(objectValue(capabilities, "mcpCapabilities"), "http") {
		return nil, errors.New("the selected HTTP MCP servers require an ACP Harness advertising agentCapabilities.mcpCapabilities.http=true")
	}
	for _, config := range configs {
		headers := []map[string]string{}
		if config.BearerToken != "" {
			headers = append(headers, map[string]string{"name": "Authorization", "value": "Bearer " + config.BearerToken})
		}
		servers = append(servers, map[string]any{"name": config.Name, "type": "http", "url": config.URL, "headers": headers})
	}
	return servers, nil
}

// A Harness can echo the setup data in errors, diagnostics, or session updates.
// Include JSON-escaped copies for nested, stringified diagnostic payloads.
func acpMCPSecrets(configs []syncMCPConfig) []string {
	var secrets []string
	for _, config := range configs {
		for _, value := range []string{config.URL, config.BearerToken} {
			if value == "" {
				continue
			}
			secrets = append(secrets, value)
			encoded, _ := json.Marshal(value)
			escaped := string(encoded[1 : len(encoded)-1])
			if escaped != value {
				secrets = append(secrets, escaped)
			}
			if slashes := strings.ReplaceAll(escaped, "/", `\/`); slashes != escaped {
				secrets = append(secrets, slashes)
			}
		}
	}
	slices.SortFunc(secrets, func(a, b string) int { return len(b) - len(a) })
	return secrets
}

// Match short tokens as words so e.g. a test token "abc" does not corrupt
// arbitrary words, identifiers or protocol fields that contain those letters.
func newACPMCPRedactor(configs []syncMCPConfig) (*acpMCPRedactor, error) {
	secrets := acpMCPSecrets(configs)
	if len(secrets) == 0 {
		return nil, nil
	}
	patterns := make([]string, 0, len(secrets))
	for _, secret := range secrets {
		pattern := regexp.QuoteMeta(secret)
		if len(secret) < 8 {
			if isACPWordByte(secret[0]) {
				pattern = `\b` + pattern
			}
			if isACPWordByte(secret[len(secret)-1]) {
				pattern += `\b`
			}
		}
		patterns = append(patterns, pattern)
	}
	pattern, err := regexp.Compile(strings.Join(patterns, "|"))
	if err != nil {
		// Do not surface the expression: it contains the credentials.
		return nil, errors.New("could not protect the selected MCP credentials")
	}
	return &acpMCPRedactor{secrets: secrets, pattern: pattern}, nil
}

func isACPWordByte(c byte) bool {
	return c == '_' || '0' <= c && c <= '9' || 'a' <= c && c <= 'z' || 'A' <= c && c <= 'Z'
}

type acpMCPRedactor struct {
	secrets []string
	pattern *regexp.Regexp
}

func (r *acpMCPRedactor) receive(m map[string]any) {
	if value, ok := m["error"]; ok {
		m["error"] = r.clean(value)
	}
	// Initialization precedes injection. Keep negotiation fields intact.
	if result, ok := m["result"]; ok && objectValue(m, "result")["protocolVersion"] == nil {
		m["result"] = r.clean(result)
	}
	// Permission decisions must use original IDs and kinds. ACP redacts the
	// published permission request after processing them.
	if stringValue(m, "method") == "session/update" {
		m["params"] = r.clean(m["params"])
	}
}

func (r *acpMCPRedactor) clean(value any) any {
	switch v := value.(type) {
	case string:
		return r.text(v)
	case []any:
		for i, item := range v {
			v[i] = r.clean(item)
		}
	case map[string]any:
		clean := make(map[string]any, len(v))
		for key, item := range v {
			clean[r.text(key)] = r.clean(item)
		}
		return clean
	}
	return value
}

func (r *acpMCPRedactor) text(value string) string {
	if !r.pattern.MatchString(value) {
		return value
	}
	return r.pattern.ReplaceAllLiteralString(value, "[redacted]")
}
