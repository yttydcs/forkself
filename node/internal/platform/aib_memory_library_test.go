package platform

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestAIBMemoryScopes(t *testing.T) {
	t.Setenv("FORKSELF_SESSION_TOKEN", "asess_"+strings.Repeat("a", 32))
	t.Setenv("FORKSELF_PROJECT_ID", "project_default")
	requests := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests++
		if r.Method != "GET" || r.URL.RequestURI() != "/api/v1/memory/scopes" {
			t.Errorf("unexpected request: %s %s", r.Method, r.URL)
		}
		w.Header().Set("Content-Type", "application/json")
		io.WriteString(w, `{"scopes":[{"scope":"library","libraryId":"memlib_hidden","canWrite":false}]}`)
	}))
	defer server.Close()
	t.Setenv("FORKSELF_RUNTIME_ENDPOINT", server.URL)
	var out bytes.Buffer
	if err := RunAIB(t.Context(), []string{"memory", "scopes"}, strings.NewReader(""), &out); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(out.String(), "memlib_hidden") || !strings.Contains(out.String(), "canWrite") {
		t.Fatalf("library ID or access missing: %s", out.String())
	}
	if err := RunAIB(t.Context(), []string{"memory", "scopes", "--project", "another"}, strings.NewReader(""), io.Discard); err == nil || requests != 1 {
		t.Fatal("scopes should only describe the active identity")
	}
}

func TestAIBMemoryLibrarySelection(t *testing.T) {
	t.Setenv("FORKSELF_SESSION_TOKEN", "asess_"+strings.Repeat("a", 32))
	t.Setenv("FORKSELF_PROJECT_ID", "project_default")
	var requests int
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests++
		if r.Method == "GET" {
			if r.URL.Path != "/api/v1/memory/index" || r.URL.Query().Get("libraryId") != "memlib_shared" || r.URL.Query().Get("projectId") != "" || r.URL.Query().Get("includeGlobal") != "false" {
				t.Error(r.URL)
			}
		} else {
			var body map[string]any
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				t.Error(err)
			}
			if body["libraryId"] != "memlib_shared" || body["projectId"] != "" {
				t.Error(body)
			}
			if r.URL.Path == "/api/v1/memory/search" {
				if body["includeGlobal"] != false || body["query"] != "shared" {
					t.Error(body)
				}
			} else if body["scope"] != "library" || body["content"] != "shared body" {
				t.Error(body)
			}
		}
		w.Header().Set("Content-Type", "application/json")
		io.WriteString(w, `{"ok":true}`)
	}))
	defer server.Close()
	t.Setenv("FORKSELF_RUNTIME_ENDPOINT", server.URL)
	for _, args := range [][]string{
		{"memory", "index", "--library", "memlib_shared"},
		{"memory", "search", "--library", "memlib_shared", "--query", "shared"},
		{"memory", "save", "--library", "memlib_shared", "--title", "Shared", "--summary", "Hint", "--content-file", "-"},
		{"memory", "save", "--library", "memlib_shared", "--title", "Shared", "--summary", "Hint", "--content-file", "-", "--id", "mem_existing", "--expected-version", "2"},
	} {
		if err := RunAIB(context.Background(), args, strings.NewReader("shared body"), io.Discard); err != nil {
			t.Fatal(args, err)
		}
	}
	if requests != 4 {
		t.Fatal(requests)
	}
	for _, args := range [][]string{
		{"memory", "index", "--library", "../private"},
		{"memory", "index", "--library", "project_x"},
		{"memory", "index", "--library", "memlib_shared", "--project", "project_x"},
		{"memory", "search", "--library", "memlib_shared", "--global", "--query", "shared"},
	} {
		if err := RunAIB(context.Background(), args, strings.NewReader(""), io.Discard); err == nil {
			t.Fatal("accepted conflicting or invalid target", args)
		}
	}
	if requests != 4 {
		t.Fatal("invalid library arguments sent a request")
	}
}

func TestAIBMemoryDefaultRequestsPreserveLegacyPayloads(t *testing.T) {
	t.Setenv("FORKSELF_SESSION_TOKEN", "asess_"+strings.Repeat("a", 32))
	t.Setenv("FORKSELF_PROJECT_ID", "project_default")
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body map[string]any
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Error(err)
		}
		if _, exists := body["libraryId"]; exists {
			t.Error("default commands changed the legacy wire format", body)
		}
		if body["projectId"] != "project_default" {
			t.Error(body)
		}
		w.Header().Set("Content-Type", "application/json")
		io.WriteString(w, `{"ok":true}`)
	}))
	defer server.Close()
	t.Setenv("FORKSELF_RUNTIME_ENDPOINT", server.URL)
	for _, args := range [][]string{
		{"memory", "search", "--query", "legacy"},
		{"memory", "save", "--title", "Legacy", "--summary", "Hint", "--content-file", "-"},
	} {
		if err := RunAIB(context.Background(), args, strings.NewReader("legacy body"), io.Discard); err != nil {
			t.Fatal(err)
		}
	}
}
