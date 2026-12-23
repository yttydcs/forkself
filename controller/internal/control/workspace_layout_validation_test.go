package control

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"
)

func TestWorkspaceLayoutResources(t *testing.T) {
	wrap := func(resource string) []byte {
		return fmt.Appendf(nil, `{"revision":1,"tabs":[{"id":"%032x","focusedPaneId":"%032x","root":{"type":"pane","id":"%032x","resource":%s}}]}`, 1, 2, 2, resource)
	}
	for _, resource := range []string{
		`{"kind":"new","projectId":"p","machineId":"m","workspaceId":"w","harnessId":"pi","modelId":"vendor/model:latest","cwd":"D:\\工作","resumeSessionId":"work/native:1","requireModelReview":true,"resumeTitle":"继续"}`,
		`{"kind":"work-overview"}`,
		`{"kind":"work-usage"}`,
		`{"kind":"session","sessionId":"s"}`,
		`{"kind":"attachment","sessionId":"session_abc","assetId":"asset-123"}`,
		`{"kind":"terminal","sessionId":"s"}`,
		`{"kind":"kubernetes-logs","sessionId":"s"}`,
		`{"kind":"kubernetes","deviceId":"d","namespace":"ns","target":{"kind":"Deployment","namespace":"ns","name":"svc","uid":"u","resourceVersion":"3"}}`,
		`{"kind":"case","caseId":"c","projectId":"p","title":"发布"}`,
		`{"kind":"project","projectId":"p"}`,
		`{"kind":"script-run","runId":"r"}`,
		`{"kind":"table","tableId":"t","title":"表"}`,
		`{"kind":"memory","memoryId":"m"}`,
		`{"kind":"machines"}`,
		`{"kind":"machine","machineId":"d","section":"sessions","projectId":"p","harnessId":"codex","modelId":"m","cwd":"/tmp"}`,
	} {
		if _, err := parseLayoutPatch(wrap(resource)); err != nil {
			t.Errorf("%s: %v", resource, err)
		}
	}
	for _, resource := range []string{
		`null`, `{}`, `{"kind":"new","draft":"private"}`, `{"kind":"new","kind":"new"}`,
		`{"kind":"new","requireModelReview":"true"}`, `{"kind":"new","cwd":null}`,
		`{"kind":"work-overview","projectId":"p"}`, `{"kind":"table","tableId":".."}`,
		`{"kind":"work-usage","projectId":"p"}`, `{"kind":"work-usage","title":"统计"}`,
		`{"kind":"attachment","sessionId":"s"}`, `{"kind":"attachment","assetId":"a"}`,
		`{"kind":"attachment","sessionId":"s","assetId":"../a"}`, `{"kind":"attachment","sessionId":".","assetId":"a"}`,
		`{"kind":"attachment","sessionId":"s","assetId":"a","url":"blob:private"}`,
		`{"kind":"attachment","sessionId":"s","assetId":"a","viewToken":"secret"}`,
		`{"kind":"attachment","sessionId":"s","assetId":"a","title":"report"}`,
		`{"kind":"case","caseId":"c","title":"\n"}`, `{"kind":"terminal","sessionId":"s","token":"secret"}`,
		`{"kind":"kubernetes","deviceId":"d","target":{"kind":"Pod","namespace":"ns","name":"pod","uid":"u","password":"secret"}}`,
		`{"kind":"kubernetes","deviceId":"d","target":{"kind":"Pod","name":"svc"}}`,
		`{"kind":"kubernetes","deviceId":"d","namespace":"other","target":{"kind":"Pod","namespace":"ns","name":"svc","uid":"u"}}`,
		`{"kind":"machine","machineId":"m","section":"invalid"}`, `{"kind":"session","sessionId":"../s"}`,
		`{"kind":"session"}`, `{"kind":"anything"}`, `{"kind":"new","cwd":"` + strings.Repeat("a", 4097) + `"}`,
	} {
		if _, err := parseLayoutPatch(wrap(resource)); err == nil {
			t.Errorf("accepted invalid resource %.80s", resource)
		}
	}
}

func TestWorkspaceLayoutTabLock(t *testing.T) {
	id := strings.Repeat("a", 32)
	patch := func(fields string) (layoutPatch, error) {
		return parseLayoutPatch(fmt.Appendf(nil, `{"revision":1,"tabs":[{"id":%q,"root":null,"focusedPaneId":null%s}]}`, id, fields))
	}
	for fields, want := range map[string]any{``: nil, `,"locked":true`: true, `,"locked":false`: false} {
		p, err := patch(fields)
		if err != nil || p.tabs[id] == nil {
			t.Fatalf("failed to parse %s: %v", fields, err)
		}
		var tab map[string]any
		if err := json.Unmarshal([]byte(p.tabs[id].content), &tab); err != nil {
			t.Fatal(err)
		}
		if got, present := tab["locked"]; present != (want != nil) || got != want {
			t.Errorf("failed to preserve %s in %s", fields, p.tabs[id].content)
		}
	}
	for _, fields := range []string{
		`,"locked":null`, `,"locked":"true"`, `,"locked":1`, `,"locked":{}`, `,"locked":[]`,
		`,"locked":true,"locked":false`, `,"Locked":true`, `,"locked":false,"draft":"private"`,
	} {
		if _, err := patch(fields); err == nil {
			t.Errorf("accepted invalid lock %s", fields)
		}
	}
}

func TestWorkspaceLayoutShape(t *testing.T) {
	pane := func(n int) string {
		return fmt.Sprintf(`{"type":"pane","id":"%032x","resource":{"kind":"new"}}`, n)
	}
	root := pane(1)
	for i := 2; i <= 101; i++ {
		root = fmt.Sprintf(`{"type":"split","id":"%032x","direction":"vertical","ratio":0.5,"first":%s,"second":%s}`, 1000+i, root, pane(i))
		if i < 100 {
			continue
		}
		patch := fmt.Sprintf(`{"revision":0,"tabs":[{"id":"%032x","root":%s,"focusedPaneId":"%032x"}]}`, 0, root, 1)
		_, err := parseLayoutPatch([]byte(patch))
		if (i == 100) != (err == nil) {
			t.Fatalf("unexpected result at %d leaves: %v", i, err)
		}
		if i == 100 {
			for _, invalid := range []string{
				strings.Replace(patch, `"ratio":0.5`, `"ratio":0.051,"draft":null`, 1),
				strings.Replace(patch, `"ratio":0.5`, `"ratio":0.99`, 1),
				strings.Replace(patch, pane(3), pane(2), 1),
				strings.Replace(patch, fmt.Sprintf(`"focusedPaneId":"%032x"`, 1), fmt.Sprintf(`"focusedPaneId":"%032x"`, 1100), 1),
				strings.ReplaceAll(patch, `"kind":"new"`, `"kind":"new","cwd":"`+strings.Repeat("a", 3000)+`"`),
			} {
				if _, err := parseLayoutPatch([]byte(invalid)); err == nil {
					t.Fatal("accepted invalid or oversized pane tree")
				}
			}
		}
	}
	for _, raw := range []string{
		`{}`, `null`, `{"revision":0}`, `{"revision":-1,"order":[]}`, `{"revision":0,"tabs":null}`,
		`{"revision":1,"tabs":[],"draft":"secret"}`, `{"revision":1,"activeTabId":"tab"}`,
		`{"revision":1,"tabs":[]}{}`, `{"revision":1,"order":[` + strings.Repeat(`"a",`, 1000) + `"b"]}`,
	} {
		if _, err := parseLayoutPatch([]byte(raw)); err == nil {
			t.Errorf("accepted %.80s", raw)
		}
	}
}
