package control_test

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/contract"
	"github.com/yttydcs/forkself/controller/internal/control/fleet"
	"github.com/yttydcs/forkself/controller/internal/control/remote"
	"github.com/yttydcs/forkself/controller/internal/control/sessions"
)

func TestControlPGDeferredClusterDispatch(t *testing.T) {
	for _, storage := range []string{"emptyDir", "platform", "pvc"} {
		t.Run(storage, func(t *testing.T) { testDeferredClusterDispatch(t, storage) })
	}
}

func testDeferredClusterDispatch(t *testing.T, storage string) {
	pool := fresh(t)
	ctx := t.Context()
	svc := controlFor(t, pool, remote.New(pool))
	config := fleet.ClusterConfig{DeviceResourceID: "device", Namespace: "agents", Image: "node:test", ImagePullPolicy: "IfNotPresent",
		ControllerURL: "https://controller.example.test", MinReplicas: 1, MaxReplicas: 2, IdleTTLSeconds: 60, WorkspaceStorage: storage, StorageSizeGiB: 20}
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
	payload := pending[0].Payload
	if payload["persistArchive"] != true || (payload["archiveMode"] == "native_only") != (storage == "pvc") {
		t.Fatal("personal session did not follow the bound worker's storage policy")
	}
	_, err = svc.Sessions.PutArchive(ctx, node, s.ID, []byte{0x1f, 0x8b, 0x08}, now)
	must(t, err)
	if pgValue[bool](t, pool, "SELECT native_only FROM aib_cp_session_archives WHERE session_id=$1", s.ID) != (storage == "pvc") {
		t.Fatal("archive was recorded with a different scope from its open")
	}
	large := make([]byte, (32<<20)+1)
	copy(large, []byte{0x1f, 0x8b, 0x08})
	_, err = svc.Sessions.PutArchive(ctx, node, s.ID, large, now)
	if storage != "pvc" {
		var problem *contract.Problem
		if !errors.As(err, &problem) || problem.Status != 413 {
			t.Fatalf("expected oversized combined archive to be rejected, got %v", err)
		}
		raw, err := svc.Sessions.Archive(ctx, node, s.ID)
		must(t, err)
		if !bytes.Equal(raw, large[:3]) {
			t.Fatal("oversized write replaced the last usable archive")
		}
		return
	}
	must(t, err)
	raw, err := svc.Sessions.Archive(ctx, node, s.ID)
	must(t, err)
	if !bytes.Equal(raw, large) {
		t.Fatal("large native history lost in transit")
	}
	// An account switch resumes on the same worker. Replay an open from an
	// earlier restoration and ensure it cannot overwrite more recent history.
	_, err = svc.Sessions.Acknowledge(ctx, node, sessions.ACK{CommandID: pending[0].ID, CommandResult: sessions.CommandResult{OK: true}}, noACK, now)
	must(t, err)
	_, err = svc.Sessions.Append(ctx, node, s.ID, sessions.Ingest{Events: []contract.IncomingEvent{
		{EventID: "native_pi", Type: "native_session", Data: map[string]any{"nativeSessionId": "thread_live"}},
	}}, now)
	must(t, err)
	must(t, pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
		sw := sessions.AccountSwitch{OperationID: "switch_test", SessionID: s.ID, ExpectedEpoch: s.ExecutionEpoch, Target: node.Instance,
			ResumePayload: map[string]any{"harnessId": "pi", "cwd": "/workspace", "resumeSessionId": "thread_live", "restoreArchive": true, "createDirectory": true},
			Continuation:  map[string]any{"text": "continue"}}
		if err := svc.Sessions.ReserveAccountSwitchTx(ctx, tx, sw, now); err != nil {
			return err
		}
		_, err := svc.Sessions.FinishAccountSwitchTx(ctx, tx, sw.OperationID, node.Instance, true, now)
		return err
	}))
	resumed, err := svc.Sessions.Pending(ctx, node, 10, now)
	must(t, err)
	if len(resumed) != 1 || resumed[0].Type != "open" {
		t.Fatal("missing account switch open")
	}
	fresh := resumed[0].Payload
	if fresh["archiveMode"] != "native_only" || fresh["persistArchive"] != true || fresh["resumeSessionId"] != "thread_live" || fresh["restoreArchive"] != nil || fresh["createDirectory"] != nil {
		t.Fatal("account switch replayed a stale archive or lost the PVC policy")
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
