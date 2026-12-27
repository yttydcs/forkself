package app

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
	"github.com/yttydcs/forkself/controller/internal/contract"
	"github.com/yttydcs/forkself/controller/internal/testkit"
)

const layoutURL = "/api/v1/workspace-layout"

func layoutFixtureTab(tab, pane int) string {
	return fmt.Sprintf(`{"id":"%032x","root":{"type":"pane","id":"%032x","resource":{"kind":"session","sessionId":"s%d"}},"focusedPaneId":"%032x"}`, tab, pane, pane, pane)
}

func firstLayout() string {
	return fmt.Sprintf(`{"revision":0,"activeTabId":"%032x","order":["%032x","%032x"],"tabs":[%s,%s]}`, 1, 1, 2, layoutFixtureTab(2, 4), layoutFixtureTab(1, 3))
}

func TestWorkspaceLayoutHTTP(t *testing.T) {
	cfg := appTestConfig(t, testkit.Postgres(t))
	a, c := serveApp(t, cfg)
	c.request("GET", layoutURL, "", "", "", 401)
	c.signIn("bootstrap", "layout@example.test", "")
	c.request("GET", layoutURL, "", "asess_invalid", "", 401)
	get := func(query string) map[string]any {
		t.Helper()
		_, data := c.request("GET", layoutURL+query, "", "", "", 200)
		return data
	}
	if d := get(""); len(d) != 2 || d["revision"] != 0.0 || d["layout"] != nil {
		t.Fatal(d)
	}
	for _, q := range []string{"?since=-1", "?since=3&since=3", "?since=1.2", "?userId=other"} {
		c.request("GET", layoutURL+q, "", "", "", 400)
	}
	c.account(layoutURL, `{"revision":0,"userId":"other"}`, 400)
	c.account(layoutURL, fmt.Sprintf(`{"revision":0,"activeTabId":"%032x","order":["%032x"]}`, 1, 1), 400)
	const firstKey = "04d08e02-e3d0-46db-99be-5dc1bd209e29"
	for range 2 {
		_, data := c.request("POST", layoutURL, firstLayout(), "", firstKey, 200)
		if len(data) != 1 || data["revision"] != 1.0 {
			t.Fatal(data)
		}
	}
	if d := c.account(layoutURL, firstLayout(), 409); d["error"].(map[string]any)["code"] != "WORKSPACE_LAYOUT_CONFLICT" {
		t.Fatal(d)
	}
	first := get("")["layout"].(map[string]any)
	if first["tabs"].([]any)[0].(map[string]any)["id"] != first["activeTabId"] {
		t.Fatal("tab order lost", first)
	}
	if d := get("?since=1"); len(d) != 1 || d["revision"] != 1.0 {
		t.Fatal("unchanged snapshot expanded", d)
	}
	// Collide with an unchanged tab. Its owner, the old copy of the
	// changed tab and the revision must all survive the failed transaction.
	c.account(layoutURL, fmt.Sprintf(`{"revision":1,"tabs":[%s]}`, layoutFixtureTab(2, 3)), 400)
	c.account(layoutURL, fmt.Sprintf(`{"revision":1,"tabs":[%s]}`, layoutFixtureTab(5, 6)), 400)
	c.account(layoutURL, fmt.Sprintf(`{"revision":1,"order":["%032x"]}`, 2), 400)
	c.account(layoutURL, fmt.Sprintf(`{"revision":1,"activeTabId":"%032x","order":["%032x","%032x"]}`, 2, 2, 1), 200)
	if d := get("?since=1"); d["revision"] != 2.0 || d["tabs"] == nil || len(d["tabs"].([]any)) != 0 || d["activeTabId"] != d["order"].([]any)[0] {
		t.Fatal("order-only update", d)
	}
	c.account(layoutURL, fmt.Sprintf(`{"revision":2,"tabs":[%s]}`, layoutFixtureTab(2, 5)), 200)
	if d := get("?since=2"); d["revision"] != 3.0 || len(d["tabs"].([]any)) != 1 || len(d["order"].([]any)) != 2 {
		t.Fatal("wrong delta", d)
	}
	usageTab := fmt.Sprintf(`{"id":"%032x","focusedPaneId":"%032x","root":{
		"type":"split","id":"%032x","direction":"horizontal","ratio":0.5,
		"first":{"type":"pane","id":"%032x","resource":{"kind":"work-overview"}},
		"second":{"type":"pane","id":"%032x","resource":{"kind":"work-usage"}}
	}}`, 2, 3, 6, 7, 3)
	var wantTab map[string]any
	require(t, json.Unmarshal([]byte(usageTab), &wantTab))
	c.account(layoutURL, fmt.Sprintf(`{"revision":3,"tabs":[%s,%s]}`, layoutFixtureTab(1, 5), usageTab), 200)
	c.account(layoutURL, fmt.Sprintf(`{"revision":4,"order":["%032x"]}`, 2), 200)
	if d := get("?since=1"); d["revision"] != 5.0 || !reflect.DeepEqual(d["tabs"], []any{wantTab}) || len(d["order"].([]any)) != 1 {
		t.Fatal("expected only the updated usage split in the delta", d)
	}
	if d := get("?since=99"); d["layout"] == nil || d["order"] != nil {
		t.Fatal("stale client cursor requires a full snapshot", d)
	}
	a.Close()
	_, c = serveApp(t, cfg)
	c.signIn("login", "layout@example.test", "")
	if d := get(""); d["revision"] != 5.0 || !reflect.DeepEqual(d["layout"].(map[string]any)["tabs"], []any{wantTab}) {
		t.Fatal("restart lost the saved layout", d)
	}
}

func TestWorkspaceLayoutAttachmentViewsAcrossDevices(t *testing.T) {
	_, first := serveApp(t, appTestConfig(t, testkit.Postgres(t)))
	const email = "layout-previews@example.test"
	first.signIn("bootstrap", email, "")
	layout := strings.Replace(firstLayout(), `"kind":"session","sessionId":"s3"`,
		`"kind":"attachment","sessionId":"s3","assetId":"prototype","viewId":"web"`, 1)
	layout = strings.Replace(layout, `"kind":"session","sessionId":"s4"`,
		`"kind":"attachment","sessionId":"s3","assetId":"prototype","viewId":"source"`, 1)
	first.account(layoutURL, strings.Replace(layout, `"viewId":"web"`, `"viewId":"unsupported"`, 1), 400)
	first.account(layoutURL, layout, 200)
	second := &client{testing: t, url: first.url, key: 100}
	second.signIn("login", email, "")
	_, snapshot := second.request("GET", layoutURL, "", "", "", 200)
	tabs := snapshot["layout"].(map[string]any)["tabs"].([]any)
	for i, view := range []string{"web", "source"} {
		resource := tabs[i].(map[string]any)["root"].(map[string]any)["resource"].(map[string]any)
		if resource["viewId"] != view || resource["assetId"] != "prototype" {
			t.Fatalf("lost attachment view %s across devices", view)
		}
	}
}

func TestWorkspaceLayoutTabAliasAcrossDevices(t *testing.T) {
	_, first := serveApp(t, appTestConfig(t, testkit.Postgres(t)))
	const email = "layout-tabs@example.test"
	first.signIn("bootstrap", email, "")
	first.account(layoutURL, firstLayout(), 200)
	second := &client{testing: t, url: first.url, key: 100}
	second.signIn("login", email, "")
	_, initial := second.request("GET", layoutURL+"?sidebar=1", "", "", "", 200)
	layout := initial["layout"].(map[string]any)
	tab := layout["tabs"].([]any)[0].(map[string]any)
	patch := func(revision int) string {
		data, err := json.Marshal(map[string]any{"revision": revision, "tabs": []any{tab}})
		require(t, err)
		return string(data)
	}
	tab["alias"] = "SIT / UAT 🧪"
	first.account(layoutURL, patch(1), 200)
	second.account(layoutURL, patch(1), 409)
	_, delta := second.request("GET", layoutURL+"?since=1&sidebar=1", "", "", "", 200)
	if delta["revision"] != 2.0 || !reflect.DeepEqual(delta["tabs"], []any{tab}) {
		t.Fatal("rename must update just the named tab", delta)
	}
	_, snapshot := second.request("GET", layoutURL+"?sidebar=1", "", "", "", 200)
	if !reflect.DeepEqual(snapshot["layout"], layout) {
		t.Fatal("full layout did not preserve the tab name and original resources", snapshot)
	}
	tab["locked"] = true
	second.account(layoutURL, patch(2), 200)
	_, locked := first.request("GET", layoutURL+"?since=2&sidebar=1", "", "", "", 200)
	if locked["revision"] != 3.0 || !reflect.DeepEqual(locked["tabs"], []any{tab}) {
		t.Fatal("locking the tab must preserve the alias and resources", locked)
	}
	delete(tab, "alias")
	first.account(layoutURL, patch(3), 200)
	_, restored := second.request("GET", layoutURL+"?sidebar=1", "", "", "", 200)
	if restored["revision"] != 4.0 || !reflect.DeepEqual(restored["layout"], layout) {
		t.Fatal("a restored layout must preserve the tab lock after clearing the alias", restored)
	}
	delete(tab, "locked")
	second.account(layoutURL, patch(4), 200)
	_, cleared := first.request("GET", layoutURL+"?since=4&sidebar=1", "", "", "", 200)
	if cleared["revision"] != 5.0 || !reflect.DeepEqual(cleared["tabs"], []any{tab}) {
		t.Fatal("unlocking did not restore the original tab", cleared)
	}
}

func TestWorkspaceLayoutSidebar(t *testing.T) {
	cfg := appTestConfig(t, testkit.Postgres(t))
	a, c := serveApp(t, cfg)
	const email = "layout-sidebar@example.test"
	c.signIn("bootstrap", email, "")
	get := func(suffix string) map[string]any {
		t.Helper()
		_, out := c.request("GET", layoutURL+suffix, "", "", "", 200)
		return out
	}
	for _, q := range []string{"?sidebar=0", "?sidebar=true", "?sidebar", "?sidebar=1&sidebar=1", "?sidebar=1&since=-1", "?sidebar=1&userId=other"} {
		c.request("GET", layoutURL+q, "", "", "", 400)
	}
	c.account(layoutURL, `{"revision":0,"sidebar":{}}`, 400)
	c.account(layoutURL, firstLayout(), 200)
	before := get("?sidebar=1")["layout"].(map[string]any)
	if _, found := before["sidebar"]; found {
		t.Fatal("invented sidebar for an older layout")
	}
	// Simulate the previous schema in this test's isolated database.
	_, err := a.state.Exec(t.Context(), "ALTER TABLE aib_cp_workspace_layouts DROP COLUMN sidebar")
	require(t, err)
	a.Close()
	a, c = serveApp(t, cfg)
	c.signIn("login", email, "")
	c.key = 100
	if !reflect.DeepEqual(get("?sidebar=1")["layout"], before) {
		t.Fatal("migrating a previous workspace changed its layout")
	}
	const sidebar = `{"width":311,"foldedProjects":["proj"],"expandedClusters":[],"collapsedActiveParents":[["p:s",""]]}`
	var want map[string]any
	require(t, json.Unmarshal([]byte(sidebar), &want))
	c.account(layoutURL, `{"revision":1,"sidebar":`+sidebar+`}`, 200)
	c.account(layoutURL, `{"revision":1,"sidebar":{}}`, 409)
	c.account(layoutURL, `{"revision":2,"sidebar":{"draft":"private"}}`, 400)
	if d := get("?since=1&sidebar=1"); d["revision"] != 2.0 || !reflect.DeepEqual(d["sidebar"], want) ||
		!reflect.DeepEqual(d["tabs"], []any{}) || len(d["order"].([]any)) != 2 || d["activeTabId"] != before["activeTabId"] {
		t.Fatal("unexpected sidebar delta", d)
	}
	if d := get("?sidebar=1&since=2"); len(d) != 1 || d["revision"] != 2.0 {
		t.Fatal("unchanged layout sent redundant data", d)
	}
	if _, found := get("")["layout"].(map[string]any)["sidebar"]; found {
		t.Fatal("legacy snapshot returned sidebar")
	}
	if _, found := get("?since=1")["sidebar"]; found {
		t.Fatal("legacy delta returned sidebar")
	}
	c.account(layoutURL, fmt.Sprintf(`{"revision":2,"activeTabId":"%032x"}`, 2), 200)
	c.account(layoutURL, fmt.Sprintf(`{"revision":3,"tabs":[%s]}`, layoutFixtureTab(2, 5)), 200)
	if d := get("?sidebar=1&since=1"); d["revision"] != 4.0 || !reflect.DeepEqual(d["sidebar"], want) || len(d["tabs"].([]any)) != 1 {
		t.Fatal("legacy writes did not preserve the sidebar", d)
	}
	a.Close()
	_, c = serveApp(t, cfg)
	c.signIn("login", email, "")
	c.key = 200
	for _, q := range []string{"?sidebar=1", "?since=99&sidebar=1"} {
		if d := get(q); d["revision"] != 4.0 || !reflect.DeepEqual(d["layout"].(map[string]any)["sidebar"], want) {
			t.Fatal("full snapshot lost sidebar after restart", d)
		}
	}
	c.account(layoutURL, `{"revision":4,"sidebar":{}}`, 200)
	if d := get("?since=4&sidebar=1"); !reflect.DeepEqual(d["sidebar"], map[string]any{}) {
		t.Fatal("empty replacement did not clear preferences", d)
	}
}

func TestWorkspaceLayoutCompareAndSwap(t *testing.T) {
	a, c := serveApp(t, appTestConfig(t, testkit.Postgres(t)))
	c.signIn("bootstrap", "cas-layout@example.test", "")
	res, _ := c.request("GET", layoutURL, "", "", "", 200)
	user := res.Header.Get("X-AIBuilder-Actor-Id")
	start := make(chan struct{})
	results := make(chan error, 8)
	for range cap(results) {
		go func() {
			<-start
			_, err := a.control.SaveWorkspaceLayout(t.Context(), user, []byte(firstLayout()))
			results <- err
		}()
	}
	close(start)
	successes := 0
	for range cap(results) {
		err := <-results
		var p *contract.Problem
		if err == nil {
			successes++
		} else if !errors.As(err, &p) || p.Code != "WORKSPACE_LAYOUT_CONFLICT" {
			t.Fatal(err)
		}
	}
	if successes != 1 {
		t.Fatalf("%d simultaneous patches committed", successes)
	}
}

func TestWorkspaceLayoutStreamIsolation(t *testing.T) {
	_, owner := serveApp(t, appTestConfig(t, testkit.Postgres(t)))
	owner.signIn("bootstrap", "layout-owner@example.test", "")
	project := owner.account("/api/v1/projects", `{"name":"Shared"}`, 201)["id"].(string)
	invite := owner.account("/api/v1/projects/"+project+"/invitations", `{"role":"viewer","permanent":true}`, 201)
	other := &client{testing: t, url: owner.url}
	other.signIn("register", "layout-viewer@example.test", invite["inviteToken"].(string))
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	subscribe := func(c *client) *websocket.Conn {
		t.Helper()
		socket, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(c.url, "http")+"/api/v1/stream", &websocket.DialOptions{
			HTTPHeader: http.Header{"Origin": {c.url}, "Cookie": {c.cookie.String()}},
		})
		require(t, err)
		t.Cleanup(func() { socket.CloseNow() })
		require(t, wsjson.Write(ctx, socket, map[string]any{"type": "subscribe", "overview": true}))
		require(t, wsjson.Write(ctx, socket, map[string]any{"type": "ping"}))
		for {
			var f map[string]any
			require(t, wsjson.Read(ctx, socket, &f))
			if f["type"] == "pong" {
				return socket
			}
		}
	}
	reader, viewer := subscribe(owner), subscribe(other)
	check := func(c *client, socket *websocket.Conn) {
		t.Helper()
		res, blank := c.request("GET", layoutURL+"?sidebar=1", "", "", "", 200)
		if blank["layout"] != nil || blank["revision"] != 0.0 {
			t.Fatal("another user's layout was visible")
		}
		c.account(layoutURL, strings.TrimSuffix(firstLayout(), "}")+`,"sidebar":{"collapsed":true}}`, 200)
		_, snapshot := c.request("GET", layoutURL+"?sidebar=1", "", "", "", 200)
		if snapshot["layout"].(map[string]any)["sidebar"].(map[string]any)["collapsed"] != true {
			t.Fatal("initial layout lost sidebar", snapshot)
		}
		seq := 1.0
		for {
			var frame struct {
				Hints []map[string]any `json:"hints"`
			}
			require(t, wsjson.Read(ctx, socket, &frame))
			for _, hint := range frame.Hints {
				if hint["kind"] != "workspace_layout" {
					continue
				}
				if len(hint) != 3 || hint["seq"] != seq || hint["id"] != res.Header.Get("X-AIBuilder-Actor-Id") {
					t.Fatal("unexpected layout hint", hint)
				}
				if seq == 2 {
					return
				}
				seq++
				c.account(layoutURL, `{"revision":1,"sidebar":{"collapsed":false}}`, 200)
				break
			}
		}
	}
	check(owner, reader)
	check(other, viewer)
}

func TestWorkspaceLayoutLargeIncrementalSave(t *testing.T) {
	if testing.Short() {
		t.Skip("large workspace integration test")
	}
	a, c := serveApp(t, appTestConfig(t, testkit.Postgres(t)))
	c.signIn("bootstrap", "large-layout@example.test", "")
	res, _ := c.request("GET", layoutURL, "", "", "", 200)
	user := res.Header.Get("X-AIBuilder-Actor-Id")
	var order []string
	for batch := range 50 {
		var tabs []json.RawMessage
		for i := range 20 {
			n := (batch*20 + i) * 200
			order = append(order, fmt.Sprintf("%032x", n))
			var tab strings.Builder
			fmt.Fprintf(&tab, `{"id":"%032x","focusedPaneId":"%032x","root":`, n, n+1)
			for j := range 99 {
				fmt.Fprintf(&tab, `{"type":"split","id":"%032x","direction":"horizontal","ratio":0.5,"first":{"type":"pane","id":"%032x","resource":{"kind":"new"}},"second":`, n+101+j, n+1+j)
			}
			fmt.Fprintf(&tab, `{"type":"pane","id":"%032x","resource":{"kind":"new"}}`, n+100)
			tab.WriteString(strings.Repeat("}", 100))
			tabs = append(tabs, json.RawMessage(tab.String()))
		}
		body, err := json.Marshal(map[string]any{"revision": batch, "activeTabId": order[0], "order": order, "tabs": tabs})
		require(t, err)
		if len(body) > 1<<20 {
			t.Fatal("patch exceeds the HTTP body limit")
		}
		c.account(layoutURL, string(body), 200)
	}
	data, err := a.control.WorkspaceLayout(t.Context(), user, -1, false)
	require(t, err)
	if data["revision"] != int64(50) || len(data["layout"].(map[string]any)["tabs"].([]json.RawMessage)) != 1000 {
		t.Fatal("missing tabs in large layout")
	}
	c.account(layoutURL, fmt.Sprintf(`{"revision":50,"activeTabId":%q}`, order[999]), 200)
	_, delta := c.request("GET", layoutURL+"?since=50", "", "", "", 200)
	if delta["activeTabId"] != order[999] || len(delta["tabs"].([]any)) != 0 {
		t.Fatal("active tab changes should not transfer pane trees")
	}
}
