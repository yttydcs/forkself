package app

import (
	"fmt"
	"strings"
	"testing"

	"github.com/yttydcs/forkself/controller/internal/control/sessions"
)

func TestSessionPersonalMemoryBoundary(t *testing.T) {
	personal := sessions.Session{OwnerID: "owner"}
	for _, tc := range []struct {
		source  sessions.Session
		user    string
		visible bool
	}{
		{personal, "owner", true},
		{personal, "other", false},
		{sessions.Session{OwnerID: "owner", ProjectID: "project_x"}, "owner", false},
		{sessions.Session{OwnerID: "owner", Details: sessions.Details{CaseExecution: &sessions.CaseExecution{}}}, "owner", false},
		{sessions.Session{OwnerID: "owner", Details: sessions.Details{ResidentScope: "system"}}, "owner", false},
	} {
		if got := sessionMemoryToken(tc.source, tc.user).Token.IncludeGlobal; got != tc.visible {
			t.Errorf("access for %q in %q: got %v", tc.user, tc.source.ProjectID, got)
		}
	}
}

func TestRuntimeMemorySpaces(t *testing.T) {
	app, owner, node, base, token, project, open := setupWorkProject(t)
	const (
		memory = "/api/v1/memory"
		items  = memory + "/items"
		roles  = "/api/v1/resident-agents"
		global = `{"scope":"global","title":"Personal","summary":"Personal hint","content":"private knowledge"}`
	)
	key := 0
	nextKey := func() string { key++; return fmt.Sprintf("5fed0405-1349-4744-b999-%012d", key) }
	post := func(path, body, secret string, want int) map[string]any {
		t.Helper()
		_, resp := node.request("POST", path, body, secret, nextKey(), want)
		return resp
	}
	createLibrary := func(name string) string {
		t.Helper()
		return owner.account(memory+"/libraries", fmt.Sprintf(`{"name":%q}`, name), 201)["library"].(map[string]any)["id"].(string)
	}
	shared, personalLibrary := createLibrary("Shared handbook"), createLibrary("Private notebook")
	libraryEntry := func(id string) string {
		return fmt.Sprintf(`{"scope":"library","libraryId":%q,"title":"Details","summary":"Library hint","content":"only for allowed readers"}`, id)
	}
	personalID := owner.account(items, global, 201)["item"].(map[string]any)["id"].(string)
	privateID := owner.account(items, libraryEntry(personalLibrary), 201)["item"].(map[string]any)["id"].(string)
	sharedID := owner.account(items, libraryEntry(shared), 201)["item"].(map[string]any)["id"].(string)
	patch := func(path, body string, want int) { t.Helper(); owner.request("PATCH", path, body, "", nextKey(), want) }
	route := "/api/v1/projects/" + project
	patch(route, fmt.Sprintf(`{"memoryLibraryIds":[%q]}`, shared), 200)
	patch(route, fmt.Sprintf(`{"memoryLibraryWriteIds":[%q]}`, personalLibrary), 400)
	member := &client{testing: t, url: owner.url}
	invitation := owner.account(route+"/invitations", `{"role":"admin","permanent":true}`, 201)
	member.signIn("register", "memory-admin@example.test", invitation["inviteToken"].(string))
	foreign := member.account(memory+"/libraries", `{"name":"Foreign notebook"}`, 201)["library"].(map[string]any)["id"].(string)
	patch(route, fmt.Sprintf(`{"memoryLibraryIds":[%q]}`, foreign), 403)
	owner.account("/api/v1/projects", fmt.Sprintf(`{"name":"Denied","memoryLibraryIds":[%q]}`, foreign), 403)
	member.request("PATCH", route, fmt.Sprintf(`{"memoryLibraryWriteIds":[%q]}`, shared), "", nextKey(), 403)

	projectSession, projectToken := open("Project")
	node.request("GET", items+"/"+personalID, "", projectToken, "", 404)
	node.request("GET", items+"/"+privateID, "", projectToken, "", 404)
	node.request("GET", items+"/"+sharedID, "", projectToken, "", 200)
	_, libs := node.request("GET", memory+"/libraries", "", projectToken, "", 200)
	if got := libs["libraries"].([]any); len(got) != 1 || got[0].(map[string]any)["id"] != shared {
		t.Fatalf("unexpected libraries: %v", got)
	}
	owner.account("/api/v1/sessions/"+projectSession+"/messages", fmt.Sprintf(`{"text":"Hidden","references":[{"kind":"memory","id":%q}]}`, personalID), 404)
	result := post(memory+"/search", fmt.Sprintf(`{"query":"private","includeGlobal":true,"projectId":%q}`, project), projectToken, 200)
	if len(result["hits"].([]any)) != 0 {
		t.Fatalf("personal result leaked to project: %v", result)
	}
	owner.account(items, fmt.Sprintf(`{"scope":"project","projectId":%q,"title":"Handbook","summary":"Definitions","content":"See [[%s]] and [[%s]]"}`, project, personalID, sharedID), 201)
	query := fmt.Sprintf(`{"query":"Handbook","projectId":%q,"includeGlobal":false,"expandLinks":1}`, project)
	for _, result := range []map[string]any{owner.account(memory+"/search", query, 200), post(memory+"/search", query, projectToken, 200)} {
		hits := result["hits"].([]any)
		if len(hits) != 1 || hits[0].(map[string]any)["item"].(map[string]any)["linkCount"] != float64(1) {
			t.Fatalf("unexpected project link count: %v", hits)
		}
		if links := result["related"].([]any); len(links) != 1 || !strings.Contains(fmt.Sprint(links), sharedID) {
			t.Fatalf("project search must expand links only to shared scopes: %v", links)
		}
	}
	post(items, global, projectToken, 403)
	post(items, libraryEntry(shared), projectToken, 403)
	patch(route, fmt.Sprintf(`{"memoryLibraryWriteIds":[%q]}`, shared), 200)
	post(items, libraryEntry(shared), projectToken, 201)
	patch(route, `{"memoryLibraryIds":[]}`, 200)
	node.request("GET", items+"/"+sharedID, "", projectToken, "", 404)
	patch(route, fmt.Sprintf(`{"memoryLibraryIds":[%q]}`, shared), 200)
	post(items, libraryEntry(shared), projectToken, 403)

	reviewerID, reviewerToken := open("Reviewer")
	owner.account(roles, fmt.Sprintf(`{"scope":"project","projectId":%q,"name":"Reviewer","bindSessionId":%q,"memoryLibraryBindings":[{"libraryId":%q,"mode":"write"}]}`, project, reviewerID, personalLibrary), 201)
	_, scopes := node.request("GET", memory+"/scopes", "", reviewerToken, "", 200)
	if got := scopes["scopes"].([]any); len(got) != 3 || !strings.Contains(fmt.Sprint(got), personalLibrary) || strings.Contains(fmt.Sprint(got), "scope:global") {
		t.Fatalf("wrong project role scopes: %v", got)
	}
	post(items, libraryEntry(personalLibrary), reviewerToken, 201)
	node.request("GET", items+"/"+personalID, "", reviewerToken, "", 404)
	node.request("GET", items+"/"+privateID, "", projectToken, "", 404)
	post(items, libraryEntry(personalLibrary), projectToken, 403)

	machine := strings.TrimPrefix(base, "/api/v1/machines/")
	id := owner.account("/api/v1/sessions", fmt.Sprintf(`{"machineId":%q,"harnessId":"codex","cwd":"/workspace","title":"My assistant"}`, machine), 201)["id"].(string)
	cmd := waitNodeCommand(t, node, base, token, "open")
	node.request("POST", base+"/commands/"+cmd["id"].(string)+"/result", `{"ok":true}`, token, "", 200)
	personalToken := cmd["payload"].(map[string]any)["sessionToken"].(string)
	node.request("GET", items+"/"+personalID, "", personalToken, "", 200)
	node.request("GET", items+"/"+privateID, "", personalToken, "", 404)
	post(items, global, personalToken, 403)
	managed := owner.account(roles, fmt.Sprintf(`{"scope":"personal","name":"My assistant","roleKind":"router","bindSessionId":%q,"personalMemoryWrite":true,"memoryLibraryBindings":[{"libraryId":%q,"mode":"read"}]}`, id, personalLibrary), 201)
	rid := managed["agent"].(map[string]any)["id"].(string)
	patch(roles+"/"+rid, fmt.Sprintf(`{"memoryLibraryBindings":[{"libraryId":%q,"mode":"read"}]}`, foreign), 403)
	node.request("GET", items+"/"+privateID, "", personalToken, "", 200)
	node.request("GET", items+"/"+privateID, "", projectToken, "", 404)
	post(items, global, personalToken, 201)
	post(items, libraryEntry(personalLibrary), personalToken, 403)
	patch(roles+"/"+rid, fmt.Sprintf(`{"personalMemoryWrite":false,"memoryLibraryBindings":[{"libraryId":%q,"mode":"write"}]}`, personalLibrary), 200)
	post(items, global, personalToken, 403)
	post(items, libraryEntry(personalLibrary), personalToken, 201)
	patch(roles+"/"+rid, `{"enabled":false}`, 200)
	node.request("GET", items+"/"+privateID, "", personalToken, "", 404)
	patch(roles+"/"+rid, `{"enabled":true,"memoryLibraryBindings":[]}`, 200)
	node.request("GET", items+"/"+privateID, "", personalToken, "", 404)

	patch(route, fmt.Sprintf(`{"memoryLibraryWriteIds":[%q]}`, shared), 200)
	patch(roles+"/"+rid, fmt.Sprintf(`{"memoryLibraryBindings":[{"libraryId":%q,"mode":"read"},{"libraryId":%q,"mode":"read"}]}`, shared, personalLibrary), 200)
	owner.account(memory+"/libraries/"+shared+"/delete", "{}", 200)
	_, detail := owner.request("GET", route, "", "", "", 200)
	if strings.Contains(fmt.Sprint(detail["project"]), shared) {
		t.Fatalf("project retained deleted library: %v", detail["project"])
	}
	resident, err := app.control.Sessions.Resident(t.Context(), rid)
	if err != nil || len(resident.Details.MemoryLibraryBindings) != 1 || resident.Details.MemoryLibraryBindings[0].LibraryID != personalLibrary {
		t.Fatalf("wrong bindings after deletion: %v %v", resident.Details.MemoryLibraryBindings, err)
	}
}
