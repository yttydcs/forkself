package app

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/yttydcs/forkself/controller/internal/control/fleet"
	"github.com/yttydcs/forkself/controller/internal/testkit"
)

func replicaNode(t *testing.T, owner *client, name string) (*client, string, string) {
	t.Helper()
	grant := owner.account("/api/v1/enrollment-tokens", fmt.Sprintf(`{"name":%q}`, name), 201)
	n := &client{testing: t, url: owner.url}
	_, enrollment := n.request("POST", "/api/v1/machines/enroll", fmt.Sprintf(`{"name":%q,"controllerUrl":%q,"instanceId":%q,
		"os":"linux","arch":"amd64","version":"1.0.0","capacity":5,"aibRuntime":true,"caseExecutionVersion":1,
		"workspaceRuntime":true,"workspaceExchange":true,"roots":["/remote"],"harnesses":[{"id":"codex","name":"Codex","protocol":"codex-app-server","available":true}]}`,
		name, owner.url, name+"-instance"), grant["enrollmentToken"].(string), "", 201)
	return n, enrollment["machineId"].(string), enrollment["nodeToken"].(string)
}

func TestRuntimeWorkspaceReplicaPG(t *testing.T) {
	app, owner, node, base, token, project, open := setupWorkProject(t)
	source, secret := open("Source")
	other, machine, otherToken := replicaNode(t, owner, "Remote")
	remoteBase := "/api/v1/machines/" + machine
	const start = "/api/v1/runtime/sessions/start"
	_, meta := node.request("GET", "/api/v1/runtime/workspace", "", secret, "", 200)
	origin := meta["workspace"].(map[string]any)
	logical := origin["logicalWorkspaceId"].(string)
	_, preflight := node.request("GET", "/api/v1/runtime/targets?machineId=Remote&inspectHarnessId=codex", "", secret, "", 200)
	only := preflight["targets"].([]any)
	if len(only) != 1 || only[0].(map[string]any)["canCreate"] != true || only[0].(map[string]any)["logicalWorkspaceId"] != logical {
		t.Fatal(preflight)
	}
	_, none := node.request("GET", "/api/v1/runtime/targets?machineId=Remote&inspectHarnessId=missing", "", secret, "", 200)
	if len(none["targets"].([]any)) != 0 {
		t.Fatal(none)
	}

	node.request("POST", start, `{"machineId":"Remote","harnessId":"codex","prompt":"wrong dir","cwd":"/remote/private"}`, secret, "125c38de-4680-4d8c-950d-243d6d6f2201", 403)
	node.request("POST", start, fmt.Sprintf(`{"machineId":%q,"workspaceId":%q,"harnessId":"codex","prompt":"wrong workspace"}`, machine, origin["id"]), secret, "125c38de-4680-4d8c-950d-243d6d6f2202", 403)
	node.request("POST", start, `{"machineId":"Remote","harnessId":"unknown","prompt":"bad harness"}`, secret, "125c38de-4680-4d8c-950d-243d6d6f2203", 409)
	count := func(table string) int {
		t.Helper()
		var n int
		require(t, app.state.QueryRow(t.Context(), `SELECT count(*) FROM `+table+` WHERE project_id=$1 AND machine_id=$2`, project, machine).Scan(&n))
		return n
	}
	if count("aib_cp_locations") != 0 || count("aib_cp_workspaces") != 0 {
		t.Fatal("discovery or failed delegation created a directory binding")
	}

	ids := [2]string{}
	t.Run("concurrent first use", func(t *testing.T) {
		for i := range ids {
			t.Run(fmt.Sprint(i), func(t *testing.T) {
				t.Parallel()
				c := &client{testing: t, url: node.url}
				_, started := c.request("POST", start, `{"machineId":"Remote","harnessId":"codex","prompt":"Check"}`, secret, fmt.Sprintf("125c38de-4680-4d8c-950d-243d6d6f221%d", i), 201)
				child := started["session"].(map[string]any)
				if child["machineId"] != machine || child["parentSessionId"] != source || child["routedCrossMachine"] != true ||
					started["logicalWorkspaceId"] != logical || started["autoDirectory"] != true || started["watching"] != true {
					t.Fatal("delegation lost machine, workspace or parent")
				}
				ids[i] = child["workspaceId"].(string)
			})
		}
	})
	if ids[0] == "" || ids[0] != ids[1] || count("aib_cp_locations") != 1 || count("aib_cp_workspaces") != 1 {
		t.Fatalf("duplicated replica: %v", ids)
	}
	_, pending := other.request("GET", remoteBase+"/commands", "", otherToken, "", 200)
	commands := pending["commands"].([]any)
	if len(commands) != 2 {
		t.Fatalf("wanted 2 open commands, got %d", len(commands))
	}
	for _, raw := range commands {
		cmd := raw.(map[string]any)
		payload := cmd["payload"].(map[string]any)
		want := "/remote/.forkself/projects/" + project + "/workspaces/" + ids[0]
		if cmd["type"] != "open" || payload["cwd"] != want || payload["scopeCwd"] != want || payload["createDirectory"] != true ||
			payload["repoManifest"] != nil || payload["uncommittedPatch"] != nil || payload["worktree"] == true {
			t.Fatal("expected only an empty replica open")
		}
		other.request("POST", remoteBase+"/commands/"+cmd["id"].(string)+"/result", `{"ok":true}`, otherToken, "", 200)
	}

	// A branch's logical identity must survive delegation even though Git has
	// not been initialized on the remote machine yet.
	_, fork := node.request("POST", "/api/v1/runtime/workspace/fork", `{"name":"Review"}`, secret, "125c38de-4680-4d8c-950d-243d6d6f2221", 201)
	branch := fork["workspace"].(map[string]any)
	branchID := branch["logicalWorkspaceId"].(string)
	if !strings.HasPrefix(branchID, "lws_") || branchID == logical {
		t.Fatal("fork did not get a distinct logical workspace")
	}
	data, err := json.Marshal(map[string]any{"ok": true, "workspaceResult": branch})
	require(t, err)
	node.request("POST", base+"/commands/"+fork["commandId"].(string)+"/result", string(data), token, "", 200)
	_, forkChild := node.request("POST", start, fmt.Sprintf(`{"workspaceId":%q,"machineId":%q,"harnessId":"codex","prompt":"Review"}`, branchID, machine),
		secret, "125c38de-4680-4d8c-950d-243d6d6f2222", 201)
	if forkChild["logicalWorkspaceId"] != branchID || forkChild["session"].(map[string]any)["workspaceId"] == ids[0] ||
		count("aib_cp_locations") != 1 || count("aib_cp_workspaces") != 2 {
		t.Fatal("fork lost identity or duplicated the location")
	}
	t.Run("only live replicas are shared, never their parent", func(t *testing.T) {
		var location string
		require(t, app.state.QueryRow(t.Context(), `SELECT id FROM aib_cp_locations
			WHERE project_id=$1 AND machine_id=$2 AND NOT record ? 'cwd'`, project, machine).Scan(&location))
		_, detail := owner.request("GET", "/api/v1/projects/"+project, "", "", "", 200)
		for _, raw := range detail["locations"].([]any) {
			if raw.(map[string]any)["machineId"] == machine {
				t.Fatal("automatic parent exposed as a project directory")
			}
		}
		_, err := app.state.Exec(t.Context(), `INSERT INTO aib_cp_project_members(project_id,user_id,role,joined_at) VALUES($1,'collaborator','editor',now())`, project)
		require(t, err)
		childPath := forkChild["session"].(map[string]any)["cwd"]
		grants, err := app.control.Fleet.Machine(t.Context(), "collaborator", machine, time.Now())
		require(t, err)
		if len(grants.Roots) != 2 {
			t.Fatalf("expected two physical grants, got %v", grants.Roots)
		}
		q := fleet.PlacementQuery{ProjectID: project, Scope: "project", MachineID: machine,
			RunAs: "collaborator", Kind: "agent", Harnesses: []string{"codex"}}
		candidates, err := app.control.Fleet.Candidates(t.Context(), q, time.Now())
		require(t, err)
		if len(candidates) != 0 {
			t.Fatal("a Case with no workspace cannot use the replica parent as a fallback")
		}
		q.WorkspaceID = ids[0]
		candidates, err = app.control.Fleet.Candidates(t.Context(), q, time.Now())
		require(t, err)
		if len(candidates) != 1 {
			t.Fatal("explicitly scoped Case lost access to its replica")
		}
		_, err = app.state.Exec(t.Context(), `UPDATE aib_cp_workspaces SET deleted=true WHERE id=$1`, ids[0])
		require(t, err)
		grants, err = app.control.Fleet.Machine(t.Context(), "collaborator", machine, time.Now())
		require(t, err)
		if len(grants.Roots) != 1 || grants.Roots[0] != childPath {
			t.Fatalf("deleted workspace still granted via Location: %v", grants.Roots)
		}
		// A Location-level command must not silently resolve to the surviving sibling.
		owner.account("/api/v1/projects/"+project+"/locations/"+location+"/sync", "{}", 404)
		_, err = app.state.Exec(t.Context(), `UPDATE aib_cp_workspaces SET deleted=true WHERE project_id=$1 AND machine_id=$2`, project, machine)
		require(t, err)
		visible, err := app.control.Fleet.List(t.Context(), "collaborator", time.Now())
		require(t, err)
		for _, m := range visible {
			if m.ID == machine {
				t.Fatal("empty automatic container granted access to a Node")
			}
		}
	})
}

func TestRuntimeWorkspaceTargetAuthorizationPG(t *testing.T) {
	app, owner, node, _, _, project, open := setupWorkProject(t)
	_, secret := open("Source")
	_, machine, _ := replicaNode(t, owner, "Shared")
	const start = "/api/v1/runtime/sessions/start"
	_, err := app.state.Exec(t.Context(), `INSERT INTO aib_cp_project_members(project_id,user_id,role,joined_at) VALUES($1,'another','editor',now())`, project)
	require(t, err)
	node.request("POST", start, `{"machineId":"Shared","harnessId":"codex","prompt":"No implicit sharing"}`, secret, "125c38de-4680-4d8c-950d-243d6d6f2231", 403)
	_, empty := node.request("GET", "/api/v1/runtime/targets?machineId="+machine, "", secret, "", 200)
	if len(empty["targets"].([]any)) != 0 {
		t.Fatal(empty)
	}
	for _, dir := range []string{"foo", "bar"} {
		owner.account("/api/v1/projects/"+project+"/locations", fmt.Sprintf(`{"machineId":%q,"cwd":"/remote/%s","mode":"attached"}`, machine, dir), 201)
	}
	grants, e := app.control.Fleet.Machine(t.Context(), "another", machine, time.Now())
	require(t, e)
	if len(grants.Roots) != 2 || grants.Roots[0] != "/remote/bar" || grants.Roots[1] != "/remote/foo" {
		t.Fatal("manual bindings lost their grants", grants.Roots)
	}
	_, choices := node.request("GET", "/api/v1/runtime/targets?machineId="+machine, "", secret, "", 200)
	targets := choices["targets"].([]any)
	if len(targets) != 2 {
		t.Fatal(choices)
	}
	first := targets[0].(map[string]any)
	node.request("POST", start, `{"machineId":"Shared","harnessId":"codex","prompt":"Ambiguous"}`, secret, "125c38de-4680-4d8c-950d-243d6d6f2232", 409)
	for i, body := range []string{
		fmt.Sprintf(`{"workspaceId":%q,"harnessId":"codex","prompt":"Select by workspace"}`, first["workspaceId"]),
		fmt.Sprintf(`{"machineId":"Shared","cwd":%q,"harnessId":"codex","prompt":"Select by path"}`, first["cwd"]),
	} {
		_, out := node.request("POST", start, body, secret, fmt.Sprintf("125c38de-4680-4d8c-950d-243d6d6f224%d", i), 201)
		child := out["session"].(map[string]any)
		if child["workspaceId"] != first["workspaceId"] || child["machineId"] != machine || child["cwd"] != first["cwd"] || out["autoDirectory"] != nil {
			t.Fatal("workspace selector was ignored")
		}
	}
}

func TestRuntimeClusterTargetAvailability(t *testing.T) {
	_, owner, node, _, _, _, open := setupWorkProject(t)
	_, secret := open("Source")
	cred := owner.account("/api/v1/credentials", `{"name":"Disconnected","type":"api_key","secret":"fixture"}`, 201)["credential"].(map[string]any)["id"]
	dev := owner.account("/api/v1/device-resources", fmt.Sprintf(`{"name":"Disconnected","type":"kubernetes","endpoint":"https://192.0.2.1:6443","namespace":"agents","credentialId":%q}`, cred), 201)["device"].(map[string]any)["id"]
	cluster := owner.account("/api/v1/machines/clusters", fmt.Sprintf(`{"name":"Offline","clusterConfig":{"deviceResourceId":%q,"controllerUrl":%q,"maxReplicas":1}}`, dev, owner.url), 201)["machine"].(map[string]any)["id"].(string)
	_, listing := node.request("GET", "/api/v1/runtime/targets?machineId="+cluster, "", secret, "", 200)
	targets := listing["targets"].([]any)
	if len(targets) != 1 || targets[0].(map[string]any)["online"] != false {
		t.Fatal("a cluster without a worker or relay must stay offline")
	}
}

func TestRuntimeWorkspaceClusterReplicaPG(t *testing.T) {
	app, owner := serveApp(t, appTestConfig(t, testkit.Postgres(t)))
	owner.signIn("bootstrap", "cluster-replica@example.test", "")
	node, machine, token := replicaNode(t, owner, "Source")
	project := owner.account("/api/v1/projects", fmt.Sprintf(`{"name":"Pending cluster","initialLocations":[{"machineId":%q,"cwd":"/remote","mode":"attached"}]}`, machine), 201)["id"].(string)
	_, list := owner.request("GET", "/api/v1/workspaces?projectId="+project, "", "", "", 200)
	id := list["workspaces"].([]any)[0].(map[string]any)["id"]
	owner.account("/api/v1/sessions", fmt.Sprintf(`{"machineId":%q,"projectId":%q,"workspaceId":%q,"harnessId":"codex","cwd":"/remote"}`, machine, project, id), 201)
	base := "/api/v1/machines/" + machine
	open := waitNodeCommand(t, node, base, token, "open")
	secret := open["payload"].(map[string]any)["sessionToken"].(string)
	node.request("POST", base+"/commands/"+open["id"].(string)+"/result", `{"ok":true}`, token, "", 200)
	var replica string
	report := workerReport(owner.url, "worker-one")
	legacy := strings.Replace(report, `"workspaceExchange":true,`, "", 1)
	_, physical, _ := replicaNode(t, owner, "LegacyPhysical")
	f := newClusterFixtureWithReport(t, owner, "{}", legacy, func(cluster string) {
		// Only the virtual cluster can infer workspace support from its role.
		_, err := app.state.Exec(t.Context(), `UPDATE aib_cp_machines
			SET record=jsonb_set(record,'{machine,workspaceRuntime}','false'),
				instance_id=CASE WHEN id=$1 THEN 'virtual-instance' ELSE instance_id END
			WHERE id IN ($1,$2)`, cluster, physical)
		require(t, err)
		_, listing := node.request("GET", "/api/v1/runtime/targets?machineId="+cluster, "", secret, "", 200)
		targets := listing["targets"].([]any)
		if len(targets) != 1 || targets[0].(map[string]any)["canCreate"] != true {
			t.Fatal("legacy cluster missing from workspace creation targets")
		}
		if targets[0].(map[string]any)["online"] != true {
			t.Fatal("a cold cluster with a connected relay should be online")
		}
		_, unavailable := node.request("GET", "/api/v1/runtime/targets?machineId="+physical, "", secret, "", 200)
		if len(unavailable["targets"].([]any)) != 0 {
			t.Fatal("a physical Node was granted a missing workspace capability")
		}
		_, child := node.request("POST", "/api/v1/runtime/sessions/start", fmt.Sprintf(`{"machineId":%q,"harnessId":"codex","prompt":"Use cluster"}`, cluster), secret, "125c38de-4680-4d8c-950d-243d6d6f2251", 201)
		replica = child["session"].(map[string]any)["workspaceId"].(string)
		if child["queued"] != true || child["autoDirectory"] != true {
			t.Fatal("cold cluster request was not queued")
		}
	})
	// Even an otherwise available worker must not receive a command it cannot
	// handle. Raising the capability on heartbeat should unblock the same open.
	require(t, app.dispatchClusterSessions(t.Context(), time.Now()))
	var queued bool
	require(t, app.state.QueryRow(t.Context(), `SELECT EXISTS(SELECT 1 FROM aib_cp_cluster_session_queue q
		JOIN aib_cp_sessions s ON s.id=q.session_id WHERE s.workspace_id=$1 AND s.worker_machine_id IS NULL)`, replica).Scan(&queued))
	if !queued {
		t.Fatal("legacy worker claimed a session requiring automatic workspace creation")
	}
	workerBase := "/api/v1/machines/" + f.machine
	f.worker.request("POST", workerBase+"/heartbeat", strings.Replace(report, `"name":"Worker",`, "", 1), f.token, "", 200)
	workerOpen := waitNodeCommand(t, f.worker, workerBase, f.token, "open")
	if workerOpen["payload"].(map[string]any)["createDirectory"] != true {
		t.Fatal("cluster open lacks directory initialization")
	}
	var assigned bool
	require(t, app.state.QueryRow(t.Context(), `SELECT worker_machine_id=$1 AND worker_instance_id='worker-one' FROM aib_cp_workspaces WHERE id=$2`, f.machine, replica).Scan(&assigned))
	if !assigned {
		t.Fatal("empty directory must be pinned to its physical worker")
	}
}
