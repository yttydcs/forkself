package platform

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
)

// The resource payload must not be journaled with the command, copied into a
// catalog probe, embedded in the prompt, or included in a profile fingerprint.
func (c *Client) sessionMCPConfigs(ctx context.Context, commandID string, rawCount any) ([]syncMCPConfig, error) {
	count, ok := rawCount.(float64)
	if !ok || count < 1 || count > maxACPSessionMCP || count != float64(int(count)) || !safeID.MatchString(commandID) {
		return nil, errors.New("invalid session MCP request")
	}
	id, token := c.store.Credentials()
	if !safeID.MatchString(id) || token == "" {
		return nil, errors.New("session MCP requires an enrolled Node")
	}
	var result struct {
		Servers json.RawMessage `json:"servers"`
	}
	if err := c.request(ctx, http.MethodGet, "/machines/"+id+"/commands/"+commandID+"/session-mcp", token, nil, &result); err != nil {
		return nil, errors.New("session MCP download failed; check the selected personal configurations, variables and device access")
	}
	configs, err := decodeACPSessionMCP(result.Servers)
	if err != nil {
		return nil, err
	}
	if len(configs) != int(count) {
		return nil, errors.New("session MCP server count does not match the authorized selection")
	}
	return configs, nil
}
