package app

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestDelegatedModelsAndApprovalPG(t *testing.T) {
	app, _, node, base, token, _, open := setupWorkProject(t)
	parent, caller := open("Parent")
	machine := strings.TrimPrefix(base, "/api/v1/machines/")
	_, err := app.state.Exec(t.Context(), `UPDATE aib_cp_sessions SET meta=jsonb_set(meta,'{session,autoApprove}','true') WHERE id=$1`, parent)
	require(t, err)
	_, err = app.state.Exec(t.Context(), `INSERT INTO aib_cp_catalog_records(id,machine_id,harness_id,record)
 VALUES('test',$1,'codex','{"snapshot":{"kind":"catalog","capabilities":{"models":true,"modelSelection":true},"defaultModelId":"model","models":[{"id":"model","configOptions":[{"id":"thought_level","options":[{"value":"high"}]},{"id":"permission_mode","category":"mode","options":[{"value":"full_access"}]}]},{"id":"second"}],"configOptions":[{"id":"effort","options":[{"value":"wrong-default"}]}],"account":"hidden"}}')
 ON CONFLICT (machine_id,harness_id) DO UPDATE SET record=excluded.record,invalidated=false`, machine)
	require(t, err)
	const targets = "/api/v1/runtime/targets"
	_, plain := node.request("GET", targets, "", caller, "", 200)
	if _, ok := plain["catalogs"]; ok {
		t.Fatal("plain targets should not load catalogs")
	}
	_, info := node.request("GET", targets+"?inspectHarnessId=codex", "", caller, "", 200)
	cat := info["catalogs"].(map[string]any)[machine].(map[string]any)
	raw, err := json.Marshal(cat)
	require(t, err)
	if cat["state"] != "cached" || !strings.Contains(string(raw), `"thought_level":["high"]`) || strings.Contains(string(raw), "wrong-default") || strings.Contains(string(raw), "full_access") || strings.Contains(string(raw), "hidden") {
		t.Fatalf("invalid model choices %s", raw)
	}
	const start = "/api/v1/runtime/sessions/start"
	node.request("POST", start, `{"harnessId":"codex","prompt":"hello","modelId":"model-high"}`, caller, "315d9bf2-dfe7-4181-bc27-d9bf0c936ca1", 409)
	_, result := node.request("POST", start, `{"harnessId":"codex","prompt":"hello","modelId":"model","configOptions":{"thought_level":"high"}}`, caller, "315d9bf2-dfe7-4181-bc27-d9bf0c936ca2", 201)
	child := result["session"].(map[string]any)
	cmd := waitNodeCommand(t, node, base, token, "open")
	payload := cmd["payload"].(map[string]any)
	if child["autoApprove"] != true || payload["autoApprove"] != true || cmd["sessionId"] != child["id"] || cmd["requireModel"] != true || payload["modelId"] != "model" {
		t.Fatal("lost strict model or approval on open")
	}
	_, err = app.state.Exec(t.Context(), `UPDATE aib_cp_catalog_records SET invalidated=true WHERE machine_id=$1`, machine)
	require(t, err)
	_, stale := node.request("GET", targets+"?inspectHarnessId=codex", "", caller, "", 200)
	c := stale["catalogs"].(map[string]any)[machine].(map[string]any)
	if c["state"] != "invalidated" || c["models"] != nil {
		t.Fatal("invalidated models still visible")
	}
}
