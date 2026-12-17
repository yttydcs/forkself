package control_test

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/control/fleet"
	"github.com/yttydcs/forkself/controller/internal/control/remote"
	"github.com/yttydcs/forkself/controller/internal/control/sessions"
)

func TestControlPGDeferredClusterDispatch(t *testing.T) {
	pool := fresh(t)
	ctx := t.Context()
	svc := controlFor(t, pool, remote.New(pool))
	config := fleet.ClusterConfig{DeviceResourceID: "device", Namespace: "agents", Image: "node:test", ImagePullPolicy: "IfNotPresent",
		ControllerURL: "https://controller.example.test", MinReplicas: 1, MaxReplicas: 2, IdleTTLSeconds: 60, WorkspaceStorage: "emptyDir"}
	cluster, _, err := svc.Fleet.PutManagedMachine(ctx, "owner", fleet.ManagedMachine{Name: "cluster", Cluster: &config},
		func(context.Context, pgx.Tx, string, string) error { return nil }, now)
	must(t, err)
	exec(t, pool, "UPDATE aib_cp_machines SET instance_id='virtual-instance' WHERE id=$1", cluster.ID)
	cluster, err = svc.Fleet.Machine(ctx, "owner", cluster.ID, now)
	must(t, err)
	if cluster.InstanceID == "" {
		t.Fatal("expected a virtual cluster instance")
	}
	s, err := svc.StartAutomation(ctx, sessions.Start{
		OwnerID: "owner", MachineID: cluster.ID, HarnessID: "pi", DeferredCluster: true,
		Target:  sessions.Instance{MachineID: cluster.ID, InstanceID: cluster.InstanceID},
		Details: sessions.Details{Cwd: "/workspace"}, RuntimeEndpoint: config.ControllerURL,
		OpenPayload: map[string]any{"harnessId": "pi", "cwd": "/workspace"},
	}, now)
	must(t, err)
	if s.Status != "opening" || s.InstanceID != "" || s.WorkerMachineID != "" ||
		pgValue[bool](t, pool, "SELECT EXISTS(SELECT FROM aib_cp_session_slots WHERE id=$1)", s.ID) {
		t.Fatal("a queued session must not bind an execution instance or consume a slot")
	}
	lease, ok, err := svc.Fleet.ClaimReconciliation(ctx, now, time.Minute)
	must(t, err)
	if !ok {
		t.Fatal("expected a reconciliation lease")
	}
	plan, err := svc.Fleet.BuildReconcilePlan(ctx, lease, 1, now)
	must(t, err)
	if len(plan.Workers) != 1 {
		t.Fatal("expected one planned worker")
	}
	report := fleetReport("worker-instance")
	report.Capacity = 1
	report.Harnesses = []fleet.Harness{{ID: "pi", Name: "Pi", Protocol: "pi-rpc", Available: true}}
	worker, err := svc.Fleet.Register(ctx, plan.Workers[0].EnrollmentToken, "worker", report, now)
	must(t, err)
	prepare := func(context.Context, pgx.Tx, sessions.ClusterOpen, fleet.Machine, time.Time) (bool, error) {
		return true, nil
	}
	// A conflicting target must not silently consume the pending open.
	exec(t, pool, "UPDATE aib_cp_sessions SET instance_id=$2 WHERE id=$1", s.ID, cluster.InstanceID)
	status(t, svc.DispatchClusterSessions(ctx, prepare, now), "SESSION_CHANGED")
	if !pgValue[bool](t, pool, "SELECT EXISTS(SELECT FROM aib_cp_cluster_session_queue WHERE session_id=$1)", s.ID) {
		t.Fatal("dispatch lost a queued open on conflict")
	}
	exec(t, pool, "UPDATE aib_cp_sessions SET instance_id='' WHERE id=$1", s.ID)
	must(t, svc.DispatchClusterSessions(ctx, prepare, now))
	must(t, svc.DispatchClusterSessions(ctx, prepare, now))
	if pgValue[bool](t, pool, "SELECT EXISTS(SELECT FROM aib_cp_cluster_session_queue WHERE session_id=$1)", s.ID) {
		t.Fatal("successful dispatch did not consume the queued open")
	}
	node := sessions.Node{Instance: sessions.Instance{MachineID: worker.MachineID, InstanceID: report.InstanceID}, Token: worker.NodeToken}
	pending, err := svc.Sessions.Pending(ctx, node, 10, now)
	must(t, err)
	if len(pending) != 1 || pending[0].Type != "open" || pending[0].SessionID != s.ID || pending[0].Payload["harnessId"] != "pi" {
		t.Fatal("expected exactly one Pi open on the registered worker")
	}
}

func TestFleetPGClusterLeaseAndTargetedEnrollment(t *testing.T) {
	pool := fresh(t)
	r := fleetFor(t, pool)
	ctx := t.Context()
	authorize := func(_ context.Context, _ pgx.Tx, owner, device string) error {
		if owner != "owner" || device != "device" {
			t.Errorf("unscoped managed machine authorization %s %s", owner, device)
		}
		return nil
	}
	config := fleet.ClusterConfig{DeviceResourceID: "device", Namespace: "agents", Image: "node:test", ImagePullPolicy: "IfNotPresent",
		ControllerURL: "https://controller.example.test", MinReplicas: 1, MaxReplicas: 2, IdleTTLSeconds: 1, WorkspaceStorage: "emptyDir"}
	cluster, _, err := r.PutManagedMachine(ctx, "owner", fleet.ManagedMachine{Name: "cluster", Cluster: &config}, authorize, now)
	must(t, err)
	lease, ok, err := r.ClaimReconciliation(ctx, now, 10*time.Second)
	must(t, err)
	if !ok || lease.MachineID != cluster.ID {
		t.Fatalf("cluster lease %#v", lease)
	}
	_, ok, err = r.ClaimReconciliation(ctx, now, 10*time.Second)
	must(t, err)
	if ok {
		t.Fatal("two reconcilers claimed one cluster")
	}
	plan, err := r.BuildReconcilePlan(ctx, lease, 1, now)
	must(t, err)
	if len(plan.Workers) != 1 || plan.Workers[0].EnrollmentToken == "" {
		t.Fatalf("worker plan %#v", plan)
	}
	retry, err := r.BuildReconcilePlan(ctx, lease, 1, now)
	must(t, err)
	if len(retry.Workers) != 1 || retry.Workers[0].Worker.WorkerID != plan.Workers[0].Worker.WorkerID ||
		retry.Workers[0].EnrollmentToken != plan.Workers[0].EnrollmentToken {
		t.Fatal("reconciliation duplicated provisioning")
	}
	report := fleetReport("worker-1")
	report.Capacity = 1
	worker, err := r.Register(ctx, plan.Workers[0].EnrollmentToken, "worker", report, now)
	must(t, err)
	if got := pgValue[string](t, pool, "SELECT machine_id FROM aib_cp_cluster_workers WHERE cluster_id=$1", cluster.ID); got != worker.MachineID {
		t.Fatalf("worker bound to %q", got)
	}
	config.MinReplicas = 0
	changed, _, err := r.PutManagedMachine(ctx, "owner", fleet.ManagedMachine{ID: cluster.ID, Name: "cluster", ExpectedVersion: cluster.MetadataVersion,
		Cluster: &config}, authorize, now.Add(time.Second))
	must(t, err)
	if changed.MetadataVersion != cluster.MetadataVersion+1 {
		t.Fatal("config update did not advance revision")
	}
	_, err = r.CompleteReconciliation(ctx, lease, fleet.ReconcileOutcome{Status: json.RawMessage(`{}`)}, now.Add(time.Minute), now.Add(2*time.Second))
	status(t, err, "ACK_STALE")
	lease, ok, err = r.ClaimReconciliation(ctx, now.Add(3*time.Second), time.Minute)
	must(t, err)
	if !ok || lease.Generation <= 1 {
		t.Fatalf("replacement lease %#v", lease)
	}
	scaled, err := r.BuildReconcilePlan(ctx, lease, 0, now.Add(3*time.Second))
	must(t, err)
	if len(scaled.Workers) != 1 || !scaled.Workers[0].Remove {
		t.Fatalf("idle worker was not retired %#v", scaled)
	}
	outcome, err := r.CompleteReconciliation(ctx, lease, fleet.ReconcileOutcome{Status: json.RawMessage(`{"readyReplicas":0}`),
		RemovedWorkers: []string{scaled.Workers[0].Worker.WorkerID}}, now.Add(time.Minute), now.Add(4*time.Second))
	must(t, err)
	if len(outcome.Retired) != 1 || outcome.Retired[0].MachineID != worker.MachineID {
		t.Fatalf("worker retirement %#v", outcome)
	}
	_, err = pool.Exec(ctx, `INSERT INTO aib_cp_cluster_workers(cluster_id,worker_id,pod_name,phase,generation,updated_at)
		VALUES($1,'failed-worker','failed-pod','failed',$2,$3)`, cluster.ID, lease.Generation, now)
	must(t, err)
	workers, err := r.ClusterWorkers(ctx, cluster.ID, now.Add(4*time.Second))
	must(t, err)
	if len(workers) != 1 || workers[0].Phase != "error" || !workers[0].CreatedAt.Equal(now) {
		t.Fatalf("unexpected failed worker summary: %+v", workers)
	}

	k8s := fleet.K8sNodeConfig{DeviceResourceID: "device", Namespace: "agents", Image: "node:test", ImagePullPolicy: "IfNotPresent",
		ControllerURL: "https://controller.example.test", Capacity: 3, StorageSizeGiB: 10}
	static, _, err := r.PutManagedMachine(ctx, "owner", fleet.ManagedMachine{Name: "static", Node: &k8s}, authorize, now.Add(4*time.Second))
	must(t, err)
	lease, ok, err = r.ClaimReconciliation(ctx, now.Add(4*time.Second), time.Minute)
	must(t, err)
	if !ok || lease.MachineID != static.ID {
		t.Fatalf("static Node lease %#v", lease)
	}
	plan, err = r.BuildReconcilePlan(ctx, lease, 0, now.Add(4*time.Second))
	must(t, err)
	node, err := r.Register(ctx, plan.EnrollmentToken, "static-node", fleetReport("static-1"), now.Add(4*time.Second))
	must(t, err)
	if node.MachineID != static.ID {
		t.Fatalf("targeted enrollment created %s instead of %s", node.MachineID, static.ID)
	}
}
