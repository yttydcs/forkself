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
	for _, tc := range []struct {
		args        []string
		route, body string
	}{
		{[]string{"list", "--query", "A B"}, "my/projects?query=A+B", ""},
		{[]string{"send", "project_one", "--message", " Find openings. "}, "project-requests", `{"message":"Find openings.","projectId":"project_one"}`},
		{[]string{"reply", id, "--message", "Done."}, "project-requests/" + id + "/reply", `{"message":"Done."}`},
	} {
		t.Run(tc.args[0], func(t *testing.T) {
			caseTestServer(t, func(w http.ResponseWriter, r *http.Request) {
				raw, err := io.ReadAll(r.Body)
				if err != nil || r.URL.RequestURI() != "/api/v1/runtime/"+tc.route || string(raw) != tc.body || tc.body != "" && (r.Method != "POST" || r.Header.Get("Idempotency-Key") == "") {
					t.Fatalf("bad request %s %s", r.URL.RequestURI(), raw)
				}
				io.WriteString(w, `{"delivery":"queued"}`)
			})
			var buf bytes.Buffer
			if err := RunAIB(t.Context(), append([]string{"project"}, tc.args...), nil, &buf); err != nil || !strings.Contains(buf.String(), "queued") {
				t.Fatalf("result %q: %v", buf.String(), err)
			}
		})
	}
	for _, args := range [][]string{{"send", "session_x", "--message", "123"}, {"send", "project_x"}, {"reply", "../other", "--message", "hey"}} {
		if RunAIB(t.Context(), append([]string{"project"}, args...), nil, io.Discard) == nil {
			t.Fatalf("accepted %v", args)
		}
	}
}
