package app

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"mime/multipart"
	"net/http"
	"reflect"
	"strings"
	"testing"

	"github.com/yttydcs/forkself/controller/internal/contract"
	"github.com/yttydcs/forkself/controller/internal/control"
	"github.com/yttydcs/forkself/controller/internal/testkit"
)

const previewPluginsURL = "/api/v1/preview-plugins"

func previewPluginZIP(t *testing.T, id, html string) []byte {
	t.Helper()
	var b bytes.Buffer
	w := zip.NewWriter(&b)
	f, err := w.Create("manifest.json")
	require(t, err)
	_, err = fmt.Fprintf(f, `{"type":"preview","id":%q,"name":"Demo","version":"1.0.0","extensions":["xyz"],"entry":"index.html"}`, id)
	require(t, err)
	f, err = w.Create("index.html")
	require(t, err)
	_, err = f.Write([]byte(html))
	require(t, err)
	require(t, w.Close())
	return b.Bytes()
}

func TestPersonalPreviewPluginHTTP(t *testing.T) {
	_, owner := serveApp(t, appTestConfig(t, testkit.Postgres(t)))
	const path = previewPluginsURL + "/demo"
	const inspect = previewPluginsURL + "/inspect"
	const installKey = "0ddd4345-f26a-40c1-a698-9624b34fee46"
	const html = "<script>/* preview 1 */</script>"
	data := previewPluginZIP(t, "demo", html)
	digest := fmt.Sprintf("%x", sha256.Sum256(data))
	upload := func(url string, zip []byte, fields map[string]string, key, token string, want int) map[string]any {
		t.Helper()
		var body bytes.Buffer
		form := multipart.NewWriter(&body)
		f, err := form.CreateFormFile("file", "demo.zip")
		require(t, err)
		_, err = f.Write(zip)
		require(t, err)
		for k, v := range fields {
			require(t, form.WriteField(k, v))
		}
		require(t, form.Close())
		req, err := http.NewRequestWithContext(t.Context(), "POST", owner.url+url, &body)
		require(t, err)
		req.Header.Set("Content-Type", form.FormDataContentType())
		req.Header.Set("Origin", owner.url)
		req.Header.Set("X-AIBuilder-Request", "1")
		if owner.cookie != nil {
			req.AddCookie(owner.cookie)
			req.Header.Set("X-CSRF-Token", owner.csrf)
		}
		if token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		if key != "" {
			req.Header.Set("Idempotency-Key", key)
		}
		res, err := http.DefaultClient.Do(req)
		require(t, err)
		defer res.Body.Close()
		var out map[string]any
		require(t, json.NewDecoder(res.Body).Decode(&out))
		if res.StatusCode != want {
			t.Fatalf("upload to %s got %d, want %d: %v", url, res.StatusCode, want, out)
		}
		return out
	}
	list := func(c *client) []any {
		t.Helper()
		_, value := c.request("GET", previewPluginsURL, "", "", "", 200)
		return value["plugins"].([]any)
	}
	change := func(c *client, method, url, body string, want int) map[string]any {
		t.Helper()
		c.key++
		_, value := c.request(method, url, body, "", fmt.Sprintf("3d47d378-0922-4ad8-a3ea-%012d", c.key), want)
		return value
	}
	confirmed := map[string]string{"sha256": digest}
	upload(inspect, data, nil, "", "", 401)
	upload(previewPluginsURL, data, confirmed, installKey, "", 401)
	owner.signIn("bootstrap", "plugin-owner@example.test", "")
	owner.request("GET", previewPluginsURL, "", "asess_invalid", "", 401)
	for _, token := range []string{appAdmin, "asess_invalid", "amem_invalid"} {
		upload(previewPluginsURL, data, confirmed, installKey, token, 401)
	}
	csrf := owner.csrf
	owner.csrf = ""
	upload(previewPluginsURL, data, confirmed, installKey, "", 403)
	owner.csrf = csrf
	owner.request("GET", previewPluginsURL+"?userId=other", "", "", "", 400)
	upload(inspect, data, map[string]string{"scope": "system"}, "", "", 400)
	upload(inspect, data, nil, "", "", 200)
	p := upload(inspect, data, nil, "", "", 200)["plugin"].(map[string]any)
	if p["html"] != html || p["sha256"] != digest || p["enabled"] != true || len(list(owner)) != 0 {
		t.Fatal("inspection must return the code and digest without installing")
	}
	upload(previewPluginsURL, data, nil, installKey, "", 400)
	upload(previewPluginsURL, data, map[string]string{"sha256": strings.Repeat("0", 64)}, installKey, "", 400)
	upload(previewPluginsURL, data, confirmed, "", "", 400)
	upload(previewPluginsURL, data, map[string]string{"sha256": digest, "expectedSha256": digest}, installKey, "", 409)
	if len(list(owner)) != 0 {
		t.Fatal("unconfirmed package persisted")
	}
	delete(p, "html")
	for range 2 {
		out := upload(previewPluginsURL, data, confirmed, installKey, "", 200)
		if !reflect.DeepEqual(out["plugin"], p) || !reflect.DeepEqual(list(owner), []any{p}) {
			t.Fatal("install or replay returned an unexpected summary", out)
		}
	}
	upload(previewPluginsURL, data, confirmed, "0ddd4345-f26a-40c1-a698-9624b34fee47", "", 409)
	_, detail := owner.request("GET", path, "", "", "", 200)
	if detail["plugin"].(map[string]any)["html"] != html {
		t.Fatal(detail)
	}
	project := owner.account("/api/v1/projects", `{"name":"Shared"}`, 201)["id"].(string)
	invite := owner.account("/api/v1/projects/"+project+"/invitations", `{"role":"viewer","permanent":true}`, 201)
	member := &client{testing: t, url: owner.url}
	member.signIn("register", "plugin-member@example.test", invite["inviteToken"].(string))
	if len(list(member)) != 0 {
		t.Fatal("plugin was shared with another project member")
	}
	disable := fmt.Sprintf(`{"enabled":false,"sha256":%q}`, digest)
	member.request("GET", path, "", "", "", 404)
	change(member, "PATCH", path, disable, 404)
	change(member, "DELETE", path+"?sha256="+digest, "", 404)
	change(owner, "PATCH", path, `{"enabled":false}`, 400)
	change(owner, "PATCH", path, fmt.Sprintf(`{"sha256":%q}`, digest), 400)
	change(owner, "DELETE", path+"?sha256="+digest+"&userId=other", "", 400)
	if change(owner, "PATCH", path, disable, 200)["plugin"].(map[string]any)["enabled"] != false {
		t.Fatal("plugin was not disabled")
	}
	next := previewPluginZIP(t, "demo", "<p>updated</p>")
	nextDigest := fmt.Sprintf("%x", sha256.Sum256(next))
	replacement := map[string]string{"sha256": nextDigest, "expectedSha256": digest}
	upload(previewPluginsURL, next, confirmed, installKey, "", 400)
	upload(previewPluginsURL, next, replacement, installKey, "", 409)
	upload(previewPluginsURL, next, replacement, "0ddd4345-f26a-40c1-a698-9624b34fee48", "", 200)
	_, detail = owner.request("GET", path, "", "", "", 200)
	updated := detail["plugin"].(map[string]any)
	if updated["enabled"] != false || updated["sha256"] != nextDigest || updated["html"] != "<p>updated</p>" {
		t.Fatal("replacement must preserve disabled state", updated)
	}
	upload(previewPluginsURL, next, replacement, "0ddd4345-f26a-40c1-a698-9624b34fee49", "", 409)
	change(owner, "PATCH", path, disable, 409)
	change(owner, "DELETE", path+"?sha256="+digest, "", 409)
	change(owner, "PATCH", path, fmt.Sprintf(`{"enabled":true,"sha256":%q}`, nextDigest), 200)
	if change(owner, "DELETE", path+"?sha256="+nextDigest, "", 200)["ok"] != true || len(list(owner)) != 0 {
		t.Fatal("plugin was not removed")
	}
}

func TestPersonalPreviewPluginQuotaConcurrent(t *testing.T) {
	a, c := serveApp(t, appTestConfig(t, testkit.Postgres(t)))
	c.signIn("bootstrap", "plugin-quota@example.test", "")
	res, _ := c.request("GET", previewPluginsURL, "", "", "", 200)
	user := res.Header.Get("X-AIBuilder-Actor-Id")
	plugin := func(i int) control.PreviewPluginDetail {
		p, err := control.InspectPreviewPlugin(previewPluginZIP(t, fmt.Sprintf("plugin-%d", i), "<p>demo</p>"))
		require(t, err)
		return p
	}
	for i := range 31 {
		_, err := a.control.InstallPreviewPlugin(t.Context(), user, plugin(i), "")
		require(t, err)
	}
	results := make(chan error, 4)
	start := make(chan struct{})
	for i := range cap(results) {
		p := plugin(i + 31)
		go func() {
			<-start
			_, err := a.control.InstallPreviewPlugin(t.Context(), user, p, "")
			results <- err
		}()
	}
	close(start)
	successes := 0
	for range cap(results) {
		err := <-results
		var problem *contract.Problem
		if err == nil {
			successes++
		} else if !errors.As(err, &problem) || problem.Code != "PREVIEW_PLUGIN_LIMIT" {
			t.Fatal(err)
		}
	}
	if successes != 1 {
		t.Fatalf("%d packages won the final slot", successes)
	}
	original := plugin(0)
	_, err := a.control.InstallPreviewPlugin(t.Context(), user, original, original.SHA256)
	require(t, err)
}
