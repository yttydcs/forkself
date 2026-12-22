package app

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"reflect"
	"strings"
	"testing"
	"time"
)

func TestAttachmentFetchPG(t *testing.T) {
	_, owner, node, base, token, _, open := setupWorkProject(t)
	sid, secret := open("Historical reply")
	route := "/api/v1/sessions/" + sid
	path := route + "/attachments/fetch"
	const request = `{"name":"audit.json","sourceEventId":"reply"}`
	const key = "d9c13c96-ecad-4956-a90b-78714c348839"
	node.request("POST", base+"/sessions/"+sid+"/events", `{"events":[
		{"eventId":"reply","type":"assistant_delta","text":"[结果](out/au"},
		{"eventId":"more","type":"assistant_delta","text":"dit.json) [脚本](check.mjs)"},
		{"eventId":"done","type":"status","data":{"status":"idle"}},
		{"eventId":"later","type":"assistant_message","text":"A later turn."}]}`, token, "", 200)
	owner.account(path, request, 422)
	owner.account(path+"?viewToken=share", request, 400)
	node.request("POST", path, request, secret, key, 401)
	owner.account(path, `{"name":"audit.json","sourceEventId":"reply","destination":"other/audit.json"}`, 400)
	owner.account(path, `{"name":"audit.json","sourceEventId":"later"}`, 404)
	owner.account(path, `{"name":"audit.json","sourceEventId":"more"}`, 404)
	report := strings.Replace(workerReport(owner.url, "test-instance"), `"name":"Worker",`, `"attachmentFetch":true,`, 1)
	node.request("POST", base+"/heartbeat", report, token, "", 200)
	_, before := owner.request("GET", route, "", "", "", 200)
	invoke := func(body, key string, status int) <-chan map[string]any {
		result := make(chan map[string]any, 1)
		go func() {
			defer close(result)
			_, out := owner.request("POST", path, body, "", key, status)
			result <- out
		}()
		return result
	}
	wait := func(ch <-chan map[string]any) map[string]any {
		t.Helper()
		select {
		case v := <-ch:
			if v == nil {
				t.Fatal("fetch failed")
			}
			return v
		case <-time.After(6 * time.Second):
			t.Fatal("fetch blocked after device ACK")
			return nil
		}
	}
	first := invoke(request, key, 200)
	cmd := waitNodeCommand(t, node, base, token, "fetch_attachment")
	p := cmd["payload"].(map[string]any)
	if p["sessionId"] != sid || p["sourceEventId"] != "reply" || p["destination"] != "out/audit.json" || p["cwd"] != "/workspace" || p["name"] != "audit.json" || p["sessionToken"] != nil || p["maxBytes"].(float64) <= 0 {
		t.Fatal("unexpected device request", p)
	}
	second := invoke(request, "5392c4d8-54c8-4881-a76b-e19601801f91", 200)
	id := cmd["id"].(string)
	upload := "/api/v1/node/commands/" + id + "/attachment"
	const body = `{"name":"audit.json","contentBase64":"e30="}`
	node.request("POST", upload, body, secret, "", 401)
	node.request("POST", upload, strings.Replace(body, "audit", "another", 1), token, "", 400)
	_, saved := node.request("POST", upload, body, token, "", 201)
	_, retry := node.request("POST", upload, body, token, "", 200)
	asset := saved["attachment"].(map[string]any)["assetId"].(string)
	node.request("POST", base+"/commands/"+id+"/result", fmt.Sprintf(`{"ok":true,"data":{"assetId":%q}}`, asset), token, "", 200)
	node.request("POST", upload, body, token, "", 404)
	_, replay := owner.request("POST", path, request, "", key, 200)
	for _, res := range []map[string]any{wait(first), wait(second), replay, retry, owner.account(path, request, 200)} {
		if !reflect.DeepEqual(res, saved) {
			t.Fatal("fetch did not reuse the bound attachment", res)
		}
	}
	readDeliveredFile(t, owner, route+"/attachments/"+asset, "attachment", "audit.json", []byte("{}"))
	_, after := owner.request("GET", route, "", "", "", 200)
	if after["lastSequence"].(float64) != before["lastSequence"].(float64)+1 || after["lastResultSequence"] != before["lastResultSequence"] || after["status"] != before["status"] {
		t.Fatal("fetch changed the assistant turn or created duplicate receipts")
	}
	failed := invoke(`{"name":"check.mjs","sourceEventId":"reply"}`, "31baea83-4058-46fc-b2d1-259ff1417cbf", 409)
	next := waitNodeCommand(t, node, base, token, "fetch_attachment")
	if next["payload"].(map[string]any)["name"] != "check.mjs" {
		t.Fatal("duplicate read was dispatched")
	}
	node.request("POST", base+"/commands/"+next["id"].(string)+"/result", `{"ok":false,"error":"文件不存在"}`, token, "", 200)
	if wait(failed)["error"].(map[string]any)["code"] != "ATTACHMENT_FETCH_FAILED" {
		t.Fatal("missing error")
	}
}

func TestAttachmentFetchMarkdownPG(t *testing.T) {
	_, owner, node, base, token, project, open := setupWorkProject(t)
	sid, secret := open("Image in document")
	route := "/api/v1/sessions/" + sid
	report := strings.Replace(workerReport(owner.url, "test-instance"), `"name":"Worker",`, `"attachmentFetch":true,`, 1)
	node.request("POST", base+"/heartbeat", report, token, "", 200)
	msg := owner.account(route+"/messages", `{"text":"Report"}`, 202)
	node.request("POST", base+"/sessions/"+sid+"/events", `{"events":[
		{"eventId":"begin","type":"status","data":{"status":"running"}},
		{"eventId":"reply","type":"assistant_message","text":"[报告](reports/report.md)"}]}`, token, "", 200)
	const doc = "![图](images/chart.png)\n\n[not an image](unused.png)"
	_, saved := node.request("POST", runtimeDelivery, fmt.Sprintf(`{"name":"report.md","sourceEventId":"reply","contentBase64":%q}`,
		base64.StdEncoding.EncodeToString([]byte(doc))), secret, "a3acd874-820d-4029-ba51-82ef3393c68a", 201)
	node.request("POST", base+"/sessions/"+sid+"/events", `{"events":[{"eventId":"done","type":"status","data":{"status":"idle"}}]}`, token, "", 200)
	node.request("POST", base+"/commands/"+msg["commandId"].(string)+"/result", `{"ok":true}`, token, "", 200)
	md := saved["attachment"].(map[string]any)["assetId"].(string)
	meta := route + "/attachments/" + md + "?metadata=1"
	_, original := owner.request("GET", meta, "", "", "", 200)
	if original["markdown"].(map[string]any)["sourceEventId"] != "reply" {
		t.Fatal("missing document source")
	}
	reader := &client{testing: t, url: owner.url}
	invite := owner.account("/api/v1/projects/"+project+"/invitations", `{"role":"viewer","permanent":true}`, 201)
	reader.signIn("register", "snapshot.reader@example.test", invite["inviteToken"].(string))
	owner.account(route+"/shares", `{"scope":"project","audience":"all","contentMode":"snapshot","permission":"read"}`, 201)
	share := reader.account(route+"/open-share", "{}", 200)["viewToken"].(string)
	fetch := route + "/attachments/fetch"
	body := fmt.Sprintf(`{"sourceEventId":"reply","name":"chart.png","markdownAssetId":%q}`, md)
	reader.account(fetch, body, 404)
	owner.account(fetch, strings.Replace(body, "chart.png", "unused.png", 1), 404)
	result := make(chan map[string]any, 1)
	go func() {
		defer close(result)
		result <- owner.account(fetch, body, 200)
	}()
	cmd := waitNodeCommand(t, node, base, token, "fetch_attachment")
	p := cmd["payload"].(map[string]any)
	if p["markdownAssetId"] != md || p["markdownHash"] != fmt.Sprintf("%x", sha256.Sum256([]byte(doc))) || p["markdownDestination"] != "reports/report.md" || p["destination"] != "images/chart.png" {
		t.Fatal("image request was not bound to the delivered report")
	}
	command := cmd["id"].(string)
	upload := "/api/v1/node/commands/" + command + "/attachment"
	node.request("POST", upload, `{"name":"chart.png","contentBase64":"e30="}`, token, "", 400)
	const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
	_, image := node.request("POST", upload, `{"name":"chart.png","contentBase64":"`+png+`"}`, token, "", 201)
	id := image["attachment"].(map[string]any)["assetId"].(string)
	node.request("POST", base+"/commands/"+command+"/result", fmt.Sprintf(`{"ok":true,"data":{"assetId":%q}}`, id), token, "", 200)
	select {
	case copy := <-result:
		if !reflect.DeepEqual(copy, image) {
			t.Fatal("unexpected returned image")
		}
	case <-time.After(6 * time.Second):
		t.Fatal("image did not complete")
	}
	_, fresh := owner.request("GET", meta, "", "", "", 200)
	if !reflect.DeepEqual(fresh["markdown"].(map[string]any)["images"], []any{image["attachment"]}) {
		t.Fatal("image was not saved on the report")
	}
	req, err := http.NewRequestWithContext(t.Context(), "GET", reader.url+meta, nil)
	require(t, err)
	req.AddCookie(reader.cookie)
	req.Header.Set("X-Share-View-Token", share)
	res, err := http.DefaultClient.Do(req)
	require(t, err)
	defer res.Body.Close()
	var snapshot map[string]any
	require(t, json.NewDecoder(res.Body).Decode(&snapshot))
	if res.StatusCode != 200 || snapshot["markdown"] != nil || !reflect.DeepEqual(snapshot["attachment"], original["attachment"]) {
		t.Fatal("snapshot exposed a later file or private retrieval action", snapshot)
	}
}

func TestAttachmentFetchPrivateInlinePG(t *testing.T) {
	_, owner, node, base, token, project, open := setupWorkProject(t)
	sid, _ := open("Inline images")
	route := "/api/v1/sessions/" + sid
	report := strings.Replace(workerReport(owner.url, "test-instance"), `"name":"Worker",`, `"attachmentFetch":true,`, 1)
	node.request("POST", base+"/heartbeat", report, token, "", 200)
	node.request("POST", base+"/sessions/"+sid+"/events", `{"events":[
		{"eventId":"reply","type":"assistant_message","text":"![图](images/chart.png) [附件](reports/other.png)"}]}`, token, "", 200)
	fetch := route + "/attachments/fetch"
	const request = `{"sourceEventId":"reply","name":"chart.png","inlinePreview":true}`
	owner.account(fetch, strings.Replace(request, "chart.png", "other.png", 1), 404)
	_, before := owner.request("GET", route+"/events", "", "", "", 200)
	result := make(chan map[string]any, 1)
	go func() {
		defer close(result)
		result <- owner.account(fetch, request, 200)
	}()
	cmd := waitNodeCommand(t, node, base, token, "fetch_attachment")
	p := cmd["payload"].(map[string]any)
	if p["inlinePreview"] != true || p["destination"] != "images/chart.png" || p["maxBytes"].(float64) > 16<<20 {
		t.Fatal("unexpected inline command", p)
	}
	command := cmd["id"].(string)
	upload := "/api/v1/node/commands/" + command + "/attachment"
	node.request("POST", upload, `{"name":"chart.png","contentBase64":"e30="}`, token, "", 400)
	const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
	_, response := node.request("POST", upload, `{"name":"chart.png","contentBase64":"`+png+`"}`, token, "", 200)
	id := response["attachment"].(map[string]any)["assetId"].(string)
	node.request("POST", base+"/commands/"+command+"/result", fmt.Sprintf(`{"ok":true,"data":{"assetId":%q}}`, id), token, "", 200)
	select {
	case preview := <-result:
		if preview["attachment"] != nil || preview["image"].(map[string]any)["contentBase64"] != png {
			t.Fatal("expected a temporary raster preview")
		}
	case <-time.After(6 * time.Second):
		t.Fatal("preview blocked after ACK")
	}
	_, after := owner.request("GET", route+"/events", "", "", "", 200)
	if !reflect.DeepEqual(before["events"], after["events"]) {
		t.Fatal("private image added session events")
	}
	_, library := owner.request("GET", "/api/v1/assets?projectId="+project, "", "", "", 200)
	if len(library["assets"].([]any)) != 0 {
		t.Fatal("private image was published to project members")
	}
	owner.request("GET", route+"/attachments/"+id, "", "", "", 404)
}
