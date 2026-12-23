package app

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"
	"unicode/utf8"
)

func TestRuntimeReadViewsPostgres(t *testing.T) {
	_, owner, node, base, token, project, open := setupWorkProject(t)
	sid, secret := open("Worker")
	read := "/api/v1/runtime/sessions/" + sid + "/read"
	post := func(events string) {
		t.Helper()
		node.request("POST", base+"/sessions/"+sid+"/events", `{"events":[`+events+`]}`, token, "", 200)
	}
	get := func(query string) map[string]any {
		t.Helper()
		_, body := node.request("GET", read+query, "", secret, "", 200)
		return body
	}
	for _, query := range []string{"", "?view=result", "?view=turns"} {
		if v := get(query); v["totalTurns"] != 0.0 || len(v["events"].([]any)) != 0 || v["latestTurn"] != nil || v["truncated"] != false {
			t.Fatal("unexpected empty read", v)
		}
	}
	for _, query := range []string{"view=bogus", "full=bogus", "from=-1", "to=2.5", "to=3&from=5", "view=turns&after=1", "view=events&after=-1", "view=events&to=100000"} {
		node.request("GET", read+"?"+query, "", secret, "", 400)
	}
	node.request("GET", read+"?view=result", "", "asess_expired", "", 401)
	reader := &client{testing: t, url: owner.url}
	invite := owner.account("/api/v1/projects/"+project+"/invitations", `{"role":"viewer","permanent":true}`, 201)
	reader.signIn("register", "turns.reader@example.test", invite["inviteToken"].(string))
	reader.request("GET", read+"?view=result", "", "", "", 404)
	post(`{"eventId":"open1","type":"native_session","data":{"nativeSessionId":"native1"}},
		{"eventId":"q1","type":"user_message","text":"one","data":{"extra":"private"}},
		{"eventId":"progress","type":"assistant_message","text":"private commentary"},
		{"eventId":"call","type":"tool_call","text":"private tool call"},
		{"eventId":"output","type":"tool_result","data":{"result":"private output"}},
		{"eventId":"d1","type":"assistant_delta","text":"first "},
		{"eventId":"d2","type":"assistant_delta","text":"answer"},
		{"eventId":"idle1","type":"status","data":{"status":"idle"}}`)
	share := owner.account("/api/v1/sessions/"+sid+"/shares", `{"scope":"project","audience":"all","contentMode":"snapshot","permission":"read"}`, 201)["share"].(map[string]any)
	post(`{"eventId":"copy1","type":"user_message","text":"private replay"},
		{"eventId":"copy2","type":"assistant_message","text":"private replay"},
		{"eventId":"open2","type":"native_session","data":{"nativeSessionId":"native1"}},
		{"eventId":"q2","type":"user_message","text":"two"},
		{"eventId":"preface","type":"assistant_message","text":"private preface"},
		{"eventId":"stream","type":"assistant_delta","text":"second answer"},
		{"eventId":"final","type":"assistant_message","text":"second answer","data":{"extra":"private"}},
		{"eventId":"copy3","type":"user_message","text":"private replay","data":{"replay":true}},
		{"eventId":"idle2","type":"status","data":{"status":"idle"}}`)
	for _, query := range []string{"", "?full=false", "?view=turns", "?full=false&view=result"} {
		v := get(query)
		raw, err := json.Marshal(v)
		require(t, err)
		if strings.Contains(string(raw), "private") || v["totalTurns"] != 2.0 || v["truncated"] != false {
			t.Fatal(query, string(raw))
		}
		if strings.Contains(query, "result") {
			latest := v["latestTurn"].(map[string]any)
			if v["view"] != "result" || v["turns"] != nil || latest["turn"] != 2.0 || latest["assistant"] != "second answer" || len(v["events"].([]any)) != 2 {
				t.Fatal(v)
			}
		} else if v["view"] != "turns" || v["from"] != 1.0 || v["to"] != 2.0 || len(v["events"].([]any)) != 4 || v["turns"].([]any)[0].(map[string]any)["assistant"] != "first answer" {
			t.Fatal(v)
		}
	}
	v := get("?from=1&full=false&to=1&view=turns")
	if v["totalTurns"] != 2.0 || v["from"] != 1.0 || v["to"] != 1.0 || len(v["turns"].([]any)) != 1 || len(v["events"].([]any)) != 2 {
		t.Fatal(v)
	}
	for _, query := range []string{"?from=9", "?to=0", "?from=9223372036854775807"} {
		if v := get(query); len(v["turns"].([]any)) != 0 || v["totalTurns"] != 2.0 {
			t.Fatal(v)
		}
	}
	_, snapshot := reader.request("GET", read+"?view=result", "", "", "", 200)
	if snapshot["totalTurns"] != 1.0 || snapshot["latestTurn"].(map[string]any)["assistant"] != "first answer" {
		t.Fatal(snapshot)
	}
	owner.account("/api/v1/sessions/"+sid+"/shares/"+share["id"].(string)+"/revoke", "{}", 200)
	reader.request("GET", read+"?view=turns", "", "", "", 404)

	raw := get("?view=events")
	var seq float64
	for _, item := range raw["events"].([]any) {
		e := item.(map[string]any)
		if e["eventId"] == "call" {
			seq = e["sequence"].(float64)
		}
	}
	if seq == 0 {
		t.Fatal("missing tool in raw events")
	}
	full := get(fmt.Sprintf("?from=%.0f&full=true&to=%.0f", seq, seq+1))
	if full["view"] != "events" || full["nextSequence"] != seq+1 || len(full["events"].([]any)) != 2 || full["events"].([]any)[1].(map[string]any)["data"].(map[string]any)["result"] != "private output" {
		t.Fatal(full)
	}
	if next := get(fmt.Sprintf("?after=%.0f", seq+1)); next["events"].([]any)[0].(map[string]any)["eventId"] != "d1" {
		t.Fatal(next)
	}
	post(`{"eventId":"q3","type":"user_message","text":"three"},
		{"eventId":"running","type":"status","data":{"status":"running"}},
		{"eventId":"partial","type":"assistant_message","text":"private unfinished work"}`)
	if turn := get("?view=result")["latestTurn"].(map[string]any); turn["status"] != "running" || turn["assistant"] != nil {
		t.Fatal(turn)
	}
	post(`{"eventId":"failed","type":"error","data":{"message":"failed"}},
		{"eventId":"idle3","type":"status","data":{"status":"idle","turnFailed":true}}`)
	if turn := get("?view=result")["latestTurn"].(map[string]any); turn["status"] != "error" || turn["assistant"] != nil || turn["error"] != "failed" {
		t.Fatal(turn)
	}
}

func TestRuntimeReadLimitsPostgres(t *testing.T) {
	_, _, node, base, token, _, open := setupWorkProject(t)
	sid, secret := open("Worker")
	get := func(query string) map[string]any {
		t.Helper()
		_, body := node.request("GET", "/api/v1/runtime/sessions/"+sid+"/read?"+query, "", secret, "", 200)
		return body
	}
	post := func(events []string) {
		t.Helper()
		node.request("POST", base+"/sessions/"+sid+"/events", `{"events":[`+strings.Join(events, ",")+`]}`, token, "", 200)
	}
	for i := 0; i < 2; i++ {
		var events []string
		for j := 0; j < 55; j++ {
			n := i*55 + j + 1
			events = append(events, fmt.Sprintf(`{"eventId":"q%d","type":"user_message","text":"q%d"},{"eventId":"a%d","type":"assistant_message","text":"a%d"}`, n, n, n, n))
		}
		post(events)
	}
	for query, bounds := range map[string][2]float64{"full=false": {101, 110}, "from=1&to=110": {1, 50}, "from=51": {51, 100}} {
		if v := get(query); v["totalTurns"] != 110.0 || v["truncated"] != true || v["from"] != bounds[0] || v["to"] != bounds[1] {
			t.Fatal(query, v)
		}
	}
	if v := get("view=events"); v["nextSequence"] != 200.0 || len(v["events"].([]any)) != 200 || v["truncated"] != true {
		t.Fatal(v)
	}
	if v := get("view=events&after=200"); v["events"].([]any)[0].(map[string]any)["sequence"] != 201.0 || v["truncated"] != false {
		t.Fatal(v)
	}
	large := strings.Repeat("界", 100000)
	post([]string{fmt.Sprintf(`{"eventId":"largeQ","type":"user_message","text":%q},{"eventId":"largeA","type":"assistant_message","text":%q}`, large, large)})
	for _, query := range []string{"from=111", "view=result"} {
		v := get(query)
		var turn map[string]any
		if query == "view=result" {
			turn = v["latestTurn"].(map[string]any)
			if utf8.RuneCountInString(turn["user"].(string)) != 8001 || len(turn["assistant"].(string)) > 256<<10 {
				t.Fatal("result limit")
			}
		} else {
			turn = v["turns"].([]any)[0].(map[string]any)
			if utf8.RuneCountInString(turn["user"].(string)) != 6001 || utf8.RuneCountInString(turn["assistant"].(string)) != 24001 {
				t.Fatal("turn limit")
			}
		}
		answer := turn["assistant"].(string)
		if v["truncated"] != true || !strings.HasSuffix(answer, "…") || strings.Contains(answer, "�") || v["events"].([]any)[1].(map[string]any)["text"] != answer {
			t.Fatal("incorrect UTF-8 truncation")
		}
	}
}
