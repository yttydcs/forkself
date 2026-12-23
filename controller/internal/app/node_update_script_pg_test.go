package app

import (
	"fmt"
	"testing"
	"time"

	"github.com/yttydcs/forkself/controller/internal/capabilities/scripts"
	"github.com/yttydcs/forkself/controller/internal/testkit"
)

func TestAppPostgresNodeUpdateDefersScripts(t *testing.T) {
	a, owner := serveApp(t, appTestConfig(t, testkit.Postgres(t)))
	owner.signIn("bootstrap", "updatescripts@example.test", "")
	node, machine, token := extensionNode(t, owner)
	project := owner.account("/api/v1/projects", `{"name":"Deferred scripts"}`, 201)["id"].(string)
	script := owner.account("/api/v1/scripts", fmt.Sprintf(`{"name":"Deferred","projectId":%q,"runtime":"python","code":"print(1)","machineId":%q}`, project, machine), 201)["script"].(map[string]any)["id"].(string)
	ctx := t.Context()
	phase := func(status string) {
		t.Helper()
		_, err := a.state.Exec(ctx, `UPDATE aib_cp_machines SET record=jsonb_set(record,'{machine,updateStatus}',to_jsonb($2::text)) WHERE id=$1`, machine, status)
		require(t, err)
	}
	phase("pending")
	id := owner.account("/api/v1/scripts/"+script+"/run", "{}", 201)["run"].(map[string]any)["id"].(string)
	run, err := scripts.LoadRun(ctx, a.data, id, false)
	require(t, err)
	rt := scriptNode{app: a, cfg: Config{Now: time.Now}}.runtime()
	def := scripts.ScriptDetail{MachineID: machine}
	if !rt.MachineAllowed(def, run.TriggeredByUser, machine) {
		t.Fatal("update must not revoke script authorization")
	}
	// Simulate a stale selection made just before the update was queued.
	stale := rt
	stale.Pick = func(scripts.ScriptDetail, scripts.ScriptRun, bool) (*scripts.Executor, *scripts.Executor) {
		executor := &scripts.Executor{ID: machine, Instance: "test-instance"}
		return executor, executor
	}
	store := a.caseStore.Scripts.(*casePorts).scripts
	for _, status := range []string{"pending", "downloading", "restarting"} {
		phase(status)
		if _, worker := rt.Pick(def, run, false); worker != nil {
			t.Fatalf("selected a Node while %s", status)
		}
		require(t, store.AdvanceScripts(ctx, stale))
		current, err := scripts.LoadRun(ctx, a.data, id, false)
		require(t, err)
		if current.Status != "queued" || current.WorkerMachineID != "" || current.Deadline != nil {
			t.Fatalf("script was dispatched while %s", status)
		}
	}
	phase("failed")
	start := waitNodeCommand(t, node, "/api/v1/machines/"+machine, token, "script_start")
	if start["payload"].(map[string]any)["runId"] != id {
		t.Fatal("expected the original script run after update failure")
	}
}
