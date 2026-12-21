package control_test

import (
	"context"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/control/fleet"
)

func TestFleetPGClusterStorageIdentity(t *testing.T) {
	pool := fresh(t)
	r := fleetFor(t, pool)
	ctx := t.Context()
	authorize := func(context.Context, pgx.Tx, string, string) error { return nil }
	temporary := fleet.ClusterConfig{DeviceResourceID: "device", Namespace: "agents", Image: "node:test", ImagePullPolicy: "IfNotPresent",
		ControllerURL: "https://controller.example.test", MaxReplicas: 2, IdleTTLSeconds: 60, WorkspaceStorage: "platform"}
	cluster, _, err := r.PutManagedMachine(ctx, "owner", fleet.ManagedMachine{Name: "cluster", Cluster: &temporary}, authorize, now)
	must(t, err)
	update := func(cfg fleet.ClusterConfig, want string) {
		t.Helper()
		changed, _, err := r.PutManagedMachine(ctx, "owner", fleet.ManagedMachine{
			ID: cluster.ID, Name: cluster.Name, ExpectedVersion: cluster.MetadataVersion, Cluster: &cfg,
		}, authorize, now)
		if want != "" {
			status(t, err, want)
			return
		}
		must(t, err)
		cluster = changed
	}

	pvc := temporary
	pvc.WorkspaceStorage, pvc.ExistingPVCName, pvc.StorageSizeGiB = "pvc", "reports", 20
	exec(t, pool, `INSERT INTO aib_cp_cluster_workers(cluster_id,worker_id,pod_name,phase,generation,updated_at)
		VALUES($1,'worker','pod','provisioning',1,$2)`, cluster.ID, now)
	setPhase := func(phase string) {
		t.Helper()
		exec(t, pool, `UPDATE aib_cp_cluster_workers SET phase=$2 WHERE cluster_id=$1`, cluster.ID, phase)
	}
	alias := temporary
	alias.WorkspaceStorage, alias.ExistingPVCName = "emptyDir", "ignored"
	update(alias, "")
	update(pvc, "CLUSTER_WORKERS_ACTIVE")
	setPhase("deleted")
	update(pvc, "")

	setPhase("ready")
	pvc.Image, pvc.MaxReplicas, pvc.StorageSizeGiB = "node:next", 5, 40
	update(pvc, "")
	renamed, moved, otherDevice := pvc, pvc, pvc
	renamed.ExistingPVCName, moved.Namespace, otherDevice.DeviceResourceID = "other-volume", "other", "second-device"
	update(temporary, "CLUSTER_WORKERS_ACTIVE")
	update(moved, "CLUSTER_WORKERS_ACTIVE")
	setPhase("draining")
	update(renamed, "CLUSTER_WORKERS_ACTIVE")
	setPhase("failed")
	update(otherDevice, "CLUSTER_WORKERS_ACTIVE")
	setPhase("deleted")

	exec(t, pool, `INSERT INTO aib_cp_workspaces(id,project_id,owner_id,machine_id,status,path,record)
		VALUES ('reports','project','owner',$1,'ready','/workspace/reports','{}')`, cluster.ID)
	for _, cfg := range []fleet.ClusterConfig{temporary, renamed, moved, otherDevice} {
		update(cfg, "CLUSTER_STORAGE_IN_USE")
	}
	pvc.MaxReplicas++
	update(pvc, "")
	exec(t, pool, `UPDATE aib_cp_workspaces SET deleted=true WHERE id='reports'`)
	update(renamed, "")

	// Archiving a session in the UI retains its data. A combined archive
	// contains workspace files, while a native-only archive still needs the PVC.
	exec(t, pool, `INSERT INTO aib_cp_sessions(id,owner_id,machine_id,status,archived_at,meta)
		VALUES('saved','owner',$1,'closed',$2,'{}')`, cluster.ID, now)
	exec(t, pool, `INSERT INTO aib_cp_session_archives(session_id,ciphertext,native_only)
		VALUES('saved',decode(repeat('00',30),'hex'),true)`)
	update(temporary, "CLUSTER_STORAGE_IN_USE")
	exec(t, pool, `INSERT INTO aib_cp_machines(id,owner_id,cluster_id,revoked,record)
		VALUES('retired-worker','owner',$1,true,'{}')`, cluster.ID)
	exec(t, pool, `UPDATE aib_cp_sessions SET machine_id='retired-worker' WHERE id='saved'`)
	update(pvc, "CLUSTER_STORAGE_IN_USE")
	exec(t, pool, `DELETE FROM aib_cp_sessions WHERE id='saved'`)
	exec(t, pool, `INSERT INTO aib_cp_sessions(id,owner_id,machine_id,status,meta)
		VALUES('combined','owner',$1,'closed','{}')`, cluster.ID)
	exec(t, pool, `INSERT INTO aib_cp_session_archives(session_id,ciphertext)
		VALUES('combined',decode(repeat('00',30),'hex'))`)
	update(temporary, "")
}
