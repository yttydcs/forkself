package platform

import (
	"bytes"
	"crypto/sha256"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
)

func TestSyncSkillArchiveTransport(t *testing.T) {
	pkg := bytes.Repeat([]byte{0x80, 0x00}, (1<<19)+1)
	sum := fmt.Sprintf("%x", sha256.Sum256(pkg))
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "GET" || r.URL.Path != "/api/v1/machines/machine/resource-sync/command_1/archive" || r.Header.Get("Authorization") != "Bearer fixture" {
			http.NotFound(w, r)
			return
		}
		_, _ = w.Write(pkg)
	}))
	defer srv.Close()
	st, err := OpenStore(filepath.Join(t.TempDir(), "state.json"), srv.URL)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	st.data.MachineID = "machine"
	st.data.NodeToken = "fixture"
	c := NewClient(srv.URL, st)
	got, err := c.syncSkillArchive(t.Context(), "command_1", sum)
	if err != nil || !bytes.Equal(got, pkg) {
		t.Fatalf("expected validated archive, got %d bytes, %v", len(got), err)
	}
	for _, test := range [][2]string{{"command_2", sum}, {"command_1", strings.Repeat("0", 64)}, {"../other", sum}} {
		if _, err := c.syncSkillArchive(t.Context(), test[0], test[1]); err == nil {
			t.Fatal("accepted invalid archive request", test[0])
		}
	}
}
