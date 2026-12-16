package app

import (
	"fmt"
	"testing"

	"github.com/yttydcs/forkself/controller/internal/testkit"
)

func TestProjectCaseRouteDefaultsSurviveRestart(t *testing.T) {
	cfg := appTestConfig(t, testkit.Postgres(t))
	cfg.DisableMessaging = true
	old, owner := serveApp(t, cfg)
	const account = "case-defaults@example.test"
	owner.signIn("bootstrap", account, "")
	legacy := owner.account("/api/v1/projects", `{"name":"Existing"}`, 201)["id"].(string)
	old.Close()

	cfg.DisableMessaging = false
	a, user := serveApp(t, cfg)
	user.signIn("login", account, "")
	const endpoint = "/api/v1/messages/routes"
	const key = "c7817235-a0c5-49f1-80e5-304393b23b51"
	for i := 0; i < 2; i++ {
		user.request("POST", "/api/v1/projects", `{"name":"New"}`, "", key, 201)
	}
	_, projects := user.request("GET", "/api/v1/projects", "", "", "", 200)
	if len(projects["projects"].([]any)) != 2 {
		t.Fatal("project replay created another project")
	}
	var fresh string
	for _, raw := range projects["projects"].([]any) {
		p := raw.(map[string]any)
		if p["name"] == "New" {
			fresh = p["id"].(string)
		}
	}
	list := func(project string, want int) []any {
		t.Helper()
		_, result := user.request("GET", "/api/v1/messages/topology?scope=project&projectId="+project, "", "", "", 200)
		routes := result["routes"].([]any)
		if len(routes) != want {
			t.Fatalf("want %d project routes, got %d", want, len(routes))
		}
		return routes
	}
	original := list(legacy, 1)[0].(map[string]any)
	route := list(fresh, 1)[0].(map[string]any)
	for _, v := range []map[string]any{original, route} {
		policy := v["policy"].(map[string]any)
		if v["enabled"] != true || v["deliveryClass"] != "interaction" || policy["delaySessionSeconds"] != nil && policy["delaySessionSeconds"] != 0.0 || policy["delayExternalSeconds"] != nil && policy["delayExternalSeconds"] != 0.0 || len(v["targets"].([]any)) != 2 {
			t.Fatalf("bad project defaults: %+v", v)
		}
	}
	user.account(endpoint+"/"+original["id"].(string), `{"expectedVersion":1,"enabled":false,"policy":{"delaySessionSeconds":0,"delayExternalSeconds":74}}`, 200)
	user.account(endpoint+"/"+route["id"].(string)+"/delete", "{}", 200)

	// Simulate an existing, manually configured project from before the migration.
	custom := user.account("/api/v1/projects", `{"name":"Configured"}`, 201)["id"].(string)
	initial := list(custom, 1)[0].(map[string]any)
	user.account(endpoint+"/"+initial["id"].(string)+"/delete", "{}", 200)
	prior := user.account(endpoint, fmt.Sprintf(`{"scope":"project","projectId":%q,"name":"Manual","enabled":false,"deliveryClass":"interaction",
 "sources":[{"sourceKind":"project_sessions","sourceRef":%q}],"targets":[{"targetKind":"case_owner","targetId":%q}]}`, custom, custom, custom), 201)["route"].(map[string]any)
	_, err := a.state.Exec(t.Context(), `UPDATE aib_cp_projects SET case_route_initialized=false WHERE id=$1`, custom)
	require(t, err)
	a.Close()
	_, user = serveApp(t, cfg)
	user.signIn("login", account, "")
	list(fresh, 0)
	saved := list(legacy, 1)[0].(map[string]any)
	policy := saved["policy"].(map[string]any)
	if saved["id"] != original["id"] || saved["enabled"] != false || policy["delayExternalSeconds"] != 74.0 || policy["delaySessionSeconds"] != nil && policy["delaySessionSeconds"] != 0.0 {
		t.Fatalf("disabled or edited route reset on restart: %+v", saved)
	}
	kept := list(custom, 1)[0].(map[string]any)
	if kept["id"] != prior["id"] || kept["enabled"] != false {
		t.Fatal("prior custom route was not preserved")
	}
}
