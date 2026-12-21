package app

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"mime"
	"net/http"
	"net/url"
	"reflect"
	"strings"
	"testing"

	"github.com/yttydcs/forkself/controller/internal/testkit"
)

const runtimeDelivery = "/api/v1/runtime/files/deliver"

func readDeliveredFile(t *testing.T, c *client, path, disposition, name string, content []byte) {
	t.Helper()
	req, err := http.NewRequestWithContext(t.Context(), "GET", c.url+path, nil)
	require(t, err)
	if c.cookie != nil {
		req.AddCookie(c.cookie)
	}
	res, err := http.DefaultClient.Do(req)
	require(t, err)
	defer res.Body.Close()
	if res.StatusCode != 200 {
		t.Fatalf("reading delivered file: HTTP %d", res.StatusCode)
	}
	kind, params, err := mime.ParseMediaType(res.Header.Get("Content-Disposition"))
	require(t, err)
	data, err := io.ReadAll(res.Body)
	require(t, err)
	if kind != disposition || params["filename"] != name || !bytes.Equal(data, content) {
		t.Fatalf("unexpected attachment %q %q (%d bytes)", kind, params["filename"], len(data))
	}
}

func TestRuntimeFileDeliveryPG(t *testing.T) {
	_, owner, node, base, token, project, open := setupWorkProject(t)
	session, secret := open("Analysis")
	other, _ := open("Unrelated")
	route := "/api/v1/sessions/" + session
	const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
	image, err := base64.StdEncoding.DecodeString(png)
	require(t, err)
	const key = "9c96653c-0d10-4db8-a4f8-f14c23ceca71"
	const body = `{"name":"耗时图.png","contentBase64":"` + png + `"}`
	_, created := node.request("POST", runtimeDelivery, body, secret, key, 201)
	_, replay := node.request("POST", runtimeDelivery, body, secret, key, 201)
	if !reflect.DeepEqual(created, replay) {
		t.Fatal("retry returned a different delivery")
	}
	const report = `{"name":"report.md","contentBase64":"IyBSZXBvcnQ="}`
	node.request("POST", runtimeDelivery, report, secret, key, 409)
	attachment := created["attachment"].(map[string]any)
	asset := attachment["assetId"].(string)
	if attachment["name"] != "耗时图.png" || attachment["mediaType"] != "image/png" || attachment["previewable"] != true || attachment["size"] != float64(len(image)) {
		t.Fatal("unexpected image metadata", attachment)
	}
	_, files := owner.request("GET", "/api/v1/assets?projectId="+project, "", "", "", 200)
	assets := files["assets"].([]any)
	if len(assets) != 1 || assets[0].(map[string]any)["id"] != asset || assets[0].(map[string]any)["sessionId"] != session {
		t.Fatal("expected one project asset from the source session", assets)
	}
	_, history := owner.request("GET", route+"/events", "", "", "", 200)
	var deliveries int
	for _, item := range history["events"].([]any) {
		event := item.(map[string]any)
		if event["type"] == "file_delivery" {
			deliveries++
			data := event["data"].(map[string]any)
			if !reflect.DeepEqual(data["attachments"], []any{attachment}) || data["contentBase64"] != nil {
				t.Fatal("delivery event should reference the uploaded attachment", data)
			}
		}
	}
	if deliveries != 1 {
		t.Fatalf("expected one delivery event, got %d", deliveries)
	}
	path := route + "/attachments/" + asset
	metadata := path + "?metadata=1"
	_, meta := owner.request("GET", metadata, "", "", "", 200)
	if !reflect.DeepEqual(meta, map[string]any{"attachment": attachment}) {
		t.Fatal("metadata must expose only the original attachment", meta)
	}
	readDeliveredFile(t, owner, path, "inline", "耗时图.png", image)
	readDeliveredFile(t, owner, path+"?download=1", "attachment", "耗时图.png", image)

	// A Node must not be able to grant access to an unrelated file by inventing metadata.
	for _, kind := range []string{"file_delivery", "file_delivery_link", "tool_result", "user_message"} {
		forged := fmt.Sprintf(`{"events":[{"eventId":"forged","type":%q,"data":{"attachments":[{"assetId":%q}]}}]}`, kind, asset)
		node.request("POST", base+"/sessions/"+other+"/events", forged, token, "", 400)
	}
	owner.request("GET", "/api/v1/sessions/"+other+"/attachments/"+asset, "", "", "", 404)
	owner.request("GET", "/api/v1/sessions/"+other+"/attachments/"+asset+"?metadata=1", "", "", "", 404)
	guest := &client{testing: t, url: owner.url}
	guest.request("GET", path, "", "", "", 401)
	guest.request("GET", metadata, "", "", "", 401)
	share := owner.account(route+"/shares", `{"scope":"public","contentMode":"snapshot","permission":"read"}`, 201)["share"].(map[string]any)
	_, later := node.request("POST", runtimeDelivery, report, secret, "9c96653c-0d10-4db8-a4f8-f14c23ceca72", 201)
	second := later["attachment"].(map[string]any)["assetId"].(string)
	readDeliveredFile(t, owner, route+"/attachments/"+second, "attachment", "report.md", []byte("# Report"))
	_, opened := guest.request("POST", "/api/v1/public-shares/open", fmt.Sprintf(`{"shareToken":%q,"visitorId":"reader"}`, share["shareToken"]), "", "", 200)
	if me, ok := opened["me"].(map[string]any); !ok || me["key"] != "public:reader" || me["isAnonymous"] != true || me["lastSeenAt"] == nil {
		t.Fatal("missing visitor identity when opening a shared conversation")
	}
	q := url.Values{"visitorId": {"reader"}, "shareToken": {share["shareToken"].(string)}, "viewToken": {opened["viewToken"].(string)}}.Encode()
	const shared = "/api/v1/public-shares/attachments/"
	readDeliveredFile(t, guest, shared+asset+"?"+q, "inline", "耗时图.png", image)
	guest.request("GET", shared+second+"?"+q, "", "", "", 404)
	owner.account(route+"/shares/"+share["id"].(string)+"/revoke", "{}", 200)
	guest.request("GET", shared+asset+"?"+q, "", "", "", 410)

	// Opening a single-use project share consumes its only view. The image URL
	// must still work for this signed-in reader until the owner revokes it.
	reader := &client{testing: t, url: owner.url}
	invite := owner.account("/api/v1/projects/"+project+"/invitations", `{"role":"viewer","permanent":true}`, 201)
	reader.signIn("register", "delivery.member@example.test", invite["inviteToken"].(string))
	projectShare := owner.account(route+"/shares", `{"scope":"project","audience":"all","contentMode":"live","permission":"read","maxViews":1}`, 201)["share"].(map[string]any)
	view := reader.account(route+"/open-share", "{}", 200)
	preview := path + "?preview=1&viewToken=" + url.QueryEscape(view["viewToken"].(string))
	reader.request("GET", path, "", "", "", 404)
	reader.request("GET", metadata, "", "", "", 404)
	reader.request("GET", metadata+"&viewToken="+url.QueryEscape(view["viewToken"].(string)), "", "", "", 400)
	checkSharedMetadata := func(expected int) {
		t.Helper()
		req, err := http.NewRequestWithContext(t.Context(), "GET", reader.url+metadata, nil)
		require(t, err)
		req.AddCookie(reader.cookie)
		req.Header.Set("X-Share-View-Token", view["viewToken"].(string))
		res, err := http.DefaultClient.Do(req)
		require(t, err)
		defer res.Body.Close()
		if res.StatusCode != expected {
			t.Fatalf("shared attachment metadata: HTTP %d, want %d", res.StatusCode, expected)
		}
		if expected == http.StatusOK {
			var sharedMeta map[string]any
			require(t, json.NewDecoder(res.Body).Decode(&sharedMeta))
			if !reflect.DeepEqual(sharedMeta, meta) {
				t.Fatal("share returned different attachment metadata", sharedMeta)
			}
		}
	}
	checkSharedMetadata(200)
	readDeliveredFile(t, reader, preview, "inline", "耗时图.png", image)
	owner.account(route+"/shares/"+projectShare["id"].(string)+"/revoke", "{}", 200)
	reader.request("GET", preview, "", "", "", 410)
	checkSharedMetadata(410)
}

func TestRuntimeFileDeliveryAutoPG(t *testing.T) {
	_, owner, node, base, token, _, open := setupWorkProject(t)
	sid, sessionToken := open("Report")
	other, _ := open("Separate")
	route := "/api/v1/sessions/" + sid
	owner.account(route+"/messages", `{"text":"Report"}`, 202)
	node.request("POST", base+"/sessions/"+other+"/events", `{"events":[{"eventId":"another","type":"assistant_message","text":"Different session"}]}`, token, "", 200)
	events := base + "/sessions/" + sid + "/events"
	node.request("POST", events, `{"events":[
  {"eventId":"running","type":"status","data":{"status":"running"}},
  {"eventId":"answer","type":"assistant_delta","text":"[Report](report.md)"}
 ]}`, token, "", 200)

	send := func(source, encoded string, key, status int) string {
		t.Helper()
		body := fmt.Sprintf(`{"name":"report.md","contentBase64":%q,"sourceEventId":%q}`, encoded, source)
		_, out := node.request("POST", runtimeDelivery, body, sessionToken, fmt.Sprintf("9320ea98-fc15-43ad-a42e-%012d", key), status)
		if status >= 400 {
			return ""
		}
		return out["attachment"].(map[string]any)["assetId"].(string)
	}
	const report = "IyBSZXBvcnQ="
	send("running", report, 1, 409)
	send("another", report, 2, 409)
	send("missing", report, 3, 409)
	send("../unsafe", report, 4, 400)
	manual := send("", report, 5, 201)
	if send("answer", report, 6, 200) != manual || send("answer", report, 12, 200) != manual {
		t.Fatal("automatically duplicated an explicitly delivered file")
	}
	const updated = "dGVzdA=="
	auto := send("answer", updated, 7, 201)
	if auto == manual || send("answer", updated, 7, 201) != auto || send("answer", updated, 8, 200) != auto {
		t.Fatal("failed to distinguish revisions from retries")
	}
	readDeliveredFile(t, owner, route+"/attachments/"+auto, "attachment", "report.md", []byte("test"))
	node.request("POST", events, `{"events":[{"eventId":"idle","type":"status","data":{"status":"idle"}}]}`, token, "", 200)
	send("answer", updated, 9, 409)
	node.request("POST", events, `{"events":[
  {"eventId":"running2","type":"status","data":{"status":"running"}},
  {"eventId":"answer2","type":"assistant_message","text":"[Report](report.md)"}
 ]}`, token, "", 200)
	send("answer", updated, 10, 409)
	next := send("answer2", updated, 11, 201)
	if next == auto {
		t.Fatal("matched an earlier turn")
	}
	_, history := owner.request("GET", route+"/events", "", "", "", 200)
	var sources []any
	var linked int
	for _, raw := range history["events"].([]any) {
		event := raw.(map[string]any)
		if event["type"] == "file_delivery_link" {
			data := event["data"].(map[string]any)
			if data["sourceEventId"] != "answer" || data["assetId"] != manual || data["attachments"] != nil {
				t.Fatal("unexpected CLI link", data)
			}
			linked++
		}
		if event["type"] == "file_delivery" {
			sources = append(sources, event["data"].(map[string]any)["sourceEventId"])
		}
	}
	if linked != 1 || !reflect.DeepEqual(sources, []any{nil, "answer", "answer2"}) {
		t.Fatal("unexpected delivered reply links", sources)
	}
}

func TestRuntimeFileDeliveryLimitsAndAccessPG(t *testing.T) {
	cfg := appTestConfig(t, testkit.Postgres(t))
	cfg.MaxAssetBytes = 4
	app, owner, node, _, _, project, open := setupWorkProjectWithConfig(t, cfg)
	_, secret := open("Report")
	const key = "9320ea98-fc15-43ad-a42e-59eb79460623"
	const body = `{"name":"notes.txt","contentBase64":"dGVzdA=="}`
	node.request("POST", runtimeDelivery, body, "asess_invalid", key, 401)
	node.request("POST", runtimeDelivery, body, secret, "", 400)
	for _, invalid := range []string{
		`{"name":"../notes.txt","contentBase64":"dGVzdA=="}`,
		`{"name":"report.md","contentBase64":"!"}`,
		`{"name":"report.md"}`,
		`{"name":"report.md","contentBase64":null}`,
		`{"name":"report.md","contentBase64":"","sessionId":"other"}`,
		`{"name":"report.md","contentBase64":"","projectId":"other"}`,
	} {
		node.request("POST", runtimeDelivery, invalid, secret, key, 400)
	}
	node.request("POST", runtimeDelivery, `{"name":"notes.txt","contentBase64":"bm90ZXM="}`, secret, key, 413)
	_, files := owner.request("GET", "/api/v1/assets?projectId="+project, "", "", "", 200)
	if len(files["assets"].([]any)) != 0 {
		t.Fatal("rejected delivery left an asset")
	}
	node.request("POST", runtimeDelivery, body, secret, key, 201)
	_, err := app.state.Exec(t.Context(), `UPDATE aib_cp_project_members SET role='viewer' WHERE project_id=$1`, project)
	require(t, err)
	// Writes and replays both require current project write access.
	node.request("POST", runtimeDelivery, body, secret, key, 403)
	node.request("POST", runtimeDelivery, body, secret, "9320ea98-fc15-43ad-a42e-59eb79460624", 403)
}

func TestRuntimePersonalFileDeliveryPG(t *testing.T) {
	_, owner, node, base, token, project, _ := setupWorkProject(t)
	machine := strings.TrimPrefix(base, "/api/v1/machines/")
	session := owner.account("/api/v1/sessions", fmt.Sprintf(`{"machineId":%q,"harnessId":"codex","cwd":"/workspace","title":"Personal"}`, machine), 201)["id"].(string)
	open := waitNodeCommand(t, node, base, token, "open")
	node.request("POST", base+"/commands/"+open["id"].(string)+"/result", `{"ok":true}`, token, "", 200)
	secret := open["payload"].(map[string]any)["sessionToken"].(string)
	_, created := node.request("POST", runtimeDelivery, `{"name":"empty.txt","contentBase64":""}`, secret, "91cea373-3345-46a7-943c-79a578f08677", 201)
	asset := created["attachment"].(map[string]any)["assetId"].(string)
	_, result := owner.request("GET", "/api/v1/assets/"+asset, "", "", "", 200)
	meta := result["asset"].(map[string]any)
	if meta["sessionId"] != session || meta["projectId"] != nil || meta["size"] != 0.0 {
		t.Fatal("personal delivery not scoped to its session", meta)
	}
	path := "/api/v1/sessions/" + session + "/attachments/" + asset
	readDeliveredFile(t, owner, path, "attachment", "empty.txt", nil)
	other := &client{testing: t, url: owner.url}
	invitation := owner.account("/api/v1/projects/"+project+"/invitations", `{"role":"viewer","permanent":true}`, 201)
	other.signIn("register", "delivery.viewer@example.test", invitation["inviteToken"].(string))
	other.request("GET", path, "", "", "", 404)
	other.request("GET", path+"?metadata=1", "", "", "", 404)
}

func TestRuntimeFileDeliveryRollbackPG(t *testing.T) {
	app, owner, node, base, token, project, open := setupWorkProject(t)
	session, secret := open("Fault injection")
	ctx := t.Context()
	// Fail after blob insertion, before the event can be committed.
	_, err := app.state.Exec(ctx, `ALTER TABLE aib_cp_session_events ADD CONSTRAINT fault_delivery CHECK (event_json->>'type'<>'file_delivery')`)
	require(t, err)
	const key = "9320ea98-fc15-43ad-a42e-59eb79460625"
	const body = `{"name":"report.txt","contentBase64":"aGVsbG8="}`
	var before, after int
	require(t, app.state.QueryRow(ctx, "SELECT count(*) FROM aib_res_blobs").Scan(&before))
	node.request("POST", runtimeDelivery, body, secret, key, 500)
	require(t, app.state.QueryRow(ctx, "SELECT count(*) FROM aib_res_blobs").Scan(&after))
	_, files := owner.request("GET", "/api/v1/assets?projectId="+project, "", "", "", 200)
	if before != after || len(files["assets"].([]any)) != 0 {
		t.Fatal("failed event left a blob or asset behind")
	}
	_, err = app.state.Exec(ctx, `ALTER TABLE aib_cp_session_events DROP CONSTRAINT fault_delivery`)
	require(t, err)
	_, result := node.request("POST", runtimeDelivery, body, secret, key, 201)
	id := result["attachment"].(map[string]any)["assetId"].(string)

	// A user may attach this file again. Preserve older Nodes' authorized echoes.
	attachments := fmt.Sprintf(`[{"assetId":%q}]`, id)
	owner.account("/api/v1/sessions/"+session+"/messages", `{"text":"Check the report","attachments":`+attachments+`}`, 202)
	events := base + "/sessions/" + session + "/events"
	node.request("POST", events, `{"events":[{"eventId":"echo","type":"user_message","data":{"attachments":`+attachments+`}}]}`, token, "", 200)
	node.request("POST", events, `{"events":[{"eventId":"altered","type":"user_message","data":{"attachments":[{"assetId":"asset_forged","AssetId":"`+id+`"}]}}]}`, token, "", 400)
}
