package platform

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
)

func TestAIBEventDiagnosticsHelp(t *testing.T) {
	for _, name := range []string{"message channels", "event sources", "event deliveries"} {
		t.Run(name, func(t *testing.T) {
			var out bytes.Buffer
			if err := RunAIB(t.Context(), strings.Fields(name+" --help"), nil, &out); err != nil {
				t.Fatal(err)
			}
			if !strings.Contains(out.String(), "messages.inspect") || name == "event deliveries" && !strings.Contains(out.String(), "quotedReplyStatus=not_recorded") {
				t.Fatal(out.String())
			}
		})
	}
}

func TestAIBEventSessionReply(t *testing.T) {
	token := "asess_" + strings.Repeat("a", 32)
	t.Setenv("FORKSELF_SESSION_TOKEN", token)
	t.Setenv("FORKSELF_RUNTIME_RELAY_KEY", "")
	var requests atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests.Add(1)
		if r.Header.Get("Authorization") != "Bearer "+token {
			t.Error("missing session credential")
		}
		switch r.Method + " " + r.URL.RequestURI() {
		case "GET /api/v1/event-deliveries?limit=4&replyable=true":
		case "POST /api/v1/channels/ch_sample/send":
			var body map[string]string
			if r.Header.Get("Idempotency-Key") == "" || json.NewDecoder(r.Body).Decode(&body) != nil || len(body) != 2 || body["replyToEventId"] != "evt_original" || body["text"] != "Thanks" {
				t.Error("incorrect reply body or idempotency key", body)
			}
		default:
			t.Error("unexpected request", r.URL)
		}
		io.WriteString(w, `{"ok":true}`)
	}))
	defer server.Close()
	t.Setenv("FORKSELF_RUNTIME_ENDPOINT", server.URL)
	run := func(args string) error { return RunAIB(t.Context(), strings.Fields(args), nil, io.Discard) }
	const reply = "message send ch_sample --reply-to-event evt_original --text Thanks"
	for _, arg := range []string{"event deliveries --replyable --limit 4", reply} {
		if err := run(arg); err != nil {
			t.Fatal(err)
		}
	}
	for _, arg := range []string{reply + " --to oc_other", reply + " --payload-file -", reply + " --title Subject", reply + " --reply-to-event evt_other",
		"message send ch_sample --text Thanks --reply-to-event=", "message send ch_sample --text Thanks --reply-to-event om_id", "event deliveries --replyable --source evsrc_demo"} {
		if err := run(arg); err == nil {
			t.Fatal("accepted invalid input", arg)
		}
	}
	t.Setenv("FORKSELF_SESSION_TOKEN", "amem_"+strings.Repeat("a", 32))
	for _, arg := range []string{reply, "event deliveries --replyable"} {
		if err := run(arg); err == nil || !strings.Contains(err.Error(), "Session credential") {
			t.Fatal(arg, err)
		}
	}
	if requests.Load() != 2 {
		t.Error("unexpected request count", requests.Load())
	}
}
