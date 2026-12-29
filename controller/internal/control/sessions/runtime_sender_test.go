package sessions

import (
	"encoding/json"
	"errors"
	"maps"
	"testing"

	"github.com/yttydcs/forkself/controller/internal/contract"
)

func TestRuntimeInboxReceiptCompatibility(t *testing.T) {
	entry := InboxEntry{Kind: "message", Text: "check", Source: "runtime", SenderUserID: "owner", SenderSessionID: "lead"}
	hash := func(e InboxEntry) string {
		t.Helper()
		raw, err := json.Marshal(e)
		if err != nil {
			t.Fatal(err)
		}
		return digest(raw)
	}
	legacy := digest([]byte(`{"id":"","kind":"message","text":"check","source":"runtime","senderUserId":"owner","createdAt":"0001-01-01T00:00:00Z"}`))
	current := hash(entry)
	if current == legacy {
		t.Fatal("current receipt omits the authenticated sender")
	}
	for _, stored := range []string{current, legacy} {
		if err := entry.checkReceiptHash(current, stored); err != nil {
			t.Fatal(err)
		}
	}
	conflicts := func(e InboxEntry, stored string) {
		t.Helper()
		var problem *contract.Problem
		if err := e.checkReceiptHash(hash(e), stored); !errors.As(err, &problem) || problem.Code != "INBOX_CONFLICT" {
			t.Fatalf("expected receipt conflict, got %v", err)
		}
	}
	other := entry
	other.SenderSessionID = "reviewer"
	conflicts(other, current)
	other.SenderSessionID = ""
	conflicts(other, current)
	other = entry
	other.Text = "changed"
	conflicts(other, legacy)
	other = entry
	other.SenderUserID = "other"
	conflicts(other, legacy)
}

func TestRuntimeSenderHistoryVisibility(t *testing.T) {
	message := func(kind string, data map[string]any) contract.Event {
		return contract.Event{IncomingEvent: contract.IncomingEvent{Type: kind, Text: "check", Data: data}}
	}
	for _, user := range []string{"owner", "member", "public:visitor"} {
		t.Run(user, func(t *testing.T) {
			entry := InboxEntry{ID: "inbox_1", Source: "runtime", SenderSessionID: "lead"}
			data := entry.plainMessage().EventData
			data["steered"] = true
			events := []contract.Event{
				message("user_message", data),
				message("user_message", map[string]any{"source": "runtime", "envelopeId": "human"}),
				message("user_message", map[string]any{"source": "work_case", "envelopeId": "notice"}),
				message("notice", map[string]any{"source": "runtime", "senderSessionId": "system"}),
				message("user_message", nil),
			}
			before, err := json.Marshal(events[1:])
			if err != nil {
				t.Fatal(err)
			}
			redactHistoryMetadata(events, Viewer{UserID: user}, "owner")
			want := map[string]any{"source": "runtime", "steered": true, "senderName": "来自协作会话"}
			if user == "owner" {
				want = map[string]any{"source": "runtime", "steered": true, "senderSessionId": "lead", "envelopeId": "inbox_1"}
			}
			if !maps.Equal(events[0].Data, want) || events[0].Text != "check" {
				t.Fatalf("unexpected direct message: %+v", events[0])
			}
			after, err := json.Marshal(events[1:])
			if err != nil || string(before) != string(after) {
				t.Fatalf("unrelated events changed: %s, %v", after, err)
			}
		})
	}
}

func TestNativeBranchPointsAreOwnerOnly(t *testing.T) {
	for _, user := range []string{"owner", "member", "public:visitor"} {
		event := contract.Event{IncomingEvent: contract.IncomingEvent{Type: "assistant_message",
			Data: map[string]any{"forkAnchor": "turn-1", "replay": true}}}
		redactHistoryMetadata([]contract.Event{event}, Viewer{UserID: user}, "owner")
		if _, ok := event.Data["forkAnchor"]; ok != (user == "owner") || event.Data["replay"] != true {
			t.Fatalf("incorrect branch metadata for %s", user)
		}
	}
}
