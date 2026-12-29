package app

import (
	"archive/zip"
	"bytes"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"maps"
	"net/http"
	"reflect"
	"strings"
	"testing"
)

const reviewAPI = "/api/v1/attachment-reviews/"

const modelNote = `{"text":"Smooth this edge","region":{"x":0.5,"y":0.1,"width":0,"height":0,"model":{"point":[0.4,0,0.5],"yaw":0,"pitch":-0.2,"zoom":1.25}}}`

func sharedOwnerNote(t *testing.T, raw any) map[string]any {
	t.Helper()
	note := maps.Clone(raw.(map[string]any))
	if note["canEdit"] != true {
		t.Fatal("expected an editable owner note", note)
	}
	delete(note, "canEdit")
	return note
}

type reviewPage struct {
	client        *client
	id            string
	content       []byte
	expectedActor string
}

func (v *reviewPage) call(action, link, body, key string, want int) map[string]any {
	t := v.client.testing
	t.Helper()
	method := "GET"
	if body != "" {
		method = "POST"
	}
	req, err := http.NewRequestWithContext(t.Context(), method, v.client.url+reviewAPI+action, strings.NewReader(body))
	require(t, err)
	req.Header.Set("Origin", v.client.url)
	req.Header.Set("X-ForkSelf-Request", "1")
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Share-View-Token", link)
	req.Header.Set("X-ForkSelf-Client", v.id)
	if v.expectedActor != "" {
		req.Header.Set("X-ForkSelf-Expected-Actor", v.expectedActor)
	}
	if v.client.cookie != nil {
		req.AddCookie(v.client.cookie)
		req.Header.Set("X-CSRF-Token", v.client.csrf)
	}
	if key != "" {
		req.Header.Set("Idempotency-Key", key)
	}
	res, err := http.DefaultClient.Do(req)
	require(t, err)
	defer res.Body.Close()
	raw, err := io.ReadAll(res.Body)
	require(t, err)
	if res.StatusCode != want {
		t.Fatalf("%s: status %d expected %d, %s", action, res.StatusCode, want, raw)
	}
	if want < 300 && res.Header.Get("X-ForkSelf-Actor-Id") != v.expectedActor {
		t.Fatalf("unexpected review response identity: %q", res.Header.Get("X-ForkSelf-Actor-Id"))
	}
	if want == 200 && strings.HasPrefix(action, "content") {
		if !bytes.Equal(raw, v.content) || !strings.Contains(res.Header.Get("Content-Security-Policy"), "sandbox") {
			t.Fatal("unexpected guest content or missing sandbox")
		}
		return nil
	}
	var data map[string]any
	require(t, json.Unmarshal(raw, &data))
	return data
}

func TestAttachmentReviewPG(t *testing.T) {
	app, owner, node, _, _, project, open := setupWorkProject(t)
	session, secret := open("Feedback")
	other, _ := open("Unrelated")
	route := "/api/v1/sessions/" + session
	const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
	image, err := base64.StdEncoding.DecodeString(png)
	require(t, err)
	const key = "9c96653c-0d10-4db8-a4f8-f14c23ceca71"
	_, delivered := node.request("POST", runtimeDelivery, `{"name":"report.md","contentBase64":"IyBSZXBvcnQ="}`, secret, key, 201)
	report := route + "/attachments/" + delivered["attachment"].(map[string]any)["assetId"].(string) + "/review"
	_, before := owner.request("GET", route+"/events", "", "", "", 200)
	upload := func(data string) string {
		t.Helper()
		body := fmt.Sprintf(`{"name":"prototype.png","sessionId":%q,"projectId":%q,"contentBase64":%q}`, session, project, data)
		return owner.account("/api/v1/assets", body, 201)["asset"].(map[string]any)["id"].(string)
	}
	id := upload(png)
	path := route + "/attachments/" + id + "/review"
	_, empty := owner.request("GET", path, "", "", "", 200)
	if !reflect.DeepEqual(empty["notes"], []any{}) || !reflect.DeepEqual(empty["invites"], []any{}) || empty["file"].(map[string]any)["assetId"] != id {
		t.Fatal("expected private review of uploaded image", empty)
	}
	readDeliveredFile(t, owner, path+"/content?preview=1", "inline", "prototype.png", image)
	readDeliveredFile(t, owner, report+"/content?preview=1", "attachment", "report.md", []byte("# Report"))
	owner.request("GET", route+"/attachments/"+id, "", "", "", 404)
	owner.request("GET", "/api/v1/sessions/"+other+"/attachments/"+id+"/review", "", "", "", 404)
	owner.request("GET", route+"/attachments/"+upload("SGVsbG8=")+"/review", "", "", "", 404)
	guest := &client{testing: t, url: owner.url}
	guest.request("GET", path, "", "", "", 401)
	for _, bad := range []string{
		`{"text":" "}`, `{"text":"ok","author":"someone else"}`,
		`{"text":"ok","region":{"x":0,"y":0,"width":0}}`,
		`{"text":"ok","region":{"x":0,"y":0,"width":0.1,"height":0}}`,
		`{"text":"ok","region":{"x":0.9,"y":0.1,"width":0.2,"height":0.1}}`,
		`{"text":"ok","region":{"x":0,"y":-1,"width":0,"height":0}}`,
		`{"text":"` + strings.Repeat("字", 2001) + `"}`,
		`{"text":"ok","quote":"` + strings.Repeat("字", 501) + `"}`,
	} {
		owner.account(path+"/notes", bad, 400)
	}
	pin := owner.account(path+"/notes", `{"text":"Move the button","region":{"x":0,"y":1,"width":0,"height":0}}`, 201)["note"].(map[string]any)
	if pin["author"] != "App Tester" || pin["resolved"] != false || pin["region"].(map[string]any)["y"] != float64(1) {
		t.Fatal(pin)
	}
	resolve := "/notes/" + pin["id"].(string) + "/resolve"
	owner.account(report+resolve, `{"resolved":true}`, 404)
	owner.account(path+resolve, `{}`, 400)
	for _, status := range []bool{true, false} {
		out := owner.account(path+resolve, fmt.Sprintf(`{"resolved":%t}`, status), 200)
		if out["note"].(map[string]any)["resolved"] != status {
			t.Fatal(out)
		}
	}
	owner.account(report+"/notes", `{"text":"Consider a new heading","quote":"# Report"}`, 201)
	owner.account(report+"/notes", `{"text":"wrong target","region":{"x":0,"y":0,"width":0,"height":0}}`, 400)
	owner.account(path+"/notes", `{"text":"wrong target","quote":"text"}`, 400)
	owner.account(path+"/notes", modelNote, 400)
	owner.account(report+"/notes", modelNote, 400)
	_, quoted := owner.request("GET", report, "", "", "", 200)
	if quoted["notes"].([]any)[0].(map[string]any)["quote"] != "# Report" {
		t.Fatal(quoted)
	}

	const publicLive = `{"scope":"public","audience":"all","contentMode":"live",`
	const snapshot = `{"scope":"public","audience":"all","contentMode":"snapshot",`
	const projectMembers = `{"scope":"project","audience":"members","permission":"comment","expiresInHours":0,"contentMode":"live",`
	for _, bad := range []string{
		publicLive + `"permission":"write","expiresInHours":24}`,
		publicLive + `"permission":"view","expiresInHours":2}`,
		publicLive + `"permission":"view","expiresInHours":0,"maxViews":0}`,
		publicLive + `"permission":"view","expiresInHours":0,"maxViews":1000001}`,
		publicLive + `"permission":"view","expiresInHours":1,"memberIds":["u"]}`,
		snapshot + `"permission":"comment","expiresInHours":1}`,
		projectMembers + `"memberIds":[]}`,
		projectMembers + `"memberIds":["missing"]}`,
	} {
		owner.account(path+"/invites", bad, 400)
	}
	view := owner.account(path+"/invites", snapshot+`"permission":"view","expiresInHours":168,"maxViews":1}`, 201)
	comment := owner.account(path+"/invites", publicLive+`"permission":"comment","expiresInHours":24}`, 201)
	token := comment["token"].(string)
	viewToken := view["token"].(string)
	inviteID := comment["invite"].(map[string]any)["id"].(string)
	_, private := owner.request("GET", path, "", "", "", 200)
	if !reflect.DeepEqual(private["invites"], []any{comment["invite"], view["invite"]}) {
		t.Fatal(private["invites"])
	}
	guest.request("GET", reviewAPI+"view?viewToken="+token, "", "", "", 400)
	guest.request("GET", reviewAPI+"view", "", "", "", 401)
	const page = "79e96653c0d104db8a4f8f14c23ceca7"
	const nextPage = "73e96653c0d104db8a4f8f14c23ceca7"
	visitor := &reviewPage{client: guest, id: page, content: image}
	call := visitor.call
	visitor.id = "bad"
	call("view", viewToken, "", "", 400)
	visitor.id = page
	call("content?preview=1", viewToken, "", "", 403)
	shared := call("view", viewToken, "", "", 200)
	if !reflect.DeepEqual(shared, map[string]any{"file": empty["file"], "permission": "view", "notes": []any{sharedOwnerNote(t, pin)}}) {
		t.Fatal(shared)
	}
	call("content?preview=1", viewToken, "", "", 200)
	call("view", viewToken, "", "", 200)
	visitor.id = nextPage
	call("view", viewToken, "", "", 410)
	call("content?preview=1", viewToken, "", "", 403)
	visitor.id = page
	const body = `{"text":"Right here","region":{"x":0.1,"y":0.2,"width":0.2,"height":0.1},"author":"  Alice " }`
	call("notes", viewToken, body, key, 403)
	call("notes", token, body, "", 400)
	call("notes", token, `{"author":"A\nB","text":"test"}`, key, 400)
	call("notes", token, `{"author":"A","text":"`+strings.Repeat("a", 17000)+`"}`, key, 413)
	call("notes", token, body, key, 403)
	call("view", token, "", "", 200)
	first := call("notes", token, body, key, 201)
	replay := call("notes", token, body, key, 201)
	if !reflect.DeepEqual(first, replay) || first["note"].(map[string]any)["author"] != "访客 · Alice" {
		t.Fatal(first, replay)
	}
	call("notes", token, strings.Replace(body, "Alice", "Bob", 1), key, 409)
	_, private = owner.request("GET", path, "", "", "", 200)
	if len(private["notes"].([]any)) != 2 {
		t.Fatal("expected exactly two notes", private)
	}
	for _, item := range private["invites"].([]any) {
		if item.(map[string]any)["viewCount"] != float64(1) {
			t.Fatal("polling or reading content consumed additional views", item)
		}
	}
	owner.account(path+resolve, `{"resolved":true}`, 200)
	if !reflect.DeepEqual(shared, call("view", viewToken, "", "", 200)) {
		t.Fatal("snapshot changed after a new note and resolve")
	}
	live := call("view", token, "", "", 200)["notes"].([]any)
	if len(live) != 2 || live[0].(map[string]any)["resolved"] != true {
		t.Fatal("live view did not update", live)
	}
	notePath := "/notes/" + pin["id"].(string)
	const edit = `{"expectedText":"Move the button","text":"  Move it left  "}`
	const remove = `{"expectedText":"Move it left"}`
	owner.account(report+notePath+"/edit", edit, 404)
	owner.account(report+notePath+"/delete", remove, 404)
	for _, bad := range []string{
		`{"text":"no original"}`, `{"expectedText":"original"}`, `{"expectedText":"original","text":" "}`,
		`{"expectedText":"original","text":"x\u0000y"}`, `{"expectedText":"original","text":"` + strings.Repeat("字", 2001) + `"}`,
		`{"expectedText":"original","text":"new","region":null}`, `{"expectedText":"original","text":"new","author":"App Tester"}`,
	} {
		owner.account(path+notePath+"/edit", bad, 400)
	}
	owner.account(path+notePath+"/delete", `{}`, 400)
	owner.account(path+notePath+"/delete", edit, 400)
	owner.request("POST", path+notePath+"/edit", edit, "", "", 400)
	const editKey = "b21dca9d-4131-45b8-9041-f73918dc1aa8"
	_, edited := owner.request("POST", path+notePath+"/edit", edit, "", editKey, 200)
	_, retried := owner.request("POST", path+notePath+"/edit", edit, "", editKey, 200)
	want := maps.Clone(pin)
	want["resolved"], want["text"] = true, "Move it left"
	if !reflect.DeepEqual(edited["note"], want) || !reflect.DeepEqual(edited, retried) {
		t.Fatal("editing changed other fields or failed to replay", edited, retried)
	}
	owner.account(path+notePath+"/edit", edit, 409)
	owner.account(path+notePath+"/delete", `{"expectedText":"Move the button"}`, 409)
	if got := call("view", token, "", "", 200)["notes"].([]any); !reflect.DeepEqual(got[0], sharedOwnerNote(t, want)) {
		t.Fatal("live guest did not see updated note", got)
	}
	const deleteKey = "a56d1450-fa4f-40a6-9874-b0c653b5bc11"
	_, deleted := owner.request("POST", path+notePath+"/delete", remove, "", deleteKey, 200)
	_, retried = owner.request("POST", path+notePath+"/delete", remove, "", deleteKey, 200)
	if deleted["ok"] != true || !reflect.DeepEqual(deleted, retried) {
		t.Fatal("delete failed to replay", deleted, retried)
	}
	owner.account(path+notePath+"/delete", remove, 404)
	if !reflect.DeepEqual(shared, call("view", viewToken, "", "", 200)) ||
		!reflect.DeepEqual(call("view", token, "", "", 200)["notes"], []any{first["note"]}) {
		t.Fatal("editing or deleting changed the snapshot or left a stale live note")
	}
	for i := 1; i <= 20; i++ {
		status := 201
		if i == 20 {
			status = 429
		}
		call("notes", token, body, fmt.Sprintf("12bba8d2-97ab-4bc7-8c00-%012d", i), status)
	}
	revoke := "/invites/" + inviteID + "/revoke"
	owner.account(report+revoke, `{}`, 404)
	owner.account(path+revoke, `{}`, 200)
	call("view", token, "", "", 410)
	call("content?preview=1", token, "", "", 410)
	call("notes", token, body, key, 410)
	call("view", viewToken, "", "", 200)
	_, err = app.state.Exec(t.Context(), `UPDATE aib_cp_attachment_invites SET expires_at='2001-01-01' WHERE session_id=$1`, session)
	require(t, err)
	call("view", viewToken, "", "", 410)
	_, private = owner.request("GET", path, "", "", "", 200)
	if len(private["invites"].([]any)) != 0 {
		t.Fatal("expired or revoked link listed")
	}
	_, after := owner.request("GET", route+"/events", "", "", "", 200)
	if !reflect.DeepEqual(before["events"], after["events"]) {
		t.Fatal("review activity must not change conversation history")
	}

	// A link must lose access when its issuer can no longer share project data.
	link := owner.account(report+"/invites", publicLive+`"permission":"comment","expiresInHours":720}`, 201)["token"].(string)
	reportView := call("view", link, "", "", 200)
	if !reflect.DeepEqual(reportView["notes"], []any{sharedOwnerNote(t, quoted["notes"].([]any)[0])}) {
		t.Fatal("unexpected notes for shared report", reportView)
	}
	_, err = app.state.Exec(t.Context(), `UPDATE aib_cp_project_members SET role='viewer' WHERE project_id=$1`, project)
	require(t, err)
	call("view", link, "", "", 410)
	call("content?preview=1", link, "", "", 410)
	call("notes", link, body, key, 410)
	owner.account(report+"/invites", publicLive+`"permission":"comment","expiresInHours":24}`, 403)
	owner.request("POST", path+notePath+"/edit", edit, "", editKey, 403)
	owner.request("POST", path+notePath+"/delete", remove, "", deleteKey, 403)
	_, readonly := owner.request("GET", report, "", "", "", 200)
	if readonly["notes"].([]any)[0].(map[string]any)["canEdit"] != false {
		t.Fatal("read-only project role still has an edit action", readonly)
	}
}

func TestAttachmentReviewElementPG(t *testing.T) {
	_, owner, _, _, _, project, open := setupWorkProject(t)
	session, _ := open("Prototype screenshot")
	const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
	body := fmt.Sprintf(`{"name":"snapshot.png","sessionId":%q,"projectId":%q,"contentBase64":%q}`, session, project, png)
	id := owner.account("/api/v1/assets", body, 201)["asset"].(map[string]any)["id"].(string)
	path := "/api/v1/sessions/" + session + "/attachments/" + id + "/review"
	const raw = `{"text":"Adjust","region":{"x":0.1,"y":0.2,"width":0.25,"height":0.5,"element":{"tag":"button","id":"confirm","className":"btn primary","label":"确认","color":"#123456","fontSize":"14px"}}}`
	owner.account(path+"/notes", strings.Replace(raw, "14px", "14rem", 1), 400)
	owner.account(path+"/notes", strings.Replace(raw, `"text"`, `"quote":"other","text"`, 1), 400)
	added := owner.account(path+"/notes", raw, 201)["note"].(map[string]any)
	var expected map[string]any
	require(t, json.Unmarshal([]byte(raw), &expected))
	if !reflect.DeepEqual(expected["region"], added["region"]) {
		t.Fatal("element context lost on write", added)
	}
	token := owner.account(path+"/invites", `{"scope":"public","audience":"all","permission":"view","contentMode":"snapshot","expiresInHours":1}`, 201)["token"].(string)
	edit := path + "/notes/" + added["id"].(string) + "/edit"
	changed := owner.account(edit, `{"text":"Darker","expectedText":"Adjust"}`, 200)["note"].(map[string]any)
	_, saved := owner.request("GET", path, "", "", "", 200)
	if !reflect.DeepEqual(expected["region"], changed["region"]) || !reflect.DeepEqual(saved["notes"], []any{changed}) {
		t.Fatal("element context lost after editing", saved)
	}
	v := reviewPage{client: &client{testing: t, url: owner.url}, id: "79e96653c0d104db8a4f8f14c23ceca7"}
	if got := v.call("view", token, "", "", 200)["notes"]; !reflect.DeepEqual(got, []any{sharedOwnerNote(t, added)}) {
		t.Fatal("snapshot should retain original note and selection", got)
	}
}

func TestAttachmentReviewModelPG(t *testing.T) {
	_, owner, node, _, _, project, open := setupWorkProject(t)
	session, secret := open("CAD")
	route := "/api/v1/sessions/" + session
	stl := make([]byte, 84+50)
	stl[80] = 1
	binary.LittleEndian.PutUint32(stl[84+24:], 0x3f800000)
	binary.LittleEndian.PutUint32(stl[84+40:], 0x3f800000)
	data := base64.StdEncoding.EncodeToString(stl)
	const key = "8c96653c-0d10-4db8-a4f8-f14c23ceca71"
	body := fmt.Sprintf(`{"name":"part.stl","contentBase64":%q}`, data)
	_, out := node.request("POST", runtimeDelivery, body, secret, key, 201)
	attachment := out["attachment"].(map[string]any)
	if attachment["mediaType"] != "model/stl" || attachment["previewable"] != false {
		t.Fatal("expected a model, not an inline image", attachment)
	}
	path := route + "/attachments/" + attachment["assetId"].(string)
	readDeliveredFile(t, owner, path+"?preview=1", "attachment", "part.stl", stl)
	review := path + "/review"
	readDeliveredFile(t, owner, review+"/content?preview=1", "attachment", "part.stl", stl)
	owner.account(review+"/notes", `{"text":"missing coordinates","region":{"x":0,"y":0,"width":0,"height":0}}`, 400)
	owner.account(review+"/notes", `{"text":"wrong target","quote":"text"}`, 400)
	owner.account(review+"/notes", strings.Replace(modelNote, `"zoom":1.25`, `"zoom":0`, 1), 400)
	pin := sharedOwnerNote(t, owner.account(review+"/notes", modelNote, 201)["note"])
	snapshot := owner.account(review+"/invites", `{"scope":"public","audience":"all","permission":"view","contentMode":"snapshot","expiresInHours":1}`, 201)["token"].(string)
	live := owner.account(review+"/invites", `{"scope":"public","audience":"all","permission":"comment","contentMode":"live","expiresInHours":1}`, 201)["token"].(string)
	v := reviewPage{client: &client{testing: t, url: owner.url}, id: "79e96653c0d104db8a4f8f14c23ceca7", content: stl}
	v.call("view", live, "", "", 200)
	v.call("content?preview=1", live, "", "", 200)
	guest := `{"author":"Tester",` + modelNote[1:]
	v.call("notes", live, strings.Replace(guest, "0.4,0,0.5", "0.4,null,0.5", 1), "7c96653c-0d10-4db8-a4f8-f14c23ceca71", 400)
	second := v.call("notes", live, guest, key, 201)["note"]
	owner.account(review+"/notes", `{"text":"Whole model"}`, 201)
	if got := v.call("view", live, "", "", 200)["notes"].([]any); len(got) != 3 || !reflect.DeepEqual(got[:2], []any{pin, second}) {
		t.Fatal("missing model notes", got)
	}
	if got := v.call("view", snapshot, "", "", 200)["notes"]; !reflect.DeepEqual(got, []any{pin}) {
		t.Fatal("model snapshot changed", got)
	}
	v.call("content?preview=1", snapshot, "", "", 200)
	upload := fmt.Sprintf(`{"name":"sample.STL","projectId":%q,"sessionId":%q,"contentBase64":%q}`, project, session, data)
	id := owner.account("/api/v1/assets", upload, 201)["asset"].(map[string]any)["id"].(string)
	path = route + "/attachments/" + id
	owner.request("GET", path+"/review", "", "", "", 404)
	owner.account(route+"/messages", fmt.Sprintf(`{"text":"Compare","attachments":[{"assetId":%q}]}`, id), 202)
	readDeliveredFile(t, owner, path+"?preview=1", "attachment", "sample.STL", stl)
	owner.account(path+"/review/notes", modelNote, 201)
}

func TestAttachmentReviewWebAndSourcePG(t *testing.T) {
	_, owner, node, _, _, _, open := setupWorkProject(t)
	session, secret := open("Prototype feedback")
	const key = "c63f3a5b-a997-4848-9cc2-986ef9a218ad"
	content := []byte("<!doctype html>\n<button>Hello</button>")
	body := fmt.Sprintf(`{"name":"sample.html","contentBase64":%q}`, base64.StdEncoding.EncodeToString(content))
	_, out := node.request("POST", runtimeDelivery, body, secret, key, 201)
	id := out["attachment"].(map[string]any)["assetId"].(string)
	review := "/api/v1/sessions/" + session + "/attachments/" + id + "/review"
	const web = `{"text":"移动按钮","region":{"x":0.125,"y":0.5,"width":0.25,"height":0.125,"document":{"kind":"web","viewport":{"width":1024,"height":640,"scrollX":0,"scrollY":400}}}}`
	owner.account(review+"/notes", strings.Replace(web, "1024", "0", 1), 400)
	first := owner.account(review+"/notes", web, 201)["note"]
	snapshot := owner.account(review+"/invites", `{"scope":"public","audience":"all","permission":"view","contentMode":"snapshot","expiresInHours":1}`, 201)["token"].(string)
	live := owner.account(review+"/invites", `{"scope":"public","audience":"all","permission":"comment","contentMode":"live","expiresInHours":1}`, 201)["token"].(string)
	v := reviewPage{client: &client{testing: t, url: owner.url}, id: "79e96653c0d104db8a4f8f14c23ceca7", content: content}
	v.call("view", snapshot, "", "", 200)
	v.call("content?preview=1", snapshot, "", "", 200)
	v.call("view", live, "", "", 200)
	const source = `{"author":"Visitor","text":"修改标题","region":{"x":0,"y":0,"width":0,"height":0,"document":{"kind":"source","line":2,"excerpt":"<button>Hello</button>"}}}`
	v.call("notes", snapshot, source, "463bd710-0724-4920-8521-6979fa755851", 403)
	second := v.call("notes", live, source, key, 201)["note"]
	_, saved := owner.request("GET", review, "", "", "", 200)
	guestNote := maps.Clone(second.(map[string]any))
	guestNote["canEdit"] = false
	shared := sharedOwnerNote(t, first)
	if !reflect.DeepEqual(saved["notes"], []any{first, guestNote}) ||
		!reflect.DeepEqual(v.call("view", live, "", "", 200)["notes"], []any{shared, second}) ||
		!reflect.DeepEqual(v.call("view", snapshot, "", "", 200)["notes"], []any{shared}) {
		t.Fatal("web and source positions did not survive authorized readback")
	}
}

func TestAttachmentReviewDocumentPG(t *testing.T) {
	_, owner, node, _, _, _, open := setupWorkProject(t)
	session, secret := open("Workbook feedback")
	var data bytes.Buffer
	book := zip.NewWriter(&data)
	part, err := book.Create("xl/workbook.xml")
	require(t, err)
	_, err = io.WriteString(part, "<workbook/>")
	require(t, err)
	require(t, book.Close())
	const key = "37047a30-2ea5-4874-82b9-dcbddc803a37"
	body := fmt.Sprintf(`{"name":"report.XLSX","contentBase64":%q}`, base64.StdEncoding.EncodeToString(data.Bytes()))
	_, out := node.request("POST", runtimeDelivery, body, secret, key, 201)
	id := out["attachment"].(map[string]any)["assetId"].(string)
	review := "/api/v1/sessions/" + session + "/attachments/" + id + "/review"
	const anchor = `{"kind":"xlsx","sheet":"月度统计","cell":"A2","excerpt":"合计"}`
	const note = `{"text":"确认汇总","region":{"x":0.5,"y":0.25,"width":0,"height":0,"document":` + anchor + `}}`
	owner.account(review+"/notes", strings.Replace(note, anchor, `{"kind":"pdf","page":1}`, 1), 400)
	owner.account(review+"/notes", `{"quote":"x",`+note[1:], 400)
	first := sharedOwnerNote(t, owner.account(review+"/notes", note, 201)["note"])
	snapshot := owner.account(review+"/invites", `{"scope":"public","audience":"all","permission":"view","contentMode":"snapshot","expiresInHours":1}`, 201)["token"].(string)
	live := owner.account(review+"/invites", `{"scope":"public","audience":"all","permission":"comment","contentMode":"live","expiresInHours":1}`, 201)["token"].(string)
	v := reviewPage{client: &client{testing: t, url: owner.url}, id: "79e96653c0d104db8a4f8f14c23ceca7"}
	v.call("view", live, "", "", 200)
	guest := `{"author":"Visitor",` + note[1:]
	v.call("notes", live, strings.Replace(guest, "A2", "A0", 1), "7c96653c-0d10-4db8-a4f8-f14c23ceca71", 400)
	second := v.call("notes", live, guest, key, 201)["note"]
	if got := v.call("view", live, "", "", 200)["notes"]; !reflect.DeepEqual(got, []any{first, second}) {
		t.Fatal("missing document positions on live review", got)
	}
	if got := v.call("view", snapshot, "", "", 200)["notes"]; !reflect.DeepEqual(got, []any{first}) {
		t.Fatal("document snapshot changed", got)
	}
	_, page := node.request("GET", "/api/v1/runtime/annotations?assetId="+id, "", secret, "", 200)
	notes := page["annotations"].([]any)
	if page["untrusted"] != true || len(notes) != 2 || notes[1].(map[string]any)["guest"] != true {
		t.Fatal("expected both untrusted notes", page)
	}
	var want map[string]any
	require(t, json.Unmarshal([]byte(note), &want))
	for _, item := range notes {
		if !reflect.DeepEqual(item.(map[string]any)["region"], want["region"]) {
			t.Fatal("runtime annotation lost its document position", item)
		}
	}
}

func TestAttachmentReviewProjectPG(t *testing.T) {
	_, owner, node, _, _, project, open := setupWorkProject(t)
	session, secret := open("Feedback")
	const key = "983b3b99-a51c-4032-a576-5853032368ef"
	_, delivery := node.request("POST", runtimeDelivery, `{"name":"report.md","contentBase64":"IyBSZXBvcnQ="}`, secret, key, 201)
	assetID := delivery["attachment"].(map[string]any)["assetId"].(string)
	route := "/api/v1/sessions/" + session
	path := route + "/attachments/" + assetID + "/review"
	projectPath := "/api/v1/projects/" + project
	viewer := &client{testing: t, url: owner.url}
	invitation := owner.account(projectPath+"/invitations", `{"role":"viewer","permanent":true}`, 201)
	// Identical display names do not make a project visitor the session owner.
	res, account := viewer.request("POST", "/api/v1/auth/register", fmt.Sprintf(`{"name":"App Tester","email":"leah@example.test","password":%q,"inviteToken":%q}`, appPassword, invitation["inviteToken"]), "", "", 200)
	viewer.cookie, viewer.csrf = res.Cookies()[0], account["csrfToken"].(string)
	userID := account["user"].(map[string]any)["id"].(string)
	config := `{"scope":"project","audience":"members","contentMode":"live","permission":"comment","expiresInHours":0,"maxViews":1,"memberIds":`
	owner.account(path+"/invites", config+fmt.Sprintf(`[%q,%q]}`, userID, userID), 400)
	created := owner.account(path+"/invites", config+fmt.Sprintf(`[%q]}`, userID), 201)
	token := created["token"].(string)
	invite := created["invite"].(map[string]any)
	if !strings.HasPrefix(token, "arptok_") || invite["expiresAt"] != nil || !reflect.DeepEqual(invite["memberIds"], []any{userID}) {
		t.Fatal(invite)
	}
	const id = "f445aa42900d493d91f922c243a744a1"
	page := &reviewPage{client: &client{testing: t, url: owner.url}, id: id, content: []byte("# Report")}
	page.call("view", token, "", "", 401)
	page.client = owner
	page.call("view", token, "", "", 403)
	page.client = viewer
	page.expectedActor = "different"
	page.call("view", token, "", "", 409)
	page.expectedActor = userID
	page.call("content?preview=1", token, "", "", 403)
	page.call("view", token, "", "", 200)
	page.call("content?preview=1", token, "", "", 200)
	page.call("notes", token, `{"text":"Hello","author":"Forged"}`, key, 400)
	const note = `{"text":"Please revise"}`
	csrf := viewer.csrf
	viewer.csrf = ""
	page.call("notes", token, note, key, 403)
	viewer.csrf = csrf
	posted := page.call("notes", token, note, key, 201)
	guestNote := posted["note"].(map[string]any)
	if guestNote["author"] != "App Tester" || guestNote["canEdit"] != nil {
		t.Fatal(posted)
	}
	notePath := path + "/notes/" + guestNote["id"].(string)
	const edit = `{"expectedText":"Please revise","text":"Approved"}`
	const remove = `{"expectedText":"Please revise"}`
	viewer.account(notePath+"/edit", edit, 404)
	viewer.account(notePath+"/delete", remove, 404)
	owner.account(notePath+"/edit", edit, 403)
	resolved := owner.account(notePath+"/resolve", `{"resolved":true}`, 200)["note"].(map[string]any)
	if resolved["canEdit"] != false || resolved["text"] != "Please revise" {
		t.Fatal("visitor note became editable or changed", resolved)
	}
	owner.account(notePath+"/delete", remove, 200)
	if got := page.call("view", token, "", "", 200)["notes"]; !reflect.DeepEqual(got, []any{}) {
		t.Fatal("owner delete did not remove guest note", got)
	}
	viewer.request("GET", route+"/events", "", "", "", 404)
	viewer.request("GET", route+"/reply-reviews", "", "", "", 404)
	viewer.account(route+"/reply-reviews/1/notes", `{"quote":"Report","text":"Feedback"}`, 404)
	viewer.request("GET", path, "", "", "", 404)
	viewer.request("GET", route+"/attachments/"+assetID, "", "", "", 404)

	all := owner.account(path+"/invites", `{"scope":"project","audience":"all","contentMode":"live","permission":"view","expiresInHours":1,"maxViews":1}`, 201)["token"].(string)
	page.call("view", all, "", "", 200)
	page.client = owner
	page.expectedActor = ""
	page.call("view", all, "", "", 410)
	page.call("content?preview=1", all, "", "", 403)
	page.client = viewer
	owner.account(projectPath+"/members/"+userID+"/remove", `{}`, 200)
	page.call("view", all, "", "", 403)
	page.call("content?preview=1", token, "", "", 403)
	page.call("notes", token, note, key, 403)
}

func TestAttachmentReviewViewRacePG(t *testing.T) {
	_, owner, node, _, _, _, open := setupWorkProject(t)
	session, secret := open("Feedback")
	_, delivery := node.request("POST", runtimeDelivery, `{"name":"report.md","contentBase64":"IyBSZXBvcnQ="}`, secret, "45bb0c41-bae8-48cd-9c26-26f97fd9a44b", 201)
	path := "/api/v1/sessions/" + session + "/attachments/" + delivery["attachment"].(map[string]any)["assetId"].(string) + "/review"
	invite := owner.account(path+"/invites", `{"scope":"public","audience":"all","permission":"view","contentMode":"snapshot","expiresInHours":0,"maxViews":3}`, 201)
	token := invite["token"].(string)
	owner.account(path+"/notes", `{"text":"Private after snapshot"}`, 201)

	// Two concurrent opens per page. Three unique pages and all their retries
	// must succeed, while excess clients must never obtain a page credential.
	const count = 12
	type result struct {
		page   string
		status int
		err    error
	}
	done := make(chan result, count)
	for i := range count {
		page := fmt.Sprintf("f445aa42900d493d91f9%012d", i/2)
		req, err := http.NewRequestWithContext(t.Context(), "GET", owner.url+reviewAPI+"view", nil)
		require(t, err)
		req.Header.Set("X-Share-View-Token", token)
		req.Header.Set("X-ForkSelf-Client", page)
		go func() {
			res, err := http.DefaultClient.Do(req)
			if err != nil {
				done <- result{err: err}
				return
			}
			done <- result{page: page, status: res.StatusCode, err: res.Body.Close()}
		}()
	}
	pages := map[string]int{}
	for range count {
		r := <-done
		require(t, r.err)
		if r.status != 200 && r.status != 410 || pages[r.page] != 0 && pages[r.page] != r.status {
			t.Fatal("inconsistent page access", r)
		}
		pages[r.page] = r.status
	}
	accepted := 0
	for id, status := range pages {
		p := &reviewPage{client: &client{testing: t, url: owner.url}, id: id}
		if status == 200 {
			accepted++
			data := p.call("view", token, "", "", 200)
			if !reflect.DeepEqual(data["notes"], []any{}) {
				t.Fatal("empty snapshot revealed new private notes", data)
			}
		} else {
			p.call("content?preview=1", token, "", "", 403)
		}
	}
	_, data := owner.request("GET", path, "", "", "", 200)
	if accepted != 3 || data["invites"].([]any)[0].(map[string]any)["viewCount"] != float64(3) {
		t.Fatal("view limit was not atomic", pages, data)
	}
}
