package platform

import (
	"bytes"
	"io"
	"net/http"
	"strings"
	"testing"
)

func TestAIBProjectRequests(t *testing.T) {
	const id = "prq_0123456789abcdef0123456789abcdef"
	const proj = "project_0123456789abcdef0123456789abcdef"
	for _, tc := range []struct {
		name         string
		args         []string
		stdin        string
		method       string
		route, body  string
	}{
		{"list", []string{"list", "--query", "A B"}, "", "GET", "my/projects?query=A+B", ""},
		{"send", []string{"send", "project_one", "--message", " Find openings. "}, "", "POST", "project-requests", `{"message":"Find openings.","projectId":"project_one"}`},
		{"reply", []string{"reply", id, "--message", "Done."}, "", "POST", "project-requests/" + id + "/reply", `{"message":"Done."}`},
		{"machines", []string{"machines"}, "", "GET", "projects/machines", ""},
		{"probe", []string{"probe", "--machine", "DEV-BOX", "--cwd", `D:\project\forkself`}, "", "POST", "projects/probe", `{"cwd":"D:\\project\\forkself","machine":"DEV-BOX"}`},
		{"create-attached", []string{"create", "--name", "ForkSelf", "--machine", "DEV-BOX", "--cwd", `D:\project\forkself`, "--remote", "https://github.com/yttydcs/forkself.git", "--branch", "main"}, "", "POST", "projects", `{"initialLocations":[{"cwd":"D:\\project\\forkself","machineId":"DEV-BOX","mode":"attached"}],"name":"ForkSelf","repoManifest":{"defaultBranch":"main","primaryRemoteUrl":"https://github.com/yttydcs/forkself.git"}}`},
		{"create-managed", []string{"create", "--name", "Skills", "--machine", "DEV-BOX", "--remote", "https://github.com/yttydcs/forkself-skills.git"}, "", "POST", "projects", `{"initialLocations":[{"machineId":"DEV-BOX","mode":"managed"}],"name":"Skills","repoManifest":{"primaryRemoteUrl":"https://github.com/yttydcs/forkself-skills.git"}}`},
		{"create-file", []string{"create", "--file", "-"}, `{"name":"FromFile"}`, "POST", "projects", `{"name":"FromFile"}`},
		{"add-location", []string{"add-location", proj, "--machine", "DEV-BOX", "--cwd", "/srv/repo", "--name", "Main"}, "", "POST", "projects/" + proj + "/locations", `{"cwd":"/srv/repo","machineId":"DEV-BOX","mode":"attached","name":"Main"}`},
		{"set-repo", []string{"set-repo", proj, "--remote", "https://github.com/org/repo.git", "--branch", "main", "--description", "Core"}, "", "PATCH", "projects/" + proj + "/repo", `{"description":"Core","repoManifest":{"defaultBranch":"main","primaryRemoteUrl":"https://github.com/org/repo.git"}}`},
		{"clear-repo", []string{"set-repo", proj, "--clear-repo"}, "", "PATCH", "projects/" + proj + "/repo", `{"clearRepo":true}`},
		{"delete", []string{"delete", proj, "--confirm-name", "ForkSelf"}, "", "POST", "projects/" + proj + "/delete", `{"confirmName":"ForkSelf"}`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			caseTestServer(t, func(w http.ResponseWriter, r *http.Request) {
				raw, err := io.ReadAll(r.Body)
				if err != nil || r.URL.RequestURI() != "/api/v1/runtime/"+tc.route || r.Method != tc.method || string(raw) != tc.body || tc.method != "GET" && r.Header.Get("Idempotency-Key") == "" {
					t.Fatalf("bad request %s %s %s", r.Method, r.URL.RequestURI(), raw)
				}
				io.WriteString(w, `{"delivery":"queued"}`)
			})
			var buf bytes.Buffer
			if err := RunAIB(t.Context(), append([]string{"project"}, tc.args...), strings.NewReader(tc.stdin), &buf); err != nil || !strings.Contains(buf.String(), "queued") {
				t.Fatalf("result %q: %v", buf.String(), err)
			}
		})
	}
	for _, args := range [][]string{
		{"send", "session_x", "--message", "123"},
		{"send", "project_x"},
		{"reply", "../other", "--message", "hey"},
		{"probe"},
		{"create"},
		{"create", "--name", "X", "--cwd", "/srv/repo"},
		{"create", "--name", "X", "--machine", "DEV-BOX", "--mode", "attached"},
		{"create", "--name", "X", "--machine", "DEV-BOX"},
		{"add-location", "bad_id", "--machine", "DEV-BOX", "--cwd", "/srv/repo"},
		{"add-location", proj, "--mode", "attached"},
		{"set-repo", proj},
		{"set-repo", proj, "--clear-repo", "--remote", "https://example.test/r.git"},
		{"delete", proj},
		{"delete", "bad_id", "--confirm-name", "ForkSelf"},
	} {
		if RunAIB(t.Context(), append([]string{"project"}, args...), nil, io.Discard) == nil {
			t.Fatalf("accepted %v", args)
		}
	}
}
