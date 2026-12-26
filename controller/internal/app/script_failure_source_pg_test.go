package app

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/capabilities/scripts"
)

func TestScriptFailureSourcePG(t *testing.T) {
	a, owner, node, base, token, project, _ := setupWorkProject(t)
	ctx := t.Context()
	source := owner.account("/api/v1/event-sources", `{"name":"Private alert","scope":"personal"}`, 201)["source"].(map[string]any)["id"].(string)
	body := fmt.Sprintf(`{"name":"Example","code":"exit 1","runtime":"shell","onFailureSourceId":%q,"machineId":%q`, source, strings.TrimPrefix(base, "/api/v1/machines/"))
	owner.account("/api/v1/scripts", body+fmt.Sprintf(`,"projectId":%q}`, project), 403)
	pat := owner.account("/api/v1/account/tokens", `{"name":"Script-only","mode":"write","scopes":["scripts"],"allScopes":true}`, 201)["secret"].(string)
	node.request("POST", "/api/v1/scripts", body+"}", pat, "", 403)
	id := owner.account("/api/v1/scripts", body+"}", 201)["script"].(map[string]any)["id"].(string)
	// A failure source may already drive scripts. Do not feed the failing script back to itself.
	owner.account("/api/v1/messages/routes", fmt.Sprintf(`{"name":"No loop","scope":"personal","deliveryClass":"notification","sources":[{"sourceKind":"event_source","sourceRef":%q}],"targets":[{"targetKind":"script","targetId":%q}]}`, source, id), 201)
	runID := owner.account("/api/v1/scripts/"+id+"/run", "{}", 201)["run"].(map[string]any)["id"].(string)
	waitNodeCommand(t, node, base, token, "script_start")
	run, err := scripts.LoadRun(ctx, a.data, runID, false)
	require(t, err)
	path := base + "/script-runs/" + runID
	node.request("GET", path+"/payload", "", token, "", 200)
	post := func(body string) { t.Helper(); node.request("POST", path+"/events", body, token, "", 200) }
	post(`{"instanceId":"test-instance","type":"started","seq":1}`)
	final := `{"instanceId":"test-instance","type":"finished","seq":2,"status":"failed","exitCode":1,"errorMessage":"sensitive-message"}`
	post(final)
	post(final)
	var matches, deliveries int
	require(t, a.data.QueryRow(ctx, `SELECT count(*), (SELECT count(*) FROM aib_event_deliveries WHERE source_id=$1)
        FROM aib_events e WHERE source_id=$1 AND event_type='script.failed' AND payload->>'scriptId'=$2 AND payload->>'runId'=$3
        AND payload->>'status'='failed' AND row_to_json(e)::text NOT LIKE '%sensitive-message%'`, source, id, runID).Scan(&matches, &deliveries))
	if matches != 1 || deliveries != 0 {
		t.Fatalf("expected one custom event and no recursive delivery, got %d/%d", matches, deliveries)
	}

	emit := func(r scripts.ScriptRun) {
		t.Helper()
		require(t, pgx.BeginFunc(ctx, a.data, func(tx pgx.Tx) error {
			return a.scriptFinishedTx(ctx, tx, r, "timed_out", "private")
		}))
	}
	// A colliding key must not roll back the terminal update.
	emit(run)
	run.ID = "srun_denied"
	denied := run
	denied.AllowedScopes = []string{}
	emit(denied)
	denied = run
	denied.AuthorizedBy = "different-owner"
	emit(denied)
	denied = run
	denied.TriggeredByUser = "different-owner"
	emit(denied)
	run.ID = "srun_hop"
	run.RootEventID = "evt_first"
	run.HopCount = 2
	emit(run)
	var payload []byte
	require(t, a.data.QueryRow(ctx, `SELECT payload FROM aib_events WHERE source_id=$1 AND event_type='script.timed_out' AND root_event_id='evt_first' AND hop_count=3`, source).Scan(&payload))
	var data map[string]string
	require(t, json.Unmarshal(payload, &data))
	if data["runId"] != run.ID || len(data) != 3 {
		t.Fatalf("unexpected payload: %s", payload)
	}
	owner.account("/api/v1/event-sources/"+source+"/delete", "{}", 200)
	run.ID = "srun_after_delete"
	emit(run)
	require(t, a.data.QueryRow(ctx, `SELECT count(*) FROM aib_events WHERE source_id=$1`, source).Scan(&matches))
	if matches != 2 {
		t.Fatalf("unexpected custom source count %d", matches)
	}
}
