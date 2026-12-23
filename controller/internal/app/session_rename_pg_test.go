package app

import (
	"fmt"
	"strings"
	"testing"

	"github.com/yttydcs/forkself/controller/internal/testkit"
)

func TestSessionRenameAcrossDevices(t *testing.T) {
	_, owner := serveApp(t, appTestConfig(t, testkit.Postgres(t)))
	const email = "rename@example.test"
	owner.signIn("bootstrap", email, "")
	_, machine, _ := extensionNode(t, owner)
	const path = "/api/v1/sessions"
	id := owner.account(path, fmt.Sprintf(`{"machineId":%q,"harnessId":"codex","cwd":"/workspace","title":"Initial"}`, machine), 201)["id"].(string)
	rename := path + "/" + id + "/rename"
	second := &client{testing: t, url: owner.url, key: 100}
	second.signIn("login", email, "")
	title := strings.Repeat("测", 84) + "🧪"
	updated := owner.account(rename, fmt.Sprintf(`{"title":"  %s  "}`, title), 200)
	if updated["id"] != id || updated["title"] != title || updated["lastSequence"] == nil {
		t.Fatal("unexpected session after rename", updated)
	}
	for _, body := range []string{`{}`, `{"title":"   "}`, `{"title":"a\nb"}`, `{"title":"a\u2028b"}`, fmt.Sprintf(`{"title":"%sx"}`, title)} {
		owner.account(rename, body, 400)
	}
	project := owner.account("/api/v1/projects", `{"name":"Rename access"}`, 201)["id"].(string)
	invite := owner.account("/api/v1/projects/"+project+"/invitations", `{"role":"viewer"}`, 201)
	other := &client{testing: t, url: owner.url}
	other.signIn("register", "other-rename@example.test", invite["inviteToken"].(string))
	other.account(rename, `{"title":"Other"}`, 404)
	_, list := second.request("GET", path, "", "", "", 200)
	items := list["sessions"].([]any)
	if len(items) != 1 || items[0].(map[string]any)["title"] != title {
		t.Fatal("unexpected session list on second device", items)
	}
	second.account(rename, `{"title":"Second"}`, 200)
	_, read := owner.request("GET", path+"/"+id, "", "", "", 200)
	if read["title"] != "Second" || read["lastSequence"] != updated["lastSequence"] {
		t.Fatal("expected title change without a new conversation event", read)
	}
}
