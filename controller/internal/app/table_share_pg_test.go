package app

import (
	"fmt"
	"testing"

	"github.com/yttydcs/forkself/controller/internal/capabilities/tables"
	"github.com/yttydcs/forkself/controller/internal/testkit"
)

func TestTableShareOpenAndRead(t *testing.T) {
	dsn, es := testkit.PostgresAndElasticsearch(t)
	cfg := appTestConfig(t, dsn)
	cfg.ElasticsearchURL, cfg.ElasticsearchUser, cfg.ElasticsearchPassword, cfg.ElasticsearchIndex = es.URL, es.User, es.Password, es.Index
	app, owner := serveApp(t, cfg)
	owner.signIn("bootstrap", "reader@example.test", "")
	project := owner.account("/api/v1/projects", `{"name":"Shared"}`, 201)["id"].(string)
	table := owner.account("/api/v1/tables", fmt.Sprintf(`{"scope":"project","projectId":%q,"name":"Jobs"}`, project), 201)["table"].(map[string]any)
	id := table["id"].(string)
	base := "/api/v1/tables/" + id
	owner.account(base+"/rows/append", `{"rows":[{"Title":"Example row"}]}`, 200)
	create := func(mode string) map[string]any {
		return owner.account(base+"/shares", fmt.Sprintf(`{"mode":%q,"permission":"read","contentMode":"live","permanent":true,"maxViews":1}`, mode), 201)["share"].(map[string]any)
	}
	t.Run("public", func(t *testing.T) {
		share := create("public")
		path := "/api/v1/public-table-shares/" + share["shareToken"].(string)
		visitor := &client{url: owner.url, testing: t}
		const input = `{"visitorId":"visitor_one"}`
		_, view := visitor.request("POST", path+"/open", input, "", "", 200)
		query := fmt.Sprintf(`{"visitorId":"visitor_one","viewToken":%q}`, view["viewToken"])
		_, result := visitor.request("POST", path+"/query", query, "", "", 200)
		if len(result["rows"].([]any)) != 1 {
			t.Fatal("the shared row was not returned")
		}
		visitor.request("POST", path+"/presence", query, "", "", 200)
		visitor.request("POST", path+"/query", fmt.Sprintf(`{"visitorId":"visitor_two","viewToken":%q}`, view["viewToken"]), "", "", 428)
		visitor.request("POST", path+"/open", input, "", "", 410)
		visitor.request("POST", path+"/query", query, "", "", 200)
		owner.account(base+"/shares/"+share["id"].(string)+"/revoke", "{}", 200)
		visitor.request("POST", path+"/query", query, "", "", 410)
	})
	t.Run("project", func(t *testing.T) {
		share := create("project")
		view := owner.account(base+"/open-share", fmt.Sprintf(`{"shareId":%q}`, share["id"]), 200)
		actor := tables.Actor{UserID: share["ownerId"].(string), Roles: map[string]string{project: "owner"}}
		require(t, app.tableStore.AuthorizeProjectView(t.Context(), &actor, tables.TableSummary{ID: id, ProjectID: project}, view["viewToken"].(string), true))
		if actor.Share == nil || actor.Share.ID != share["id"] {
			t.Fatal("project view did not select the expected share")
		}
	})
}
