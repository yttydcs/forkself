package app

import (
	"fmt"
	"strings"
	"testing"
)

func TestPublicShareHistoryPG(t *testing.T) {
	a, owner, node, base, token, _, open := setupWorkProject(t)
	id, _ := open("Shared history")
	shares := "/api/v1/sessions/" + id + "/shares"
	guest := &client{testing: t, url: owner.url}
	const openURL = "/api/v1/public-shares/open"
	const pollURL = "/api/v1/public-shares/poll"
	post := func(path, body string, status int) map[string]any {
		t.Helper()
		_, result := guest.request("POST", path, body, "", "", status)
		return result
	}
	// Nine complete turns span more than one forward poll.
	var cutoff int
	require(t, a.state.QueryRow(t.Context(), `WITH page AS (
		UPDATE aib_cp_sessions SET last_seq=last_seq+225 WHERE id=$1 RETURNING id,last_seq
	), inserted AS (
		INSERT INTO aib_cp_session_events(session_id,sequence,event_id,event_json)
		SELECT id,last_seq-225+n,'history_'||n,jsonb_build_object(
			'sequence',last_seq-225+n,'sessionId',id,'eventId','history_'||n,
			'type',CASE WHEN n%25=1 THEN 'user_message' ELSE 'assistant_delta' END,
			'data',CASE WHEN n%25=1 THEN '{"source":"runtime","senderSessionId":"private","envelopeId":"private"}'::jsonb ELSE '{}'::jsonb END)
		FROM page,generate_series(1,225) n RETURNING sequence
	) SELECT max(sequence) FROM inserted`, id).Scan(&cutoff))
	snapshot := owner.account(shares, `{"scope":"public","contentMode":"snapshot","permission":"read","maxViews":1}`, 201)["share"].(map[string]any)
	live := owner.account(shares, `{"scope":"public","contentMode":"live","permission":"read"}`, 201)["share"].(map[string]any)
	node.request("POST", base+"/sessions/"+id+"/events", `{"events":[{"eventId":"new","type":"assistant_delta","text":"after snapshot"}]}`, token, "", 200)

	checkPage := func(page map[string]any, first, last int) {
		t.Helper()
		events := page["events"].([]any)
		if len(events) != last-first+1 || page["nextSequence"] != float64(last) || page["hasEarlier"] != (first > 1) ||
			page["partialTurn"] != false || page["hasMore"] != false || page["pendingRequestIds"] != nil {
			t.Fatalf("unexpected page: count=%d cursor=%v earlier=%v partial=%v more=%v", len(events), page["nextSequence"], page["hasEarlier"], page["partialTurn"], page["hasMore"])
		}
		for i, item := range events {
			event := item.(map[string]any)
			if event["sequence"] != float64(first+i) || event["sessionId"] != id {
				t.Fatalf("wrong session or sequence at %d", i)
			}
			if data, _ := event["data"].(map[string]any); data["senderSessionId"] != nil || data["envelopeId"] != nil {
				t.Fatal("public history leaked the private sender")
			}
		}
	}
	reader := fmt.Sprintf(`"shareToken":%q,"visitorId":"reader","tabId":"reading"`, snapshot["shareToken"])
	for _, q := range []string{"?recent=0", "?recent=1&recent=1"} {
		post(openURL+q, "{"+reader+"}", 400)
	}
	for _, extra := range []string{`"afterSequence":0`, `"focusSequence":-1`, `"beforeSequence":1`, `"leave":true`} {
		post(openURL+"?recent=1", "{"+reader+","+extra+"}", 400)
	}
	// Rejected requests must not spend the only view.
	initial := post(openURL+"?recent=1", "{"+reader+`,"focusSequence":7}`, 200)
	checkPage(initial, cutoff-74, cutoff)
	post(openURL+"?recent=1", "{"+reader+"}", 410)
	ticket := reader + fmt.Sprintf(`,"viewToken":%q`, initial["viewToken"])
	poll := func(fields string, status int) map[string]any {
		t.Helper()
		return post(pollURL, "{"+ticket+","+fields+"}", status)
	}
	for _, extra := range []string{
		`"beforeSequence":0`, `"beforeSequence":-1`, `"beforeSequence":null`, `"beforeSequence":"1"`,
		`"beforeSequence":2,"afterSequence":0`, `"beforeSequence":2,"focusSequence":0`, `"beforeSequence":2,"leave":true`,
		fmt.Sprintf(`"beforeSequence":%d`, cutoff+1),
	} {
		poll(extra, 400)
	}
	older := fmt.Sprintf(`"beforeSequence":%d`, cutoff-74)
	post(pollURL, "{"+strings.Replace(ticket, `"reader"`, `"stranger"`, 1)+","+older+"}", 410)
	post(pollURL, "{"+strings.Replace(ticket, snapshot["shareToken"].(string), live["shareToken"].(string), 1)+","+older+"}", 410)
	checkPage(poll(older, 200), cutoff-149, cutoff-75)
	checkPage(poll(`"beforeSequence":1`, 200), 1, 0)
	guest.account("/api/v1/public-shares/messages", "{"+ticket+`,"text":"read only"}`, 403)

	observer := fmt.Sprintf(`"shareToken":%q,"visitorId":"observer","tabId":"other"`, live["shareToken"])
	old := post(openURL, "{"+observer+"}", 200)
	if len(old["events"].([]any)) != 200 || old["hasMore"] != true || old["nextSequence"] != float64(200) || old["hasEarlier"] != nil {
		t.Fatal("legacy open no longer reads the first page")
	}
	viewers := old["viewers"].([]any)
	if len(viewers) != 2 || viewers[1].(map[string]any)["key"] != "public:reader" || viewers[1].(map[string]any)["focusSequence"] != float64(7) {
		t.Fatalf("history reads changed live presence: %v", viewers)
	}
	tail := post(openURL+"?recent=1", "{"+observer+"}", 200)
	checkPage(tail, cutoff-74, cutoff+1)
	snapDelta := poll(fmt.Sprintf(`"afterSequence":%d`, cutoff), 200)
	if len(snapDelta["events"].([]any)) != 0 || snapDelta["nextSequence"] != float64(cutoff) || snapDelta["hasMore"] != false {
		t.Fatal("snapshot advanced after the cutoff")
	}
	delta := post(pollURL, fmt.Sprintf(`{%s,"viewToken":%q,"afterSequence":200}`, observer, old["viewToken"]), 200)
	if len(delta["events"].([]any)) != cutoff+1-200 || delta["nextSequence"] != float64(cutoff+1) || delta["hasMore"] != false {
		t.Fatal("forward poll did not finish catching up")
	}
	owner.account(shares+"/"+snapshot["id"].(string)+"/revoke", "{}", 200)
	poll(older, 410)
}
