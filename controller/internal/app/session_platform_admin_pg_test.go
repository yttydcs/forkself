package app

import (
	"bytes"
	"crypto/sha256"
	"fmt"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"path"
	"strings"
	"testing"
)

func TestSessionPlatformAdminPG(t *testing.T) {
	ctx := t.Context()
	a, owner, node, base, _, _, open := setupWorkProject(t)
	id, token := open("Release manager")
	_, other := open("Unrelated")
	a.cancel()
	a.workers.Wait()

	grant := func(name, mode string) {
		t.Helper()
		body := fmt.Sprintf(`{"kind":"session","id":%q,"capability":%q,"mode":%q}`, id, name, mode)
		owner.request("PUT", "/api/v1/session-grants", body, "", "", 200)
	}
	const settings = "/api/v1/system-settings"
	const releases = "/api/v1/node-releases"
	const update = `{"expectedVersion":1,"nodeUpdate":{"requireIdle":true}}`
	const key = "95efcd73-7926-4b77-aca7-09b68b1b6476"
	node.request("GET", settings, "", token, "", 403)
	node.request("PUT", settings, update, token, key, 403)
	node.request("POST", releases+"/sync", "{}", token, "", 403)
	node.request("POST", releases+"/upload", "", token, "", 403)
	grant("platform.settings", "hour")
	node.request("GET", settings, "", token, "", 200)
	node.request("GET", settings, "", other, "", 403)
	node.request("GET", releases, "", token, "", 403)
	node.request("PUT", settings, update, token, "", 400)
	for range 2 {
		_, result := node.request("PUT", settings, update, token, key, 200)
		if result["settings"].(map[string]any)["version"] != 2.0 {
			t.Fatal(result)
		}
	}
	// Browser and runtime receipts must remain independent even for this owner.
	owner.request("PUT", settings, update, "", key, 409)
	grant("platform.settings", "revoke")
	node.request("PUT", settings, update, token, key, 403)
	grant("platform.devices", "always")
	node.request("GET", settings, "", token, "", 403)
	node.request("GET", releases, "", token, "", 200)
	node.request("GET", releases, "", other, "", 403)
	node.request("GET", "/api/v1/auth/me", "", token, "", 401)
	node.request("GET", "/api/v1/machines", "", token, "", 401)
	node.request("POST", base+"/update", "{}", token, key, 401)

	var version int64
	require(t, a.state.QueryRow(ctx, "SELECT version FROM aib_cp_machines WHERE id=$1", strings.TrimPrefix(base, "/api/v1/machines/")).Scan(&version))
	payload := fmt.Sprintf(`{"caseLabels":["builder"],"expectedVersion":%d}`, version)
	for range 2 {
		_, result := node.request("PATCH", base+"/case-labels", payload, token, "efe6367f-617d-4506-a52c-17a29b298925", 200)
		if m := result["machine"].(map[string]any); len(m) != 3 || m["metadataVersion"] != float64(version+1) {
			t.Fatal("expected only updated label metadata")
		}
	}
	var data bytes.Buffer
	form := multipart.NewWriter(&data)
	for k, v := range map[string]string{"version": "dev-session", "os": "linux", "arch": "amd64"} {
		require(t, form.WriteField(k, v))
	}
	file, err := form.CreateFormFile("file", "linux-amd64")
	require(t, err)
	_, err = file.Write([]byte("test artifact"))
	require(t, err)
	require(t, form.Close())
	req, err := http.NewRequestWithContext(ctx, "POST", node.url+releases+"/upload", &data)
	require(t, err)
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Content-Type", form.FormDataContentType())
	res, err := http.DefaultClient.Do(req)
	require(t, err)
	res.Body.Close()
	if res.StatusCode != 200 {
		t.Fatalf("upload status %d", res.StatusCode)
	}
	node.request("POST", "/api/v1/machines/update-batch", `{"version":"dev-session","machineIds":["missing"]}`, token, "dbc23314-d859-4b0f-b525-68191f06177d", 202)
	node.request("DELETE", releases+"/dev-session", "", token, "830f58b7-7ffa-46ed-ab0c-6049a203c85c", 200)

	// Revoke while staged files are being fetched. Publication must fail.
	mirror := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch path.Base(r.URL.Path) {
		case "manifest.json":
			if _, err := a.state.Exec(ctx, "DELETE FROM aib_cp_session_capabilities WHERE subject_id=$1", id); err != nil {
				t.Error(err)
			}
			fmt.Fprint(w, `{"version":"v1.0.1","channel":"stable","baseUrl":"/files/"}`)
		case "SHA256SUMS":
			for _, name := range []string{"linux-amd64", "forkself-node-linux-arm64", "ai-builder-node-windows-amd64.exe"} {
				fmt.Fprintf(w, "%x  %s\n", sha256.Sum256([]byte("fixture")), name)
			}
		default:
			fmt.Fprint(w, "fixture")
		}
	}))
	defer mirror.Close()
	node.request("POST", releases+"/sync", fmt.Sprintf(`{"channel":"stable","sourceUrl":%q}`, mirror.URL+"/manifest.json"), token, "", 403)
	_, result := owner.request("GET", releases, "", "", "", 200)
	if strings.Contains(fmt.Sprint(result), "v1.0.1") {
		t.Fatal("published after authority was revoked")
	}
	grant("platform.admin", "always")
	node.request("GET", releases, "", token, "", 200)
	node.request("GET", settings, "", token, "", 200)
	_, err = a.state.Exec(ctx, `UPDATE aib_cp_users SET is_site_admin=false WHERE id=(SELECT owner_id FROM aib_cp_sessions WHERE id=$1)`, id)
	require(t, err)
	node.request("GET", releases, "", token, "", 403)
	node.request("GET", settings, "", token, "", 403)
	owner.request("GET", settings, "", "", "", 200)
}
