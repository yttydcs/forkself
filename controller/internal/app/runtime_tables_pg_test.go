package app

import (
	"fmt"
	"testing"

	"github.com/yttydcs/forkself/controller/internal/testkit"
)

func TestRuntimeProjectTables(t *testing.T) {
	dsn, es := testkit.PostgresAndElasticsearch(t)
	cfg := appTestConfig(t, dsn)
	cfg.ElasticsearchURL, cfg.ElasticsearchUser, cfg.ElasticsearchPassword = es.URL, es.User, es.Password
	cfg.ElasticsearchIndex = es.Index
	app, owner, node, _, _, project, open := setupWorkProjectWithConfig(t, cfg)
	session, first := open("Collector")
	otherID, second := open("Second collector")
	const base = "/api/v1/tables"
	list := base + "?scope=project&projectId=" + project
	node.request("GET", list, "", "asess_expired", "", 401)
	create := fmt.Sprintf(`{"scope":"project","projectId":%q,"name":"Jobs","columns":[{"name":"Location","type":"text"}]}`, project)
	_, created := node.request("POST", base, create, first, "", 201)
	table := created["table"].(map[string]any)
	if table["projectId"] != project || table["scope"] != "project" {
		t.Fatal("wrong scope", table)
	}
	path := base + "/" + table["id"].(string)
	_, page := node.request("GET", list, "", first, "", 200)
	if len(page["tables"].([]any)) != 1 {
		t.Fatal(page)
	}
	_, schema := node.request("GET", path, "", first, "", 200)
	perms := schema["permissions"].(map[string]any)
	if perms["canWriteRows"] != true || perms["canShare"] != false || perms["canManageSchema"] != false {
		t.Fatal(perms)
	}

	const key = "d41e2583-fa10-4a7b-96ff-5c2fdaaa64ce"
	appendJob := func(secret, job string) string {
		t.Helper()
		_, v := node.request("POST", path+"/rows/append", fmt.Sprintf(`{"rows":[{"Title":%q}]}`, job), secret, key, 200)
		return v["rowIds"].([]any)[0].(string)
	}
	one := appendJob(first, "Job A")
	if appendJob(first, "Job A") != one {
		t.Fatal("same session did not replay append")
	}
	two := appendJob(second, "Job B")
	if one == two {
		t.Fatal("sessions shared append receipt")
	}
	for id, writer := range map[string]string{one: session, two: otherID} {
		_, row := node.request("GET", path+"/rows/"+id, "", first, "", 200)
		if row["row"].(map[string]any)["updatedBy"] != writer {
			t.Fatal(row)
		}
	}
	_, upsert := node.request("POST", path+"/rows/upsert", `{"rows":[{"Title":"Job B","Location":"Chongqing"}]}`, first, "", 200)
	_, query := node.request("POST", path+"/query", fmt.Sprintf(`{"minRevision":%.0f}`, upsert["revision"]), second, "", 200)
	if len(query["rows"].([]any)) != 2 {
		t.Fatal(query)
	}
	// Plain row order is served by Postgres. Check the search index at the same revision too.
	_, indexed := node.request("POST", path+"/query", fmt.Sprintf(`{"minRevision":%.0f,"sort":[{"column":"Location","direction":"asc"}],"filter":{"column":"Location","op":"eq","value":"Chongqing"}}`, upsert["revision"]), second, "", 200)
	if rows := indexed["rows"].([]any); len(rows) != 1 || rows[0].(map[string]any)["id"] != two {
		t.Fatal(indexed)
	}
	_, updated := node.request("GET", path+"/rows/"+two, "", second, "", 200)
	if updated["row"].(map[string]any)["updatedBy"] != session {
		t.Fatal(updated)
	}
	node.request("POST", path+"/rows/patch", fmt.Sprintf(`{"patches":[{"rowId":%q,"cells":{"Location":"Fuzhou"}}]}`, one), second, "", 200)

	// The same owner has access to both resources from the dashboard.
	other := owner.account("/api/v1/projects", `{"name":"Elsewhere"}`, 201)["id"].(string)
	for _, item := range []struct{ scope, body string }{
		{"scope=personal", `{"name":"Private","scope":"personal"}`},
		{"scope=project&projectId=" + other, fmt.Sprintf(`{"name":"Other","projectId":%q}`, other)},
	} {
		id := owner.account(base, item.body, 201)["table"].(map[string]any)["id"].(string)
		node.request("GET", base+"?"+item.scope, "", first, "", 404)
		node.request("POST", base, item.body, first, "", 404)
		node.request("GET", base+"/"+id, "", first, "", 404)
		node.request("POST", base+"/"+id+"/query", "{}", first, "", 404)
		node.request("POST", base+"/"+id+"/rows/append", `{"rows":[{"Title":"Hidden"}]}`, first, "", 404)
	}
	node.request("GET", base+"?scope=system", "", first, "", 403)
	node.request("GET", path+"/collab", "", first, "", 401)
	for _, route := range []string{"/delete", "/columns", "/shares", "/rows/delete", "/snapshots", "/open-share"} {
		node.request("POST", path+route, "{}", first, "", 403)
	}
	// Reuse the same credential after each change to detect cached privileges.
	exec := func(q string, args ...any) {
		t.Helper()
		_, err := app.state.Exec(t.Context(), q, args...)
		require(t, err)
	}
	exec(`UPDATE aib_cp_sessions SET meta=jsonb_set(meta,'{hibernated}','true') WHERE id=$1`, otherID)
	node.request("GET", list, "", second, "", 403)
	exec(`UPDATE aib_cp_sessions SET meta=jsonb_set(meta-'hibernated','{automationScopes}','[]') WHERE id=$1`, otherID)
	node.request("GET", list, "", second, "", 403)
	exec(`UPDATE aib_cp_sessions SET meta=jsonb_set(meta,'{automationScopes}','["automation_config"]') WHERE id=$1`, otherID)
	node.request("POST", path+"/query", "{}", second, "", 403)
	exec(`UPDATE aib_cp_project_members SET role='editor' WHERE project_id=$1`, project)
	node.request("POST", path+"/rows/append", `{"rows":[{"Title":"Job C"}]}`, first, "", 200)
	exec(`UPDATE aib_cp_project_members SET role='viewer' WHERE project_id=$1`, project)
	node.request("POST", path+"/query", "{}", first, "", 200)
	node.request("POST", base, create, first, "", 403)
	node.request("POST", path+"/rows/append", `{"rows":[{"Title":"Job C"}]}`, first, "", 403)
	node.request("POST", path+"/rows/claim", "{}", first, "", 403)
	exec(`DELETE FROM aib_cp_project_members WHERE project_id=$1`, project)
	node.request("GET", list, "", first, "", 401)
}
