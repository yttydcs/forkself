package app

import (
	"fmt"
	"maps"
	"net/http"
	"reflect"
	"strings"
	"testing"
)

func TestReplyReviewsPG(t *testing.T) {
	app, owner, node, base, token, project, open := setupWorkProject(t)
	session, secret := open("Reply annotations")
	other, _ := open("Unrelated")
	route := "/api/v1/sessions/" + session
	path := route + "/reply-reviews"
	appendEvents := func(events string) int {
		t.Helper()
		node.request("POST", base+"/sessions/"+session+"/events", `{"events":[`+events+`]}`, token, "", 200)
		_, info := owner.request("GET", route, "", "", "", 200)
		return int(info["lastSequence"].(float64))
	}
	notes := func(sequence int) string { return fmt.Sprintf("%s/%d/notes", path, sequence) }
	list := func() []any {
		t.Helper()
		_, response := owner.request("GET", path, "", "", "", 200)
		return response["notes"].([]any)
	}
	if got := list(); len(got) != 0 {
		t.Fatal(got)
	}
	const add = `{"quote":"Review the summary","text":"  Fix this  "}`
	const edit = `{"expectedText":"Fix this","text":"Revised"}`
	const remove = `{"expectedText":"Revised"}`
	last := appendEvents(`{"eventId":"prompt","type":"user_message","text":"Summarize"},
		{"eventId":"answer","type":"assistant_message","text":"Review the **summary**"},
		{"eventId":"begin","type":"status","data":{"status":"running"}},
		{"eventId":"part1","type":"assistant_delta","text":"Review the "},
		{"eventId":"heartbeat","type":"status","data":{"status":"running"}},
		{"eventId":"part2","type":"assistant_delta","text":"summary"}`)
	answer := last - 4
	owner.account(notes(last), add, 409)
	owner.account(notes(last-2), add, 400)
	owner.account(notes(last-1), add, 404)
	owner.account(notes(answer-1), add, 404)
	owner.account(notes(last+1), add, 404)
	for _, invalid := range []string{"0", "-1", "01", "not-a-number", "9223372036854775808"} {
		owner.account(path+"/"+invalid+"/notes", add, 400)
	}
	for _, bad := range []string{
		`{"text":"missing quote"}`, `{"text":"empty","quote":"  "}`,
		`{"text":"too long","quote":"` + strings.Repeat("字", 501) + `"}`,
		`{"text":"x","quote":"y","region":null}`, `{"text":"x","quote":"y","sequence":1}`,
	} {
		owner.account(notes(answer), bad, 400)
	}
	appendEvents(`{"eventId":"done","type":"status","data":{"status":"idle"}}`)
	_, before := owner.request("GET", route+"/events", "", "", "", 200)
	const key = "9c96653c-0d10-4db8-a4f8-f14c23ceca71"
	_, created := owner.request("POST", notes(answer), add, "", key, 201)
	_, replay := owner.request("POST", notes(answer), add, "", key, 201)
	first := created["note"].(map[string]any)
	second := owner.account(notes(last), add, 201)["note"].(map[string]any)
	if first["canEdit"] != true || first["sequence"] != float64(answer) || first["quote"] != "Review the summary" ||
		first["text"] != "Fix this" || second["sequence"] != float64(last) || !reflect.DeepEqual(created, replay) ||
		!reflect.DeepEqual(list(), []any{first, second}) {
		t.Fatal("unexpected reply notes", first, second)
	}

	// The internal target can never be used to open a file invitation, and
	// neither a shared browser nor a runtime can fetch owner-only notes.
	otherPath := "/api/v1/sessions/" + other + "/reply-reviews"
	_, unrelated := owner.request("GET", otherPath, "", "", "", 200)
	if !reflect.DeepEqual(unrelated["notes"], []any{}) {
		t.Fatal("reply notes crossed session boundaries", unrelated)
	}
	owner.account(fmt.Sprintf("%s/%d/notes", otherPath, answer), add, 404)
	guest := &client{testing: t, url: owner.url}
	guest.request("GET", path, "", "", "", 401)
	node.request("GET", path, "", secret, "", 401)
	node.request("POST", notes(answer), add, secret, key, 401)
	owner.request("GET", path+"?viewToken=share", "", "", "", 400)
	req, err := http.NewRequestWithContext(t.Context(), "POST", owner.url+notes(answer), strings.NewReader(add))
	require(t, err)
	req.AddCookie(owner.cookie)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Origin", owner.url)
	req.Header.Set("X-ForkSelf-Request", "1")
	req.Header.Set("X-CSRF-Token", owner.csrf)
	req.Header.Set("Idempotency-Key", key)
	req.Header.Set("X-Share-View-Token", "share")
	res, err := http.DefaultClient.Do(req)
	require(t, err)
	require(t, res.Body.Close())
	if res.StatusCode != 404 {
		t.Fatalf("shared request replay status %d", res.StatusCode)
	}
	internal := fmt.Sprintf(":reply:%d", answer)
	owner.request("GET", route+"/attachments/"+internal+"/review", "", "", "", 404)
	owner.account(route+"/attachments/"+internal+"/review/invites", `{"scope":"public","audience":"all","contentMode":"live","permission":"view","expiresInHours":1}`, 404)
	_, runtime := node.request("GET", "/api/v1/runtime/annotations?status=all", "", secret, "", 200)
	if !reflect.DeepEqual(runtime["annotations"], []any{}) {
		t.Fatal("runtime saw private reply notes", runtime)
	}
	node.request("GET", "/api/v1/runtime/annotations?assetId="+internal, "", secret, "", 400)
	node.request("GET", "/api/v1/runtime/annotations?after="+first["id"].(string), "", secret, "", 400)

	noteID := "/" + first["id"].(string)
	item := notes(answer) + noteID
	owner.account(notes(last)+noteID+"/edit", edit, 404)
	owner.account(notes(last)+noteID+"/delete", remove, 404)
	owner.account(notes(last)+noteID+"/resolve", `{"resolved":true}`, 404)
	edited := owner.account(item+"/edit", edit, 200)["note"]
	want := maps.Clone(first)
	want["text"] = "Revised"
	if !reflect.DeepEqual(edited, want) {
		t.Fatal("edit changed other fields", edited)
	}
	owner.account(item+"/edit", edit, 409)
	owner.account(item+"/delete", `{"expectedText":"Fix this"}`, 409)
	resolved := owner.account(item+"/resolve", `{"resolved":true}`, 200)["note"]
	want["resolved"] = true
	if !reflect.DeepEqual(resolved, want) || !reflect.DeepEqual(list(), []any{want, second}) {
		t.Fatal("resolution changed other fields", resolved)
	}
	owner.account(item+"/delete", remove, 200)
	if got := list(); !reflect.DeepEqual(got, []any{second}) {
		t.Fatal("deleted note still visible", got)
	}
	_, after := owner.request("GET", route+"/events", "", "", "", 200)
	if !reflect.DeepEqual(before["events"], after["events"]) {
		t.Fatal("reply review changed conversation history")
	}

	// The quota is per session, including notes on different replies.
	_, err = app.state.Exec(t.Context(), `INSERT INTO aib_cp_attachment_notes
		(id,session_id,asset_id,author,body,quote,created_at)
		SELECT 'arn_test_'||i,$1,$2,'Tester','Note','summary',now() FROM generate_series(1,499) i`, session, internal)
	require(t, err)
	owner.account(notes(last), add, 409)
	if got := len(list()); got != 500 {
		t.Fatal("list truncated at quota", got)
	}
	_, err = app.state.Exec(t.Context(), `UPDATE aib_cp_project_members SET role='viewer' WHERE project_id=$1`, project)
	require(t, err)
	owner.request("POST", notes(answer), add, "", key, 403)
	owner.account(notes(last)+"/"+second["id"].(string)+"/edit", edit, 403)
	if got := list()[0].(map[string]any); got["canEdit"] != false {
		t.Fatal("read-only project role still has an edit action", got)
	}
	_, err = app.state.Exec(t.Context(), `INSERT INTO aib_cp_attachment_notes
		(id,session_id,asset_id,author,body,quote,created_at) VALUES ('arn_overflow',$1,$2,'Tester','Extra','summary',now())`, session, internal)
	require(t, err)
	owner.request("GET", path, "", "", "", 409)
}
