package app

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
	"github.com/yttydcs/forkself/controller/internal/testkit"
)

func TestBrowserSessionTableCollaborationPG(t *testing.T) {
	dsn, es := testkit.PostgresAndElasticsearch(t)
	cfg := appTestConfig(t, dsn)
	cfg.ElasticsearchURL, cfg.ElasticsearchUser, cfg.ElasticsearchPassword, cfg.ElasticsearchIndex = es.URL, es.User, es.Password, es.Index
	_, owner := serveApp(t, cfg)
	owner.signIn("bootstrap", "browser@example.test", "")
	other := browserLogin(t, owner, true)
	project := owner.account("/api/v1/projects", `{"name":"Shared"}`, 201)["id"].(string)
	table := owner.account("/api/v1/tables", fmt.Sprintf(`{"scope":"project","projectId":%q,"name":"Shared"}`, project), 201)["table"].(map[string]any)
	path := "/api/v1/tables/" + table["id"].(string)
	share := owner.account(path+"/shares", `{"mode":"public","permission":"read","contentMode":"live","permanent":true,"maxViews":1}`, 201)["share"].(map[string]any)
	guest := &client{url: owner.url, testing: t}
	public := "/api/v1/public-table-shares/" + share["shareToken"].(string)
	_, view := guest.request("POST", public+"/open", `{"visitorId":"visitor_one"}`, "", "", 200)

	ctx, cancel := context.WithTimeout(t.Context(), 8*time.Second)
	defer cancel()
	dial := func(c *client, url string) *websocket.Conn {
		t.Helper()
		headers := http.Header{"Origin": {owner.url}}
		if c.cookie != nil {
			headers.Set("Cookie", c.cookie.String())
		}
		conn, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(owner.url, "http")+url+"/collab", &websocket.DialOptions{HTTPHeader: headers})
		require(t, err)
		t.Cleanup(func() { conn.CloseNow() })
		return conn
	}
	expect := func(conn *websocket.Conn, kind string) {
		t.Helper()
		for {
			var frame map[string]any
			err := wsjson.Read(ctx, conn, &frame)
			if kind == "closed" && err != nil && !errors.Is(err, context.DeadlineExceeded) && ctx.Err() == nil {
				return
			}
			require(t, err)
			if frame["type"] == "presence" {
				continue
			}
			if frame["type"] != kind {
				t.Fatalf("got %v, want %s", frame["type"], kind)
			}
			return
		}
	}
	current, revoked, visitor := dial(owner, path), dial(other, path), dial(guest, public)
	hello := map[string]string{"type": "hello"}
	for _, socket := range []*websocket.Conn{current, revoked} {
		require(t, wsjson.Write(ctx, socket, hello))
		expect(socket, "welcome")
	}
	require(t, wsjson.Write(ctx, visitor, map[string]any{"type": "hello", "visitorId": "visitor_one", "viewToken": view["viewToken"]}))
	expect(visitor, "welcome")

	pending := dial(other, path)
	_, list := owner.request("GET", browserAPI+"sessions", "", "", "", 200)
	id := list["sessions"].([]any)[1].(map[string]any)["id"].(string)
	owner.request("DELETE", browserAPI+"sessions/"+id, "", "", "", 200)
	require(t, wsjson.Write(ctx, pending, hello))
	expect(pending, "closed")
	expect(revoked, "closed")
	owner.account(path+"/rows/append", `{"rows":[{"Title":"After revoke"}]}`, 200)
	expect(current, "mutated")
	expect(visitor, "mutated")
	owner.account(browserAPI+"logout", "{}", 200)
	expect(current, "closed")
	require(t, wsjson.Write(ctx, visitor, map[string]string{"type": "ping"}))
	expect(visitor, "pong")
}
