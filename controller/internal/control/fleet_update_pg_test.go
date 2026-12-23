package control_test

import (
	"bytes"
	"crypto/sha256"
	"fmt"
	"testing"
	"time"

	"github.com/yttydcs/forkself/controller/internal/control/fleet"
)

func publishNodeFixture(t *testing.T, r *fleet.Repository) {
	t.Helper()
	b := []byte("node test binary")
	_, _, err := r.PublishRelease(t.Context(), fleet.Release{Version: "v2"}, map[string]fleet.ArtifactInput{
		"linux/amd64": {Body: bytes.NewReader(b), SHA256: fmt.Sprintf("%x", sha256.Sum256(b))},
	})
	must(t, err)
}

func TestFleetPGNodeUpdateAdmission(t *testing.T) {
	pool := fresh(t)
	ctx := t.Context()
	r := fleetFor(t, pool)
	report := fleetReport("original")
	node := enroll(t, r, "owner", "Fixture", report)
	publishNodeFixture(t, r)
	const ready = `{"session":{"nativeSessionId":"thread","capabilities":{"resume":true,"prompt":true}},"turnStarted":true,"workIntent":"continue"}`
	exec(t, pool, `INSERT INTO aib_cp_sessions(id,owner_id,machine_id,instance_id,status,meta)
 VALUES ('active','owner',$1,'original','running',$2)`, node.MachineID, ready)
	exec(t, pool, `INSERT INTO aib_cp_commands(id,machine_id,instance_id,session_id,session_epoch,kind,record)
 VALUES('prompt',$1,'original','active',1,'message','{}')`, node.MachineID)
	req := fleet.NodeUpdateRequest{MachineID: node.MachineID, Version: "v2"}
	blocked := func(q fleet.NodeUpdateRequest) {
		t.Helper()
		_, _, err := r.QueueNodeUpdate(ctx, "owner", q, now)
		status(t, err, "NODE_UPDATE_DEFERRED")
		if pgValue[int](t, pool, `SELECT count(*) FROM aib_cp_node_update_jobs`) != 0 {
			t.Fatal("unsafe update was persisted")
		}
	}
	idle := req
	idle.RequireIdle = true
	blocked(idle)
	for _, status := range []string{"opening", "closing", "waiting_permission"} {
		exec(t, pool, `UPDATE aib_cp_sessions SET status=$1 WHERE id='active'`, status)
		blocked(req)
	}
	exec(t, pool, `UPDATE aib_cp_sessions SET status='running' WHERE id='active'`)
	for _, patch := range []string{
		`{"workIntent":"stop"}`, `{"workIntent":"wait"}`, `{"recoveryAttempt":true}`, `{"turnStarted":false}`,
		`{"session":{"nativeSessionId":""}}`, `{"session":{"capabilities":{"resume":false}}}`,
		`{"session":{"worktreeCleaned":true}}`, `{"session":{"accountFailureHold":true}}`,
		`{"session":{"caseExecution":{}}}`, `{"session":{"configState":"unknown"}}`,
	} {
		exec(t, pool, `UPDATE aib_cp_sessions SET meta=jsonb_set($1::jsonb || $2::jsonb,'{session}',
  ($1::jsonb->'session') || coalesce($2::jsonb->'session','{}')) WHERE id='active'`, ready, patch)
		blocked(req)
	}
	exec(t, pool, `UPDATE aib_cp_sessions SET meta=$1 WHERE id='active'`, ready)
	exec(t, pool, `INSERT INTO aib_cp_session_permissions(session_id,request_id,record) VALUES('active','approve','{}')`)
	blocked(req)
	exec(t, pool, `DELETE FROM aib_cp_session_permissions`)
	exec(t, pool, `INSERT INTO aib_cp_session_account_switches(operation_id,session_id,machine_id,instance_id,execution_epoch,status,resume_payload,updated_at)
 VALUES ('switch','active',$1,'original',1,'pending','{}',$2)`, node.MachineID, now)
	blocked(req)
	exec(t, pool, `UPDATE aib_cp_session_account_switches SET status='failed'`)
	exec(t, pool, `INSERT INTO aib_cp_commands(id,machine_id,instance_id,session_id,session_epoch,kind,record)
 VALUES('control',$1,'original','active',1,'interrupt','{}')`, node.MachineID)
	blocked(req)
	exec(t, pool, `UPDATE aib_cp_commands SET retired=true WHERE id='control'`)
	// The control-only fixture does not install the optional Scripts schema.
	exec(t, pool, `CREATE TABLE aib_script_runs(id text,worker_machine_id text,status text)`)
	exec(t, pool, `INSERT INTO aib_script_runs VALUES ('script',$1,'running')`, node.MachineID)
	blocked(req)
	exec(t, pool, `UPDATE aib_script_runs SET status='succeeded'`)
	cmd, _, err := r.QueueNodeUpdate(ctx, "owner", req, now)
	must(t, err)
	wire, err := r.PendingCommands(ctx, node, 10, now)
	must(t, err)
	if len(wire) != 1 || wire[0].ID != cmd.ID || !wire[0].ResumeAfterUpdate || wire[0].Payload["requireIdle"] != true || wire[0].Payload["force"] != false {
		t.Fatal("missing compatible update guard", wire)
	}
	_, err = r.AcknowledgeNodeUpdate(ctx, node, cmd.ID, fleet.CommandResult{Error: "already busy"}, now)
	must(t, err)
	req.RequireIdle = true
	req.Force = true
	forced, _, err := r.QueueNodeUpdate(ctx, "owner", req, now)
	must(t, err)
	if forced.ResumeAfterUpdate || forced.Payload["force"] != true {
		t.Fatal("force semantics lost")
	}
	_, err = r.AcknowledgeNodeUpdate(ctx, node, forced.ID, fleet.CommandResult{OK: true}, now)
	must(t, err)
	report.InstanceID = "replacement"
	report.Version = "v2"
	hb, err := r.Heartbeat(ctx, node.MachineID, node.Token, report, now.Add(time.Second))
	must(t, err)
	if hb.Machine.UpdateStatus != "idle" || pgValue[string](t, pool, `SELECT status FROM aib_cp_node_update_jobs WHERE command_id=$1`, cmd.ID) != "failed" ||
		pgValue[string](t, pool, `SELECT status FROM aib_cp_node_update_jobs WHERE command_id=$1`, forced.ID) != "succeeded" {
		t.Fatal("success must settle only the live attempt")
	}
}

func TestFleetPGNodeUpdateRecovery(t *testing.T) {
	pool := fresh(t)
	ctx := t.Context()
	r := fleetFor(t, pool)
	publishNodeFixture(t, r)
	for _, stage := range []string{"pending", "downloading", "restarting", "rolled-back"} {
		t.Run(stage, func(t *testing.T) {
			report := fleetReport(stage)
			n := enroll(t, r, "owner", stage, report)
			req := fleet.NodeUpdateRequest{MachineID: n.MachineID, Version: "v2", RequireIdle: true}
			cmd, _, err := r.QueueNodeUpdate(ctx, "owner", req, now)
			must(t, err)
			if stage != "pending" {
				_, err = r.NoteDownload(ctx, n, "v2", "linux/amd64", now)
				must(t, err)
			}
			if stage == "restarting" || stage == "rolled-back" {
				_, err = r.AcknowledgeNodeUpdate(ctx, n, cmd.ID, fleet.CommandResult{OK: true}, now)
				must(t, err)
			}
			state := func() string {
				return pgValue[string](t, pool, `SELECT status FROM aib_cp_node_update_jobs WHERE command_id=$1`, cmd.ID)
			}
			if stage == "rolled-back" {
				report.InstanceID = "rollback-instance"
				hb, err := r.Heartbeat(ctx, n.MachineID, n.Token, report, now.Add(time.Second))
				must(t, err)
				if state() != "failed" || hb.Machine.UpdateStatus != "failed" || hb.Machine.UpdateError == "" {
					t.Fatal("rollback reported as success")
				}
				return
			}
			fresh := now.Add(12 * time.Minute)
			_, err = r.Heartbeat(ctx, n.MachineID, n.Token, report, fresh)
			must(t, err)
			changes, err := r.ExpireNodeUpdates(ctx, fresh.Add(time.Second))
			must(t, err)
			if len(changes) > 0 || state() != stage {
				t.Fatal("live update was timed out")
			}
			expired := fresh.Add(11 * time.Minute)
			changes, err = r.ExpireNodeUpdates(ctx, expired)
			must(t, err)
			if state() != "failed" || len(changes) != 1 {
				t.Fatal("stalled update not reported", state(), changes)
			}
			changes, err = r.ExpireNodeUpdates(ctx, expired)
			must(t, err)
			if len(changes) != 0 {
				t.Fatal("timeout published twice")
			}
			hb, err := r.Heartbeat(ctx, n.MachineID, n.Token, report, expired)
			must(t, err)
			if hb.Machine.UpdateStatus != "failed" || hb.Machine.UpdateError == "" {
				t.Fatal("missing update failure")
			}
			wire, err := r.PendingCommands(ctx, n, 10, expired)
			must(t, err)
			if len(wire) != 0 {
				t.Fatal("expired update replayed")
			}
			req.Automatic = true
			_, _, err = r.QueueNodeUpdate(ctx, "owner", req, expired)
			status(t, err, "NODE_UPDATE_DEFERRED")
			report.InstanceID += "replacement"
			report.Version = "v2"
			hb, err = r.Heartbeat(ctx, n.MachineID, n.Token, report, expired.Add(time.Second))
			must(t, err)
			if state() != "succeeded" || hb.Machine.UpdateStatus != "idle" || hb.Machine.UpdateError != "" {
				t.Fatal("late heartbeat failed to reconcile")
			}
		})
	}
}
