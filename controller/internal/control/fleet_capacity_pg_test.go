package control_test

import (
	"context"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/contract"
	"github.com/yttydcs/forkself/controller/internal/control/fleet"
	"github.com/yttydcs/forkself/controller/internal/control/remote"
	"github.com/yttydcs/forkself/controller/internal/control/sessions"
)

func TestControlPGClusterDispatchCapacity(t *testing.T) {
	for _, tc := range []struct {
		name  string
		bound bool
		max   int
	}{
		{"offline", false, 3},
		{"idle_bound", true, 3},
		{"offline_at_limit", false, 1},
		{"idle_bound_at_limit", true, 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			pool := fresh(t)
			ctx := t.Context()
			svc := controlFor(t, pool, remote.New(pool))
			config := fleet.ClusterConfig{DeviceResourceID: "device", Namespace: "agents", Image: "node:test", ImagePullPolicy: "IfNotPresent",
				ControllerURL: "https://controller.example.test", MinReplicas: 1, MaxReplicas: tc.max, IdleTTLSeconds: 120, WorkspaceStorage: "pvc", StorageSizeGiB: 20}
			cluster, _, err := svc.Fleet.PutManagedMachine(ctx, "owner", fleet.ManagedMachine{Name: "cluster", Cluster: &config},
				func(context.Context, pgx.Tx, string, string) error { return nil }, now)
			must(t, err)
			lease, ok, err := svc.Fleet.ClaimReconciliation(ctx, now, 10*time.Minute)
			must(t, err)
			if !ok {
				t.Fatal("could not acquire cluster lease")
			}
			plan := func(ts time.Time) fleet.ReconcilePlan {
				t.Helper()
				demand := pgValue[int](t, pool, "SELECT count(*) FROM aib_cp_sessions WHERE machine_id=$1 AND archived_at IS NULL AND status IN('opening','running','waiting_permission','closing')", cluster.ID)
				p, err := svc.Fleet.BuildReconcilePlan(ctx, lease, demand, ts)
				must(t, err)
				return p
			}
			register := func(p fleet.ReconcilePlan, instance string, ts time.Time) (sessions.Node, fleet.NodeReport) {
				t.Helper()
				if len(p.Workers) != 1 || p.Workers[0].EnrollmentToken == "" || len(p.Reclaim) != 0 {
					t.Fatalf("expected one provision, got %d actions and %d reclaims", len(p.Workers), len(p.Reclaim))
				}
				report := fleetReport(instance)
				report.Capacity = 1
				report.Harnesses = []fleet.Harness{{ID: "pi", Name: "Pi", Protocol: "pi-rpc", Available: true, Capabilities: fleet.Capabilities{Resume: true}}}
				w, err := svc.Fleet.Register(ctx, p.Workers[0].EnrollmentToken, "worker", report, ts)
				must(t, err)
				return sessions.Node{Instance: sessions.Instance{MachineID: w.MachineID, InstanceID: instance}, Token: w.NodeToken}, report
			}
			node, report := register(plan(now), "worker-1", now)
			request := func(ts time.Time) string {
				t.Helper()
				s, err := svc.StartAutomation(ctx, sessions.Start{OwnerID: "owner", MachineID: cluster.ID, HarnessID: "pi", DeferredCluster: true,
					Target:  sessions.Instance{MachineID: cluster.ID, InstanceID: cluster.InstanceID},
					Details: sessions.Details{Cwd: "/workspace"}, RuntimeEndpoint: config.ControllerURL,
					OpenPayload: map[string]any{"harnessId": "pi", "cwd": "/workspace"}}, ts)
				must(t, err)
				return s.ID
			}
			dispatch := func(ts time.Time) {
				t.Helper()
				must(t, svc.DispatchClusterSessions(ctx, func(context.Context, pgx.Tx, sessions.ClusterOpen, fleet.Machine, time.Time) (bool, error) {
					return true, nil
				}, ts))
			}
			heartbeat := func(ts time.Time) {
				t.Helper()
				if tc.bound {
					_, err := svc.Fleet.Heartbeat(ctx, node.MachineID, node.Token, report, ts)
					must(t, err)
				}
			}
			if tc.bound {
				first := request(now)
				dispatch(now)
				cmds, err := svc.Sessions.Pending(ctx, node, 10, now)
				must(t, err)
				if len(cmds) != 1 || cmds[0].Type != "open" || cmds[0].SessionID != first {
					t.Fatal("baseline open failed")
				}
				_, err = svc.Sessions.Acknowledge(ctx, node, sessions.ACK{CommandID: cmds[0].ID, CommandResult: sessions.CommandResult{OK: true}}, noACK, now)
				must(t, err)
				_, err = svc.Sessions.Append(ctx, node, first, sessions.Ingest{Events: []contract.IncomingEvent{{EventID: "native_pi", Type: "native_session", Data: map[string]any{"nativeSessionId": "thread_live"}}}}, now)
				must(t, err)
				report.ActiveSessionIDs = []string{first}
			}
			ts := now.Add(time.Minute)
			heartbeat(ts)
			if p := plan(ts); p.Desired != 1 || len(p.Workers)+len(p.Reclaim) != 0 {
				t.Fatal("no extra capacity or eviction needed without queued work")
			}
			next := request(ts)
			dispatch(ts)
			if !pgValue[bool](t, pool, "SELECT EXISTS(SELECT FROM aib_cp_cluster_session_queue WHERE session_id=$1)", next) {
				t.Fatal("unavailable worker consumed the queued open")
			}
			p := plan(ts)
			if tc.max == 1 {
				if p.Desired != 1 || len(p.Workers)+len(p.Reclaim) != 0 {
					t.Fatal("should wait for the idle TTL at the replica limit")
				}
				ts = now.Add(3 * time.Minute)
				heartbeat(ts)
				p = plan(ts)
				if tc.bound {
					if len(p.Workers) != 0 || len(p.Reclaim) != 1 || p.Reclaim[0].MachineID != node.MachineID {
						t.Fatal("expected an orderly reclaim before pod removal")
					}
					_, err := svc.Sessions.ReclaimClusterWorker(ctx, node.MachineID, ts)
					must(t, err)
					if retry := plan(ts); len(retry.Workers)+len(retry.Reclaim) != 0 {
						t.Fatal("pending archive must retain its pod and replica slot")
					}
					cmds, err := svc.Sessions.Pending(ctx, node, 10, ts)
					must(t, err)
					if len(cmds) != 1 || cmds[0].Type != "reclaim" || cmds[0].SessionID != report.ActiveSessionIDs[0] {
						t.Fatal("expected one reclaim command for the original session")
					}
					_, err = svc.Sessions.PutArchive(ctx, node, cmds[0].SessionID, []byte{0x1f, 0x8b, 0x08}, ts)
					must(t, err)
					_, err = svc.Sessions.Acknowledge(ctx, node, sessions.ACK{CommandID: cmds[0].ID, CommandResult: sessions.CommandResult{OK: true}}, noACK, ts)
					must(t, err)
					p = plan(ts)
				}
				if len(p.Workers) != 1 || !p.Workers[0].Remove || p.Workers[0].Worker.MachineID != node.MachineID {
					t.Fatal("expected the old worker to retire before replacement")
				}
				outcome := fleet.ReconcileOutcome{Status: []byte(`{}`), RemovedWorkers: []string{p.Workers[0].Worker.WorkerID}}
				_, err = svc.Fleet.CompleteReconciliation(ctx, lease, outcome, ts.Add(time.Second), ts)
				must(t, err)
				ts = ts.Add(time.Second)
				lease, ok, err = svc.Fleet.ClaimReconciliation(ctx, ts, time.Minute)
				must(t, err)
				if !ok {
					t.Fatal("could not claim lease after confirmed exit")
				}
				p = plan(ts)
			}
			want := min(2, tc.max)
			if p.Desired != want || len(p.Workers) != 1 || p.Workers[0].EnrollmentToken == "" {
				t.Fatalf("one queued open requires one more worker, desired=%d actions=%d", p.Desired, len(p.Workers))
			}
			if retry := plan(ts); len(retry.Workers) != 1 || retry.Workers[0].EnrollmentToken != p.Workers[0].EnrollmentToken {
				t.Fatal("repeated reconciliation duplicated pending capacity")
			}
			second, _ := register(p, "worker-2", ts)
			if ready := plan(ts); ready.Desired != want || len(ready.Workers)+len(ready.Reclaim) != 0 {
				t.Fatal("registered capacity should cover the queue")
			}
			dispatch(ts)
			dispatch(ts)
			if pgValue[int](t, pool, "SELECT count(*) FROM aib_cp_commands WHERE session_id=$1 AND machine_id=$2 AND kind='open' AND NOT retired", next, second.MachineID) != 1 ||
				pgValue[bool](t, pool, "SELECT EXISTS(SELECT FROM aib_cp_cluster_session_queue WHERE session_id=$1)", next) {
				t.Fatal("expected exactly one open on the second worker and an empty queue")
			}
			if assigned := plan(ts); assigned.Desired != 1 || len(assigned.Workers)+len(assigned.Reclaim) != 0 {
				t.Fatal("bound demand should not trigger another provision")
			}
		})
	}
}
