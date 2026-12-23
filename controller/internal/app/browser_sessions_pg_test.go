package app

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
	"github.com/yttydcs/forkself/controller/internal/testkit"
)

const browserAPI = "/api/v1/auth/"

func browserLogin(t *testing.T, site *client, remember bool) *client {
	t.Helper()
	c := &client{testing: t, url: site.url}
	res, out := c.request("POST", browserAPI+"login", fmt.Sprintf(`{"email":"browser@example.test","password":%q,"rememberMe":%t}`, appPassword, remember), "", "", 200)
	c.cookie, c.csrf = res.Cookies()[0], out["csrfToken"].(string)
	return c
}

func TestBrowserSessionActivityPG(t *testing.T) {
	var offset atomic.Int64
	start := time.Now().UTC().Truncate(time.Second)
	cfg := appTestConfig(t, testkit.Postgres(t))
	cfg.Now = func() time.Time { return start.Add(time.Duration(offset.Load())) }
	_, original := serveApp(t, cfg)
	original.signIn("bootstrap", "browser@example.test", "")
	fixed := browserLogin(t, original, false)
	remembered := browserLogin(t, original, true)
	const day = 24 * time.Hour
	for c, duration := range map[*client]time.Duration{original: 12 * time.Hour, fixed: 12 * time.Hour, remembered: 30 * day} {
		if c.cookie.MaxAge != int(duration.Seconds()) || !c.cookie.Expires.Equal(start.Add(duration)) || !c.cookie.HttpOnly {
			t.Fatal("bad lifetime or cookie flags")
		}
	}
	post := func(c *client, expected int) *http.Response {
		res, _ := c.request("POST", browserAPI+"activity", "{}", "", "", expected)
		return res
	}
	if len(post(remembered, 200).Cookies()) > 0 {
		t.Fatal("renewed an immediately repeated request")
	}
	offset.Store(int64(11 * time.Hour))
	if len(post(fixed, 200).Cookies()) > 0 {
		t.Fatal("ordinary login should not extend")
	}
	offset.Store(int64(12 * time.Hour))
	post(fixed, 401)
	post(original, 401)
	offset.Store(int64(29 * day))
	res, _ := remembered.request("GET", browserAPI+"me", "", "", "", 200)
	if len(res.Cookies()) > 0 {
		t.Fatal("passive read extended the login")
	}
	_, list := remembered.request("GET", browserAPI+"sessions", "", "", "", 200)
	rows := list["sessions"].([]any)
	if len(rows) != 1 {
		t.Fatalf("unexpected expiry or expired entries: %v", list)
	}
	expires, err := time.Parse(time.RFC3339, rows[0].(map[string]any)["expiresAt"].(string))
	require(t, err)
	if !expires.Equal(start.Add(30 * day)) {
		t.Fatal("passive requests changed the original expiry")
	}
	noCSRF := *remembered
	noCSRF.csrf = ""
	post(&noCSRF, 403)
	remembered.request("POST", browserAPI+"activity", `{"rememberMe":true}`, "", "", 400)
	cookies := post(remembered, 200).Cookies()
	if len(cookies) != 1 || cookies[0].Value != remembered.cookie.Value || cookies[0].MaxAge != int((30*day).Seconds()) || !cookies[0].Expires.Equal(start.Add(59*day)) {
		t.Fatal("renewal must keep the same login and update the browser deadline")
	}
	offset.Store(int64(31 * day))
	remembered.request("GET", browserAPI+"me", "", "", "", 200)
	offset.Store(int64(59 * day))
	post(remembered, 401)
}

func TestBrowserSessionRevokePG(t *testing.T) {
	_, owner := serveApp(t, appTestConfig(t, testkit.Postgres(t)))
	owner.signIn("bootstrap", "browser@example.test", "")
	other := browserLogin(t, owner, true)
	project := owner.account("/api/v1/projects", `{"name":"Test"}`, 201)["id"].(string)
	invite := owner.account("/api/v1/projects/"+project+"/invitations", `{"role":"viewer","permanent":true}`, 201)
	member := &client{testing: t, url: owner.url}
	member.signIn("register", "someone@example.test", invite["inviteToken"].(string))
	list := func(c *client) []any {
		_, body := c.request("GET", browserAPI+"sessions", "", "", "", 200)
		return body["sessions"].([]any)
	}
	sessions := list(owner)
	if len(sessions) != 2 || len(list(member)) != 1 {
		t.Fatal("login isolation failed")
	}
	ids := make([]string, len(sessions))
	for i, v := range sessions {
		row := v.(map[string]any)
		if len(row) != 7 || row["current"] != (i == 0) || row["rememberMe"] != (i == 1) || row["deviceName"] == "" {
			t.Fatal("unexpected public login fields")
		}
		ids[i] = row["id"].(string)
		if len(ids[i]) != 36 {
			t.Fatal("login ID must be separate from credential and hash")
		}
	}
	revoke := func(c *client, id string, status int) {
		c.request("DELETE", browserAPI+"sessions/"+id, "", "", "", status)
	}
	revoke(member, ids[1], 404)
	revoke(owner, ids[0], 404)
	revoke(owner, "invalid", 400)
	unsafe := *owner
	unsafe.csrf = ""
	revoke(&unsafe, ids[1], 403)
	ctx, cancel := context.WithTimeout(t.Context(), 6*time.Second)
	defer cancel()
	socket, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(owner.url, "http")+"/api/v1/stream", &websocket.DialOptions{HTTPHeader: http.Header{"Origin": {other.url}, "Cookie": {other.cookie.String()}}})
	require(t, err)
	defer socket.CloseNow()
	var frame map[string]any
	require(t, wsjson.Read(ctx, socket, &frame))
	revoke(owner, ids[1], 200)
	if _, _, err = socket.Read(ctx); err == nil || errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("remote device stayed connected: %v", err)
	}
	other.request("GET", browserAPI+"me", "", "", "", 401)
	other.request("POST", browserAPI+"activity", "{}", "", "", 401)
	owner.request("GET", browserAPI+"me", "", "", "", 200)
	revoke(owner, ids[1], 404)
	if len(list(owner)) != 1 || len(list(member)) != 1 {
		t.Fatal("incorrect session removed")
	}
}
