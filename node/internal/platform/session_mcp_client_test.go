package platform

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
)

func TestSessionMCPDownloadAndOpen(t *testing.T) {
	profile := corePeer(t, "acp-mcp-peer-new")
	profile.Args[0] = "-test.run=^TestACPSessionMCPPeer$"
	r := catalogRuntime(t, profile)
	_, token := r.store.Credentials()
	var downloads atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if req.Method != "GET" || req.Header.Get("Authorization") != "Bearer "+token {
			t.Error("missing node authentication")
			w.WriteHeader(401)
			return
		}
		switch req.URL.Path {
		case "/api/v1/machines/node-fixture/commands":
			fmt.Fprintf(w, `{"sessionMcp":true,"commands":[{"type":"open","id":"fixture","sessionId":"selected","payload":{"harnessId":"peer","cwd":%q,"sessionMcpCount":2}}]}`, r.cfg.Roots[0])
		case "/api/v1/machines/node-fixture/commands/fixture/session-mcp":
			downloads.Add(1)
			fmt.Fprintf(w, `{"servers":[{"name":"tools","transport":"http","url":%q,"bearerToken":%q},{"name":"local","transport":"http","url":"http://127.0.0.1:12345"}]}`, acpTestEndpoint, acpTestBearer)
		default:
			w.WriteHeader(403)
			fmt.Fprintf(w, `{"error":{"message":%q}}`, acpTestBearer)
		}
	}))
	defer server.Close()
	r.client = NewClient(server.URL, r.store)
	if _, ok := r.heartbeatPayload()["sessionMcp"]; ok {
		t.Fatal("new JSON field would break legacy Controllers")
	}
	commands, err := r.client.Commands(r.ctx)
	if err != nil || len(commands) != 1 || r.heartbeatPayload()["sessionMcp"] != true {
		t.Fatal("capability handshake failed", err)
	}
	if err = r.open(commands[0]); err != nil {
		t.Fatal(err)
	}
	if len(r.cfg.Harnesses[0].sessionMCP) != 0 || downloads.Load() != 1 || strings.Contains(fmt.Sprint(commands), acpTestBearer) {
		t.Fatal("expected one private download and no cached credentials")
	}
	for _, invalid := range []any{-1.0, 0.0, 1.5, 9.0, "2", nil} {
		if _, err = r.client.sessionMCPConfigs(r.ctx, "fixture", invalid); err == nil {
			t.Fatal("invalid count accepted")
		}
	}
	if downloads.Load() != 1 {
		t.Fatal("invalid count triggered download")
	}
	if _, err = r.client.sessionMCPConfigs(r.ctx, "fixture", 1.0); err == nil {
		t.Fatal("server count mismatch accepted")
	}
	if _, err = r.client.sessionMCPConfigs(r.ctx, "denied", 1.0); err == nil || strings.Contains(err.Error(), acpTestBearer) {
		t.Fatal("HTTP error exposed credentials")
	}
}
