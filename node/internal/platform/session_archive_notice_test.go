package platform

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestArchiveFailureNoticeAcrossTurnAndIdleReclaim(t *testing.T) {
	r, open := reclaimRuntime(t, 1)
	id := open.SessionID
	s := addReclaimSession(t, r, id, time.Now())
	s.persistArchive, s.cwd, s.adapter = true, r.cfg.Roots[0], &steeringAdapter{}
	r.cfg.IdleSessionTimeoutSeconds = 1
	file := filepath.Join(s.cwd, "private-name.txt")
	if err := os.WriteFile(file, nil, 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Truncate(file, (16<<20)+1); err != nil {
		t.Fatal(err)
	}
	if err := r.prompt(Command{Type: "message", SessionID: id, Payload: map[string]any{"text": "done"}}); err != nil {
		t.Fatal(err)
	}
	notices := sessionEventsOfType(t, r, id, "notice")
	if len(notices) != 1 || stringValue(notices[0].Data, "kind") != "platform_archive_failed" {
		t.Fatalf("missing archive notice after turn: %+v", notices)
	}
	for _, want := range []string{"工作区", "16 MiB", "保留", "备份", "整理"} {
		if !strings.Contains(notices[0].Text, want) {
			t.Fatalf("missing %q in %q", want, notices[0].Text)
		}
	}
	for i := range 2 {
		if err := r.reclaimIdleSessions(time.Now().Add(time.Minute + time.Duration(i)*30*time.Second)); !errors.Is(err, errWorkspaceArchiveBudget) {
			t.Fatalf("retry %d lost archive error: %v", i, err)
		}
	}
	if s.closed || r.sessions[id] != s || len(sessionEventsOfType(t, r, id, "notice")) != 1 {
		t.Fatal("idle retry discarded the session or repeated its notice")
	}
	if err := r.execute(Command{Type: "reclaim", SessionID: id, Payload: map[string]any{"allowArchiveFailure": true}}); err != nil {
		t.Fatal(err)
	}
	assertHibernated(t, r, id, s)
	notices = sessionEventsOfType(t, r, id, "notice")
	if len(notices) != 2 || !boolValue(notices[1].Data, "reclaimContinuing") || !strings.Contains(notices[1].Text, "之前的归档") || strings.Contains(notices[1].Text, "已保留") {
		t.Fatalf("missing forced reclaim warning: %+v", notices)
	}
}

func TestArchiveFailureNoticeResetsAndRetries(t *testing.T) {
	r, open := reclaimRuntime(t, 1)
	id := open.SessionID
	s := addReclaimSession(t, r, id, time.Now())
	s.persistArchive, s.cwd = true, r.cfg.Roots[0]
	outbox := r.store.data.Outbox
	r.store.data.Outbox = make([]Outgoing, outboxLimit)
	if err := r.notifyArchiveFailure(id, s, errWorkspaceArchiveBudget, false); err == nil {
		t.Fatal("full outbox did not fail")
	}
	r.store.data.Outbox = outbox
	check := func(cause error, count int) {
		t.Helper()
		if err := r.notifyArchiveFailure(id, s, cause, false); err != nil {
			t.Fatal(err)
		}
		notices := sessionEventsOfType(t, r, id, "notice")
		raw, err := json.Marshal(notices)
		if err != nil || len(notices) != count || strings.Contains(string(raw), "private-name") {
			t.Fatalf("want %d notices without paths, got %s (%v)", count, raw, err)
		}
	}
	check(fmt.Errorf("private-name: %w", errWorkspaceArchiveBudget), 1)
	check(errWorkspaceArchiveBudget, 1)
	check(errors.New("private-name: read failure"), 2)
	check(errors.New("private-name: read failure"), 2)
	check(errWorkspaceArchiveBudget, 3)

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))
	defer server.Close()
	r.client.base = server.URL
	if err := r.persistSessionArchive(id, s); err != nil {
		t.Fatal(err)
	}
	check(errWorkspaceArchiveBudget, 4)
}
