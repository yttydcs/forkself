package app

import "testing"

func TestAppPostgresRecentEvents(t *testing.T) {
	_, owner, node, base, token, _, open := setupWorkProject(t)
	id, _ := open("Recent events")
	path := "/api/v1/sessions/" + id + "/events"
	node.request("POST", base+"/sessions/"+id+"/events", `{"events":[
		{"eventId":"user","type":"user_message","text":"Question"},
		{"eventId":"code","type":"assistant_delta","text":"\u0060\u0060\u0060go\n"},
		{"eventId":"final","type":"assistant_delta","text":"return\n\u0060\u0060\u0060"}
	]}`, token, "", 200)
	_, old := owner.request("GET", path+"?after=0", "", "", "", 200)
	if len(old) != 2 || old["events"] == nil || old["nextSequence"] == nil {
		t.Fatalf("changed forward contract: %v", old)
	}
	_, recent := owner.request("GET", path+"?recent=1&limit=2", "", "", "", 200)
	events := recent["events"].([]any)
	if len(events) != 2 || events[0].(map[string]any)["eventId"] != "code" ||
		recent["nextSequence"] != old["nextSequence"] || recent["hasEarlier"] != true || recent["partialTurn"] != true {
		t.Fatal(recent)
	}
	_, empty := owner.request("GET", path+"?recent=1&before=1", "", "", "", 200)
	if len(empty["events"].([]any)) != 0 || empty["hasEarlier"] != false || empty["partialTurn"] != false || empty["nextSequence"] != float64(0) {
		t.Fatal(empty)
	}
	for _, q := range []string{"recent=0", "before=1", "recent=1&after=0", "recent=1&before=-1", "recent=1&before=0", "recent=1&before=", "recent=1&before=1&before=2", "recent=1&limit=501", "recent=1&limit=0", "recent=1&recent=1"} {
		owner.request("GET", path+"?"+q, "", "", "", 400)
	}
	node.request("POST", base+"/sessions/"+id+"/events", `{"events":[
		{"eventId":"first","type":"permission_request","data":{"requestId":"first","options":[{"id":"allow","name":"Allow","kind":"allow_once"}]}},
		{"eventId":"second","type":"permission_request","data":{"requestId":"second","options":[{"id":"allow","name":"Allow","kind":"allow_once"}]}}
	]}`, token, "", 200)
	_, tail := owner.request("GET", path+"?recent=1&limit=1", "", "", "", 200)
	ids, ok := tail["pendingRequestIds"].([]any)
	if !ok || len(ids) != 2 || ids[0] != "first" || ids[1] != "second" || len(tail["events"].([]any)) != 1 {
		t.Fatalf("missing pending approval beyond the tail: %v", tail)
	}
	_, all := owner.request("GET", path+"?recent=1", "", "", "", 200)
	if _, ok := all["pendingRequestIds"]; ok || all["hasEarlier"] != false {
		t.Fatal("unnecessary approval hints on a complete page")
	}
}
