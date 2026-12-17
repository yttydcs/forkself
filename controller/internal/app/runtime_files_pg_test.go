package app

import (
	"fmt"
	"testing"
	"time"
)

func TestRuntimeWorkspaceLegacyNodePG(t *testing.T) {
	app, owner, node, _, _, project, open := setupWorkProject(t)
	_, secret := open("Source")
	_, remote, _ := replicaNode(t, owner, "Legacy")
	_, err := app.state.Exec(t.Context(), `UPDATE aib_cp_machines SET record=record #- '{machine,workspaceExchange}' WHERE id=$1`, remote)
	require(t, err)
	_, initial := node.request("GET", "/api/v1/runtime/targets?machineId=Legacy", "", secret, "", 200)
	if len(initial["targets"].([]any)) != 0 {
		t.Fatal("an older Node cannot provision a directory")
	}
	const start = "/api/v1/runtime/sessions/start"
	const body = `{"machineId":"Legacy","harnessId":"codex","prompt":"test"}`
	node.request("POST", start, body, secret, "07ef1acc-8548-4974-9cf8-8cb1850737dc", 409)
	owner.account("/api/v1/projects/"+project+"/locations", fmt.Sprintf(`{"machineId":%q,"cwd":"/remote/existing","mode":"attached"}`, remote), 201)
	node.request("POST", "/api/v1/runtime/files/list", `{"machineId":"Legacy","path":"."}`, secret, "", 409)
	node.request("POST", start, body, secret, "07ef1acc-8548-4974-9cf8-8cb1850737dd", 201)
}

func TestRuntimeFileAccessAndExpiryPG(t *testing.T) {
	app, owner, node, _, _, project, open := setupWorkProject(t)
	_, secret := open("Source")
	replicaNode(t, owner, "Remote")
	const files = "/api/v1/runtime/files/"
	node.request("POST", files+"diff", `{"machineId":"Remote","path":"../private"}`, secret, "", 400)
	node.request("POST", files+"diff", `{"machineId":"Remote","path":"."}`, secret, "", 409)
	node.request("POST", files+"list", `{"workspaceId":"ws_unbound"}`, secret, "", 403)
	node.request("POST", files+"list", `{"path":"."}`, "asess_invalid", "", 401)
	ctx := t.Context()
	_, err := app.state.Exec(ctx, `UPDATE aib_cp_project_members SET role='viewer' WHERE project_id=$1`, project)
	require(t, err)
	node.request("POST", files+"push", `{"machineId":"Remote","path":"."}`, secret, "07ef1acc-8548-4974-9cf8-8cb1850737da", 403)
	node.request("POST", files+"publish", `{"path":".","name":"test"}`, secret, "07ef1acc-8548-4974-9cf8-8cb1850737db", 403)

	// Expiring a snapshot must not remove a live pair's baseline, a published
	// asset or the baseline of a later delivery.
	now := time.Now().UTC().Truncate(time.Second)
	_, err = app.state.Exec(ctx, `INSERT INTO aib_cp_file_deliveries
		(id,project_id,owner_id,source_session_id,source_replica,recipient_id,name,file_count,total_bytes,created_at,expires_at)
		VALUES ('expired',$1,'u','s','a','r','past',1,1,$2,$2),
		('pending',$1,'u','s','a','r','future',1,1,$2,$3),
		('published',$1,'u','s','a','','asset',1,1,$2,NULL)`, project, now, now.Add(time.Hour))
	require(t, err)
	_, err = app.state.Exec(ctx, `INSERT INTO aib_cp_delivery_files(delivery_id,path,size_bytes,sha256,sealed)
		VALUES('expired','f',1,'digest','x')`)
	require(t, err)
	_, err = app.state.Exec(ctx, `INSERT INTO aib_cp_file_baselines(project_id,replica_a,replica_b,path,sha256)
		VALUES ($1,'a','b','f','digest'),($1,'delivery:expired','ws_x','f','digest'),
		($1,'a','delivery:expired','f','digest'),($1,'a','delivery:pending','f','digest')`, project)
	require(t, err)
	require(t, app.control.PruneFileDeliveries(ctx, now))
	require(t, app.control.PruneFileDeliveries(ctx, now))
	var deliveries, contents, baselines, expired int
	require(t, app.state.QueryRow(ctx, `SELECT (SELECT count(*) FROM aib_cp_file_deliveries),
		(SELECT count(*) FROM aib_cp_delivery_files),(SELECT count(*) FROM aib_cp_file_baselines),
		(SELECT count(*) FROM aib_cp_file_baselines WHERE 'delivery:expired' IN (replica_a,replica_b))`).
		Scan(&deliveries, &contents, &baselines, &expired))
	if deliveries != 2 || contents != 0 || baselines != 2 || expired != 0 {
		t.Fatalf("after expiry: deliveries=%d contents=%d baselines=%d expired=%d", deliveries, contents, baselines, expired)
	}
}
