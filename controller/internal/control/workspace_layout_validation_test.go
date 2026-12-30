package control

import (
	"errors"
	"fmt"
	"strings"
	"testing"

	"github.com/yttydcs/forkself/controller/internal/contract"
)

func TestWorkspaceLayoutSidebarValidation(t *testing.T) {
	patch := func(sidebar string) (layoutPatch, error) {
		return parseLayoutPatch([]byte(`{"revision":3,"sidebar":` + sidebar + `}`))
	}
	for _, valid := range []string{
		`{}`, `{"width":220}`, `{"width":420,"collapsed":true}`,
		`{"filters":{"projects":true,"machines":false,"archived":true},"unresolvedExpanded":false,"archivedExpanded":true}`,
		`{"foldedMachines":["machine"],"foldedProjects":["p"],"foldedResidentGroups":["r"],"foldedAgents":["a"],"foldedDevices":["dev"],"expandedClusters":["k"]}`,
		`{"expandedIdleParents":["project:p:session"],"collapsedActiveParents":[["project:p:foo",""],["machine:m:bar","selected"]]}`,
		`{"foldedMachines":["` + strings.Repeat("机", 341) + `x"]}`,
	} {
		if p, err := patch(valid); err != nil || p.sidebar == nil {
			t.Errorf("rejected sidebar %.80s: %v", valid, err)
		}
	}
	const empty = `{"collapsedActiveParents":[],"expandedIdleParents":[]}`
	if p, err := patch(empty); err != nil || p.sidebar == nil || *p.sidebar != empty {
		t.Fatalf("lost empty lists: %v, %v", p.sidebar, err)
	}
	for _, invalid := range []string{
		`null`, `[]`, `"string"`, `{"width":219}`, `{"width":421}`, `{"width":250.1}`, `{"width":"250"}`,
		`{"collapsed":null}`, `{"collapsed":true,"collapsed":false}`, `{"archivedExpanded":1}`,
		`{"draft":"private"}`, `{"viewToken":"private"}`, `{"filters":null}`,
		`{"filters":{"projects":true,"archived":false}}`, `{"filters":{"projects":0,"machines":true,"archived":false}}`,
		`{"filters":{"projects":true,"machines":true,"archived":false,"token":"private"}}`,
		`{"foldedMachines":null}`, `{"expandedClusters":true}`, `{"foldedProjects":["a","a"]}`,
		`{"foldedDevices":[""]}`, `{"expandedIdleParents":["a b"]}`, `{"foldedAgents":["a\t"]}`,
		`{"foldedAgents":["a\u009f"]}`, `{"foldedAgents":["a\u3000"]}`, `{"foldedAgents":["a\ufeff"]}`,
		`{"foldedAgents":["` + strings.Repeat("机", 341) + `xx"]}`,
		`{"collapsedActiveParents":[["",""]]}`, `{"collapsedActiveParents":[["a","b"],["a","c"]]}`,
		`{"collapsedActiveParents":[["a","b","c"]]}`, `{"collapsedActiveParents":[["a"]]}`,
		`{"collapsedActiveParents":[["a",null]]}`, `{"collapsedActiveParents":[["a","b c"]]}`,
	} {
		if _, err := patch(invalid); err == nil {
			t.Errorf("accepted sidebar %.80s", invalid)
		}
	}
	var ids []string
	for i := range 4096 {
		ids = append(ids, fmt.Sprintf(`"%032x"`, i))
	}
	list := strings.Join(ids, ",")
	if _, err := patch(`{"foldedProjects":[` + list + `]}`); err != nil {
		t.Fatal(err)
	}
	if _, err := patch(`{"foldedProjects":[` + list + `,"more"]}`); err == nil {
		t.Fatal("accepted more than 4096 sidebar items")
	}
	if _, err := parseLayoutPatch([]byte(`{"revision":1,"order":[` + list + `]}`)); err == nil {
		t.Fatal("sidebar allowance also raised the tab limit")
	}
	for i := range ids {
		ids[i] = fmt.Sprintf(`"%064d"`, i)
	}
	_, err := patch(`{"foldedProjects":[` + strings.Join(ids, ",") + `]}`)
	var problem *contract.Problem
	if !errors.As(err, &problem) || problem.Status != 413 {
		t.Fatalf("oversize sidebar: %v", err)
	}
}

func TestWorkspaceLayoutTabPreferences(t *testing.T) {
	id := strings.Repeat("a", 32)
	patch := func(fields string) (layoutPatch, error) {
		return parseLayoutPatch(fmt.Appendf(nil, `{"revision":1,"tabs":[{"id":%q,"root":null,"focusedPaneId":null%s}]}`, id, fields))
	}
	for _, fields := range []string{
		`,"locked":true`, `,"locked":false`,
		``, `,"alias":"对照 SIT / UAT"`, `,"alias":"` + strings.Repeat("🧪", 100) + `"`,
	} {
		p, err := patch(fields)
		if err != nil || p.tabs[id] == nil || !strings.Contains(p.tabs[id].content, strings.TrimPrefix(fields, ",")) {
			t.Errorf("failed to preserve %.80s: %v", fields, err)
		}
	}
	p, err := patch(`,"alias":"开发","locked":true`)
	if err != nil || p.tabs[id] == nil || !strings.Contains(p.tabs[id].content, `"alias":"开发"`) || !strings.Contains(p.tabs[id].content, `"locked":true`) {
		t.Errorf("failed to preserve alias and lock together: %v", err)
	}
	for _, fields := range []string{
		`,"locked":null`, `,"locked":"true"`, `,"locked":1`, `,"locked":{}`, `,"locked":[]`,
		`,"locked":true,"locked":false`, `,"Locked":true`, `,"locked":false,"draft":"private"`,
		`,"alias":null`, `,"alias":false`, `,"alias":12`, `,"alias":{}`, `,"alias":[]`, `,"alias":""`,
		`,"alias":" "`, `,"alias":"\u3000"`, `,"alias":" space"`, `,"alias":"space "`, `,"alias":"\ufeffname"`,
		`,"alias":"x\tname"`, `,"alias":"x\nname"`, `,"alias":"x\u0000name"`, `,"alias":"x\u009fname"`,
		`,"alias":"x\u2028name"`, `,"alias":"x\u2029name"`, `,"alias":"` + strings.Repeat("🧪", 101) + `"`,
		`,"alias":"first","alias":"second"`, `,"Alias":"x"`, `,"alias":"x","draft":"private"`,
	} {
		if _, err := patch(fields); err == nil {
			t.Errorf("accepted invalid tab fields %.80s", fields)
		}
	}
}

func TestWorkspaceLayoutResources(t *testing.T) {
	wrap := func(resource string) []byte {
		return fmt.Appendf(nil, `{"revision":1,"tabs":[{"id":"%032x","focusedPaneId":"%032x","root":{"type":"pane","id":"%032x","resource":%s}}]}`, 1, 2, 2, resource)
	}
	for _, view := range []string{"web", "graphic", "markdown", "table", "tree", "formatted", "source"} {
		resource := fmt.Sprintf(`{"kind":"attachment","sessionId":"s","assetId":"a","viewId":%q}`, view)
		if _, err := parseLayoutPatch(wrap(resource)); err != nil {
			t.Errorf("%s: %v", resource, err)
		}
	}
	for _, resource := range []string{
		`{"kind":"new","projectId":"p","machineId":"m","workspaceId":"w","harnessId":"pi","modelId":"vendor/model:latest","cwd":"D:\\工作","resumeSessionId":"work/native:1","requireModelReview":true,"resumeTitle":"继续"}`,
		`{"kind":"work-overview"}`,
		`{"kind":"work-usage"}`,
		`{"kind":"session","sessionId":"s"}`,
		`{"kind":"website","sessionId":"s","pageId":"0123456789abcdef0123456789abcdef"}`,
		`{"kind":"preview-session","previewSessionId":"psess_0123456789abcdef0123456789abcdef","pageId":"0123456789abcdef0123456789abcdef"}`,
		`{"kind":"preview-session","previewSessionId":"psess_0123456789abcdef0123456789abcdef","sessionId":"s","pageId":"0123456789abcdef0123456789abcdef"}`,
		`{"kind":"preview-session","previewSessionId":"psess_0123456789abcdef0123456789abcdef","sessionId":"s","pageId":"0123456789abcdef0123456789abcdef","viewId":"web"}`,
		`{"kind":"preview-session","previewSessionId":"psess_0123456789abcdef0123456789abcdef","pageId":"0123456789abcdef0123456789abcdef","viewId":"personal:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"}`,
		`{"kind":"attachment","sessionId":"session_abc","assetId":"asset-123"}`,
		`{"kind":"attachment","sessionId":"s","assetId":"a","viewId":"image"}`,
		`{"kind":"attachment","sessionId":"s","assetId":"a","viewId":"choose"}`,
		`{"kind":"attachment","sessionId":"s","assetId":"a","viewId":"personal:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"}`,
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
		`{"kind":"website","sessionId":"s"}`, `{"kind":"website","pageId":"0123456789abcdef0123456789abcdef"}`,
		`{"kind":"website","sessionId":"../s","pageId":"0123456789abcdef0123456789abcdef"}`,
		`{"kind":"website","sessionId":"s","pageId":"https://example.test/private"}`,
		`{"kind":"website","sessionId":"s","pageId":"0123456789abcdef0123456789abcdef","url":"https://example.test"}`,
		`{"kind":"website","sessionId":"s","pageId":"0123456789abcdef0123456789abcdef","title":"private"}`,
		`{"kind":"website","webPageId":"wpage_0123456789abcdef0123456789abcdef","pageId":"0123456789abcdef0123456789abcdef"}`,
		`{"kind":"preview-session","previewSessionId":"invalid","pageId":"0123456789abcdef0123456789abcdef"}`,
		`{"kind":"preview-session","previewSessionId":"psess_0123456789abcdef0123456789abcdef"}`,
		`{"kind":"preview-session","previewSessionId":"psess_0123456789abcdef0123456789abcdef","pageId":"0123456789abcdef0123456789abcdef","url":"https://example.test"}`,
		`{"kind":"preview-session","previewSessionId":"psess_0123456789abcdef0123456789abcdef","pageId":"0123456789abcdef0123456789abcdef","viewId":"personal:untrusted"}`,
		`{"kind":"attachment","sessionId":"s","assetId":"../a"}`, `{"kind":"attachment","sessionId":".","assetId":"a"}`,
		`{"kind":"attachment","sessionId":"s","assetId":"a","url":"blob:private"}`,
		`{"kind":"attachment","sessionId":"s","assetId":"a","viewToken":"secret"}`,
		`{"kind":"attachment","sessionId":"s","assetId":"a","title":"report"}`,
		`{"kind":"attachment","sessionId":"s","assetId":"a","viewId":null}`,
		`{"kind":"attachment","sessionId":"s","assetId":"a","viewId":1}`,
		`{"kind":"attachment","sessionId":"s","assetId":"a","viewId":""}`,
		`{"kind":"attachment","sessionId":"s","assetId":"a","viewId":"blob:private"}`,
		`{"kind":"attachment","sessionId":"s","assetId":"a","viewId":"personal:untrusted"}`,
		`{"kind":"attachment","sessionId":"s","assetId":"a","viewId":"source","viewToken":"secret"}`,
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
