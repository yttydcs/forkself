package platform

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
	"unicode/utf8"
)

func TestAutoDeliveryReplyBoundaries(t *testing.T) {
	start := time.Now()
	reply := replyFiles{since: start}
	observe := func(id, kind, text string) {
		reply.observe(Event{EventID: id, Type: kind, Text: text})
	}
	for _, kind := range []string{"tool_call", "tool_result", "permission_request", "error", "user_message"} {
		observe("draft", "assistant_delta", "[draft](private.md)")
		observe("boundary", kind, "")
		if reply.firstEvent != "" || len(reply.text) != 0 || !reply.since.Equal(start) {
			t.Fatalf("%s did not discard the draft and retain the original turn start", kind)
		}
	}
	observe("a", "assistant_delta", "[report](")
	observe("metadata", "token_usage", "")
	observe("b", "assistant_delta", "report.md)")
	if reply.firstEvent != "a" || string(reply.text) != "[report](report.md)" {
		t.Fatalf("stream not assembled: %+v", reply)
	}
	observe("c", "assistant_message", "final")
	observe("d", "assistant_message", "replacement")
	if reply.firstEvent != "d" || string(reply.text) != "replacement" {
		t.Fatalf("complete messages were concatenated: %+v", reply)
	}
	observe("e", "assistant_delta", strings.Repeat("x", maxReplyBytes-1))
	observe("f", "assistant_delta", "x")
	if reply.firstEvent != "e" || reply.overflow || len(reply.text) != maxReplyBytes {
		t.Fatal("reply exactly at the byte limit was discarded")
	}
	observe("g", "assistant_delta", "图")
	observe("h", "assistant_delta", "[truncated](tail.md)")
	if !reply.overflow || len(reply.text) > maxReplyBytes {
		t.Fatal("overlong stream was allowed to resume collecting links")
	}
	observe("i", "tool_call", "")
	observe("j", "assistant_message", "new answer")
	if reply.overflow || reply.firstEvent != "j" || string(reply.text) != "new answer" {
		t.Fatal("oversized draft blocked the final reply")
	}
}

func TestAutoDeliveryReplyDestinations(t *testing.T) {
	body := strings.Join([]string{
		"路径不是链接 report.md",
		"",
		"> [引用](quoted.md)",
		"",
		"~~~markdown", "![示例](example.png)", "~~~",
		"",
		"    [缩进](indent.md)",
		"",
		"示例 `[非交付](example.md)` 和 \\[转义](escaped.md)",
		"",
		"[远程](https://example.org/photo.png) [跳转](#heading) [代码](main.go) [越界](../other.md)",
		"",
		"[报告](<发布 结果.md#L160-L217> \"查看报告\")",
		"[同一文件](./发布%20结果.md#L10)",
		"![图表][chart]",
		"[压缩包](package\\(1\\).zip)",
		"",
		"[chart]: output/图%20表.PNG",
		"[unused]: other.md",
	}, "\n")
	links, overflow := replyDestinations([]byte(body))
	want := []string{"发布 结果.md", "output/图%20表.PNG", "package(1).zip"}
	if overflow || !slices.Equal(links, want) {
		t.Fatalf("got %q (overflow %t), want %q", links, overflow, want)
	}
	var many strings.Builder
	for i := range maxDeliveryLinks {
		fmt.Fprintf(&many, "[link](%d.pdf) [same](./%d.pdf#p1)\n", i, i)
	}
	if got, overflow := replyDestinations([]byte(many.String())); overflow || len(got) != maxDeliveryLinks {
		t.Fatal("duplicate links counted towards the file limit")
	}
	many.WriteString("[extra](extra.pdf)")
	if got, overflow := replyDestinations([]byte(many.String())); !overflow || len(got) != maxDeliveryLinks || got[0] != "0.pdf" || got[len(got)-1] != fmt.Sprintf("%d.pdf", maxDeliveryLinks-1) {
		t.Fatalf("unique link limit not enforced in first-appearance order: %q", got)
	}
}

func TestAutoDeliveryLivePrompt(t *testing.T) {
	failed := errors.New("harness failed")
	long := strings.Repeat("x", 100000)
	for _, tc := range []struct {
		name         string
		outcome      error
		reject       bool
		replacement  string
		wantAttempts int
		wantWarnings int
	}{
		{name: "success", wantAttempts: 2},
		{name: "interrupted", outcome: context.Canceled},
		{name: "failed", outcome: failed},
		{name: "controller-rejected", reject: true, wantAttempts: 1, wantWarnings: 1},
		{name: "split-message", replacement: "报告\n" + long + "\n\n[报告](report.md)", wantAttempts: 1},
		{name: "split-code-fence", replacement: "~~~markdown\n" + long + "\n[示例](report.md)\n~~~"},
		{name: "oversize-message", replacement: strings.Repeat("x", maxReplyBytes) + "\n\n[报告](report.md)", wantWarnings: 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			const path = "/machines/machine-batch/sessions/actor/events"
			const first = "完成\n\n[报"
			type delivery struct {
				Name    string `json:"name"`
				Content []byte `json:"contentBase64"`
				Source  string `json:"sourceEventId"`
			}
			var events []Event
			var uploads []delivery
			var store *Store
			peer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				switch req.URL.Path {
				case "/api/v1" + path:
					var batch struct{ Events []Event }
					if err := json.NewDecoder(req.Body).Decode(&batch); err != nil {
						t.Error(err)
					}
					events = append(events, batch.Events...)
					fmt.Fprint(w, `{"ok":true}`)
				case "/api/v1/runtime/files/deliver":
					if store.hasPendingDelivery(path) {
						t.Error("upload overtook unacknowledged assistant events")
					}
					if req.Method != "POST" || req.Header.Get("Authorization") != "Bearer turn-token" || req.Header.Get("Idempotency-Key") == "" {
						t.Error("missing session identity or idempotency key")
					}
					var d delivery
					if err := json.NewDecoder(req.Body).Decode(&d); err != nil {
						t.Error(err)
					}
					uploads = append(uploads, d)
					if tc.reject {
						w.WriteHeader(http.StatusForbidden)
						fmt.Fprint(w, `{"error":{"message":"controller-private-reason"}}`)
						return
					}
					fmt.Fprintf(w, `{"attachment":{"assetId":"asset-%d","name":%q,"mediaType":"application/octet-stream","size":%d}}`, len(uploads), d.Name, len(d.Content))
				default:
					t.Errorf("unexpected API path %s", req.URL.Path)
					http.NotFound(w, req)
				}
			}))
			defer peer.Close()
			store = batchStore(t, peer.URL)
			ctx, cancel := context.WithTimeout(t.Context(), 8*time.Second)
			defer cancel()
			cwd, err := filepath.EvalSymlinks(t.TempDir())
			if err != nil {
				t.Fatal(err)
			}
			h := &endingHarness{result: make(chan error, 1), native: tc.outcome}
			session := &ownedSession{
				ctx: ctx, adapter: h, ready: true, caps: Capabilities{Interrupt: true}, harnessID: "pi", cwd: cwd,
				deliveryCredentials: aibCredentials{Endpoint: peer.URL, Token: "turn-token"},
			}
			r := &Runtime{ctx: ctx, store: store, client: NewClient(peer.URL, store), sessions: map[string]*ownedSession{"actor": session}, fatal: make(chan error, 1)}
			future, err := r.beginPrompt(Command{ID: "turn", Type: "message", SessionID: "actor", Payload: map[string]any{"text": "show me the report"}})
			if err != nil {
				t.Fatal(err)
			}
			const png = "\x89PNG\r\n\x1a\n\x00\xff"
			for name, content := range map[string]string{"draft.md": "not for delivery", "report.md": "# Report", "chart.png": png} {
				file := autoDeliveryFixture(t, cwd, name, content)
				// Filesystem timestamps can lag a just-started turn by one clock tick.
				now := time.Now()
				if err := os.Chtimes(file, now, now); err != nil {
					t.Fatal(err)
				}
			}
			for _, e := range []Event{
				{Type: "assistant_message", Text: "[草稿](draft.md)"},
				{Type: "tool_call", Text: "[内部](draft.md)"},
				{Type: "tool_result"},
				{Type: "assistant_delta", Text: first},
				{Type: "assistant_delta", Text: "告](report.md#L1-L6)\n\n![图表](chart.png)\n[再看](./report.md)"},
			} {
				if err := r.emit("actor", e.Type, e.Text, e.Data); err != nil {
					t.Fatal(err)
				}
			}
			if tc.replacement != "" {
				if err := r.emit("actor", "assistant_message", tc.replacement, nil); err != nil {
					t.Fatal(err)
				}
			}
			if tc.outcome == context.Canceled {
				if err := r.execute(Command{ID: "stop", Type: "interrupt", SessionID: "actor"}); err != nil {
					t.Fatal(err)
				}
			} else {
				h.result <- tc.outcome
			}
			if tc.wantAttempts != 0 {
				select {
				case err := <-future:
					t.Fatalf("turn completed with reply still in the outbox: %v", err)
				case <-time.After(150 * time.Millisecond):
				}
			}
			flush := func() {
				t.Helper()
				for {
					sent, err := r.client.FlushOne(ctx)
					if err != nil {
						t.Fatal(err)
					}
					if !sent {
						return
					}
				}
			}
			flush()
			select {
			case got := <-future:
				if !errors.Is(got, tc.outcome) {
					t.Fatalf("turn returned %v, want %v", got, tc.outcome)
				}
			case <-ctx.Done():
				t.Fatal("delivery blocked the turn after the outbox was acknowledged")
			}
			flush()
			peer.Close()
			var source string
			var warnings int
			var wire strings.Builder
			for _, e := range events {
				if e.Type == "assistant_delta" && e.Text == first {
					source = e.EventID
				}
				if tc.replacement != "" && source != "" && e.Type == "assistant_message" {
					if wire.Len() == 0 {
						source = e.EventID
					} else if e.EventID == source {
						t.Fatal("split message chunks reused the source ID")
					}
					if utf8.RuneCountInString(e.Text) > 100000 {
						t.Fatal("wire event exceeded the per-event character limit")
					}
					wire.WriteString(e.Text)
				}
				if e.Type == "notice" && stringValue(e.Data, "kind") == "file_delivery_incomplete" {
					warnings++
					if strings.Contains(e.Text, "controller-private-reason") || strings.Contains(e.Text, cwd) {
						t.Fatal("private details leaked into the notice")
					}
				}
			}
			if wire.String() != tc.replacement {
				t.Fatal("wire chunks lost part of the final response")
			}
			if source == "" || len(uploads) != tc.wantAttempts {
				t.Fatalf("source=%q, upload attempts=%d, want %d", source, len(uploads), tc.wantAttempts)
			}
			want := []delivery{{"report.md", []byte("# Report"), source}, {"chart.png", []byte(png), source}}
			for i, d := range uploads {
				if d.Name != want[i].Name || !slices.Equal(d.Content, want[i].Content) || d.Source != source {
					t.Fatalf("wrong upload %d: %+v", i, d)
				}
			}
			if warnings != tc.wantWarnings {
				t.Fatalf("delivery warning count=%d, want %d", warnings, tc.wantWarnings)
			}
			last := events[len(events)-1]
			if last.Type != "status" || stringValue(last.Data, "status") != "idle" || boolValue(last.Data, "turnFailed") != (tc.outcome == failed) || boolValue(last.Data, "turnInterrupted") != (tc.outcome == context.Canceled) {
				t.Fatalf("delivery changed the terminal outcome: %+v", last)
			}
		})
	}
}
