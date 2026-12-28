package controlhttp

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"

	"github.com/yttydcs/forkself/controller/internal/api"
	"github.com/yttydcs/forkself/controller/internal/contract"
	"github.com/yttydcs/forkself/controller/internal/control/fleet"
	"github.com/yttydcs/forkself/controller/internal/control/sessions"
)

func checkSessionMCPSelection(m fleet.Machine, harness string) error {
	for _, item := range m.Harnesses {
		if m.SessionMCP && item.ID == harness && item.Protocol == "acp" && item.Available {
			return nil
		}
	}
	return problem(422, "SESSION_MCP_UNAVAILABLE", "Choose an available ACP Harness on a Node with session MCP support.")
}

// Resolve through the same private resource and template path used by native
// sync. Only resource IDs are retained in session metadata. Recheck on resume.
func (h *Handler) resolveSessionMCP(ctx context.Context, owner string, m fleet.Machine, harness string, ids []string) ([]json.RawMessage, error) {
	if len(ids) == 0 || len(ids) > 8 {
		return nil, invalid("Choose between one and eight personal HTTP MCP configurations.")
	}
	if m.OwnerID != owner || m.Revoked || m.Kind == "kubernetes_cluster" || m.ClusterID != "" {
		return nil, problem(403, "SESSION_MCP_OWNER_REQUIRED", "Session MCP requires a device you own.")
	}
	// A freshly restarted Node may receive an authorized reopen before its
	// second heartbeat advertises sessionMcp and finishes discovery. The
	// protocol and device must still match the original binding.
	supported := false
	for _, item := range m.Harnesses {
		if item.ID == harness && item.Protocol == "acp" {
			supported = true
			break
		}
	}
	if !supported || h.ResourceSnapshot == nil {
		return nil, problem(422, "SESSION_MCP_UNAVAILABLE", "Choose an available ACP Harness on a Node with session MCP support.")
	}
	servers := make([]json.RawMessage, 0, len(ids))
	seenIDs, names := make(map[string]bool), make(map[string]bool)
	for _, id := range ids {
		if !contract.EntityID(id).Valid() || seenIDs[id] {
			return nil, invalid("Choose distinct MCP resource IDs.")
		}
		seenIDs[id] = true
		snapshot, err := h.ResourceSnapshot(ctx, owner, id, m, h.security.publicOrigin)
		if err != nil {
			return nil, err
		}
		// Validate the selection before creating the session. The Node also
		// checks the final bytes, URL, duplicate keys and authentication policy.
		var server struct {
			Name        string `json:"name"`
			Transport   string `json:"transport"`
			URL         string `json:"url"`
			BearerToken string `json:"bearerToken,omitempty"`
		}
		if snapshot.Category != "mcp" || snapshot.Kind != "json" || len(snapshot.Content) > 64<<10 ||
			api.DecodeJSON(snapshot.Content, &server) != nil || server.Transport != "http" ||
			strings.TrimSpace(server.Name) == "" || strings.TrimSpace(server.URL) == "" {
			return nil, invalid("Select a personal HTTP MCP JSON with name, transport, url and optional bearerToken. Environment variable references are not supported.")
		}
		key := strings.ToLower(server.Name)
		if names[key] {
			return nil, invalid("Choose MCP servers with distinct names.")
		}
		names[key] = true
		servers = append(servers, json.RawMessage(snapshot.Content))
	}
	return servers, nil
}

func (h *Handler) sessionMCP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	n, err := h.Node(r)
	if err != nil {
		api.WriteError(w, err)
		return
	}
	node := sessions.Node{Instance: sessions.Instance{MachineID: n.MachineID, InstanceID: n.InstanceID}, Token: n.Token}
	owner, harness, ids, err := h.Control.Sessions.SessionMCPResources(r.Context(), node, r.PathValue("commandId"))
	if err != nil {
		api.WriteError(w, err)
		return
	}
	m, err := h.Control.Fleet.Machine(r.Context(), owner, n.MachineID, h.now())
	if err != nil {
		api.WriteError(w, err)
		return
	}
	if m.InstanceID != n.InstanceID {
		api.WriteError(w, missing())
		return
	}
	servers, err := h.resolveSessionMCP(r.Context(), owner, m, harness, ids)
	if err != nil {
		api.WriteError(w, problem(409, "SESSION_MCP_UNAVAILABLE", "Cannot resolve the session's personal HTTP MCP configuration. Check access, variables and the selected device."))
		return
	}
	api.WriteJSON(w, 200, map[string]any{"servers": servers})
}
