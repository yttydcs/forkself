package control_test

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/yttydcs/forkself/controller/internal/control/fleet"
	"github.com/yttydcs/forkself/controller/internal/crypto"
)

func fleetFor(t *testing.T, pool *pgxpool.Pool) *fleet.Repository {
	t.Helper()
	keys, err := crypto.OpenMasterKeyring(t.Context(), pool, "test-only-fleet-envelope-key", "", now)
	must(t, err)
	codec, err := keys.DomainAEAD("fleet-operations-v1")
	must(t, err)
	return fleet.New(pool, pool, codec)
}

func fleetReport(instance string) fleet.NodeReport {
	return fleet.NodeReport{InstanceID: instance, OS: "linux", Arch: "amd64", Version: "v1", Capacity: 3,
		Roots: []string{"/workspace"}, Harnesses: []fleet.Harness{{ID: "codex", Name: "Codex", Protocol: "codex-app-server", Available: true,
			Capabilities: fleet.Capabilities{Inspect: true}}},
		AccountSync: true, ResourceSync: true, SessionConfig: true, MachineSettings: true,
		AIBRuntime: true, SelfUpdate: true, SelfUpdateMode: "binary"}
}

func enroll(t *testing.T, r *fleet.Repository, owner, name string, report fleet.NodeReport) fleet.Node {
	t.Helper()
	ticket, err := r.IssueEnrollment(t.Context(), owner, name, time.Hour, now)
	must(t, err)
	result, err := r.Register(t.Context(), ticket.Token, name, report, now)
	must(t, err)
	return fleet.Node{Instance: fleet.Instance{MachineID: result.MachineID, InstanceID: report.InstanceID}, Token: result.NodeToken}
}

func TestFleetPGEnrollmentHeartbeatAndRowIsolation(t *testing.T) {
	pool := fresh(t)
	r := fleetFor(t, pool)
	ctx := t.Context()
	owner := "owner"
	report := fleetReport("instance-1")
	enrollment, err := r.IssueEnrollment(ctx, owner, "shared", time.Hour, now)
	must(t, err)
	type registered struct {
		node fleet.Registration
		err  error
	}
	arrivals := make(chan registered, 8)
	start := make(chan struct{})
	for range 8 {
		go func() {
			<-start
			node, err := r.Register(ctx, enrollment.Token, "shared", report, now)
			arrivals <- registered{node, err}
		}()
	}
	close(start)
	count := 0
	var first fleet.Node
	for range 8 {
		out := <-arrivals
		if out.err != nil {
			status(t, out.err, "ENROLLMENT_INVALID")
			continue
		}
		count++
		first = fleet.Node{Instance: fleet.Instance{MachineID: out.node.MachineID, InstanceID: report.InstanceID}, Token: out.node.NodeToken}
	}
	if count != 1 || pgValue[int](t, pool, "SELECT count(*) FROM aib_cp_machines") != 1 ||
		pgValue[int](t, pool, "SELECT count(*) FROM aib_cp_machine_instances") != 1 {
		t.Fatalf("enrollment winners=%d", count)
	}
	if pgValue[string](t, pool, "SELECT token_hash FROM aib_cp_machines WHERE id=$1", first.MachineID) == first.Token {
		t.Fatal("Node credential was stored in plaintext")
	}
	second := enroll(t, r, owner, "second", report)
	report.Resources = &fleet.MachineResources{CPUModel: "sample", LogicalCPUCount: 12, SampledAt: now.Add(time.Second)}
	lock, err := pool.Begin(ctx)
	must(t, err)
	defer lock.Rollback(ctx)
	_, err = lock.Exec(ctx, "UPDATE aib_cp_machines SET version=version WHERE id=$1", first.MachineID)
	must(t, err)
	stalled := make(chan error, 1)
	go func() {
		_, err := r.Heartbeat(ctx, first.MachineID, first.Token, report, now.Add(time.Second))
		stalled <- err
	}()
	parallel, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	hb, err := r.Heartbeat(parallel, second.MachineID, second.Token, report, now.Add(time.Second))
	must(t, err)
	if len(hb.Changes) != 0 || hb.Machine.Resources.LogicalCPUCount != 12 {
		t.Fatalf("telemetry caused an entity change %#v", hb)
	}
	updated, changes, err := r.UpdateMetadata(parallel, owner, second.MachineID, hb.Machine.MetadataVersion,
		fleet.Metadata{Name: "renamed", Description: "independent"}, now.Add(time.Second))
	must(t, err)
	if updated.Name != "renamed" || len(changes) != 1 || string(changes[0].MachineID) != second.MachineID {
		t.Fatalf("metadata %#v %#v", updated, changes)
	}
	select {
	case err := <-stalled:
		t.Fatalf("same machine write did not wait for its row: %v", err)
	case <-time.After(80 * time.Millisecond):
	}
	must(t, lock.Commit(ctx))
	must(t, <-stalled)
	next := fleetReport("instance-2")
	hb, err = r.Heartbeat(ctx, first.MachineID, first.Token, next, now.Add(2*time.Second))
	must(t, err)
	if hb.Retired == nil || *hb.Retired != first.Instance || hb.Machine.InstanceID != next.InstanceID || len(hb.Changes) != 1 {
		t.Fatalf("rollover %#v", hb)
	}
	_, err = r.Heartbeat(ctx, first.MachineID, first.Token, report, now.Add(3*time.Second))
	status(t, err, "INSTANCE_CHANGED")
	_, err = r.Authenticate(ctx, first, now.Add(3*time.Second))
	status(t, err, "INSTANCE_CHANGED")
	first.InstanceID = next.InstanceID
	current, err := r.Authenticate(ctx, first, now.Add(3*time.Second))
	must(t, err)
	if !current.Online || current.InstanceID != "instance-2" {
		t.Fatalf("current machine %#v", current)
	}
	m, err := r.Machine(ctx, owner, second.MachineID, now.Add(time.Minute))
	must(t, err)
	if m.Online {
		t.Fatal("stale heartbeat reported online")
	}
	_, err = r.Revoke(ctx, owner, first.MachineID, now.Add(3*time.Second))
	must(t, err)
	_, err = r.Heartbeat(ctx, first.MachineID, first.Token, next, now.Add(4*time.Second))
	status(t, err, "UNAUTHORIZED")
}

func TestFleetPGOwnerProjectCatalogScope(t *testing.T) {
	pool := fresh(t)
	r := fleetFor(t, pool)
	ctx := t.Context()
	n := enroll(t, r, "owner", "catalog", fleetReport("catalog-1"))
	exec(t, pool, `INSERT INTO aib_cp_projects(id,owner_id,record,created_at)
        VALUES ('p','owner','{}',now()),('other','other','{}',now());
        INSERT INTO aib_cp_project_members VALUES ('p','owner','owner',now()),('other','other','owner',now())`)
	request := fleet.InspectionRequest{MachineID: n.MachineID, HarnessID: "codex", Kind: "catalog",
		ProjectID: "p", RefreshPolicy: "auto", ExpiresAt: now.Add(time.Minute)}
	check := func(cwd, scope, code string) {
		t.Helper()
		request.Cwd = cwd
		_, cmd, _, err := r.QueueInspection(ctx, "owner", request, now)
		if code != "" {
			status(t, err, code)
			return
		}
		must(t, err)
		if cmd.Payload["scopeCwd"] != scope || cmd.Payload["cwd"] != cwd || cmd.Payload["projectId"] != request.ProjectID {
			t.Fatalf("unexpected catalog scope %#v", cmd.Payload)
		}
	}
	const managed = "/workspace/.aib-workspaces/projects/p"
	check(managed, managed, "")
	check(managed+"/sub", "", "PROJECT_DIRECTORY_DENIED")
	check("/workspace/.aib-workspaces/projects/other", "", "PROJECT_DIRECTORY_DENIED")
	request.ProjectID = "other"
	check("/workspace/.aib-workspaces/projects/other", "", "PROJECT_DIRECTORY_DENIED")
	request.ProjectID, request.RefreshPolicy = "p", "force"
	exec(t, pool, `INSERT INTO aib_cp_workspaces(id,project_id,owner_id,machine_id,status,path,record)
        VALUES ('main','p','owner',$1,'ready','/workspace/main','{"workspace":{"kind":"main"}}'),
               ('stale','p','owner',$1,'failed','/workspace/stale','{}'),
               ('outside','p','owner',$1,'ready','/outside','{}')`, n.MachineID)
	exec(t, pool, `INSERT INTO aib_cp_locations(id,project_id,machine_id,record)
        VALUES ('attached','p',$1,'{"cwd":"/workspace/attached"}')`, n.MachineID)
	check("/workspace/main", "/workspace/main", "")
	check("/workspace/attached", "/workspace/attached", "")
	check("/workspace/main/sub", "", "PROJECT_DIRECTORY_DENIED")
	check("/workspace/stale", "", "PROJECT_DIRECTORY_DENIED")
	check("/outside", "", "ROOT_DENIED")
	check(managed, "", "PROJECT_DIRECTORY_DENIED")
	check("", "", "PROJECT_DIRECTORY_DENIED")
	exec(t, pool, "DELETE FROM aib_cp_project_members WHERE user_id='owner'")
	check("/workspace/main", "", "PROJECT_DIRECTORY_DENIED")
}

func TestFleetPGOwnerProjectNativeInspectionScope(t *testing.T) {
	pool := fresh(t)
	r := fleetFor(t, pool)
	ctx := t.Context()
	n := enroll(t, r, "owner", "native", fleetReport("native-1"))
	exec(t, pool, `INSERT INTO aib_cp_projects(id,owner_id,record,created_at) VALUES ('p','owner','{}',now());
        INSERT INTO aib_cp_project_members VALUES ('p','owner','owner',now())`)
	exec(t, pool, `INSERT INTO aib_cp_workspaces(id,project_id,owner_id,machine_id,status,path,record)
        VALUES ('main','p','owner',$1,'ready','/workspace/main','{}'),
               ('stale','p','owner',$1,'failed','/workspace/stale','{}')`, n.MachineID)
	exec(t, pool, `INSERT INTO aib_cp_locations(id,project_id,machine_id,record)
        VALUES ('attached','p',$1,'{"cwd":"/workspace/attached"}')`, n.MachineID)
	for _, kind := range []string{"native_sessions", "native_session"} {
		req := fleet.InspectionRequest{MachineID: n.MachineID, HarnessID: "codex", Kind: kind,
			Cwd: "/workspace", ExpiresAt: now.Add(time.Minute)}
		if kind == "native_session" {
			req.NativeSessionID = "native-1"
		}
		_, cmd, _, err := r.QueueInspection(ctx, "owner", req, now)
		must(t, err)
		if cmd.Payload["projectId"] != nil || cmd.Payload["scopeCwd"] != nil {
			t.Fatalf("%s without project got a scope %#v", kind, cmd.Payload)
		}
		req.ProjectID = "p"
		for _, cwd := range []string{"/workspace/main", "/workspace/attached"} {
			req.Cwd = cwd
			_, cmd, _, err = r.QueueInspection(ctx, "owner", req, now)
			must(t, err)
			if cmd.Payload["scopeCwd"] != cwd || cmd.Payload["cwd"] != cwd || cmd.Payload["projectId"] != "p" || cmd.Payload["kind"] != kind {
				t.Fatalf("unexpected native inspection scope %#v", cmd.Payload)
			}
		}
		for _, cwd := range []string{"", "/workspace/main/sub", "/workspace/stale", "/workspace/unknown"} {
			req.Cwd = cwd
			_, _, _, err = r.QueueInspection(ctx, "owner", req, now)
			status(t, err, "PROJECT_DIRECTORY_DENIED")
		}
	}
	exec(t, pool, "DELETE FROM aib_cp_project_members WHERE user_id='owner'")
	_, _, _, err := r.QueueInspection(ctx, "owner", fleet.InspectionRequest{MachineID: n.MachineID, HarnessID: "codex",
		Kind: "native_sessions", ProjectID: "p", Cwd: "/workspace/main", ExpiresAt: now.Add(time.Minute)}, now)
	status(t, err, "PROJECT_DIRECTORY_DENIED")
}

func TestFleetPGWindowsProjectCatalogScope(t *testing.T) {
	pool := fresh(t)
	r := fleetFor(t, pool)
	ctx := t.Context()
	report := fleetReport("windows-1")
	report.OS, report.Roots = "windows", []string{`C:\Projects\`}
	n := enroll(t, r, "owner", "catalog", report)
	exec(t, pool, `INSERT INTO aib_cp_projects(id,owner_id,record,created_at) VALUES ('p','other','{}',now());
        INSERT INTO aib_cp_project_members VALUES ('p','owner','editor',now())`)
	req := fleet.InspectionRequest{MachineID: n.MachineID, HarnessID: "codex", Kind: "catalog",
		ProjectID: "p", Cwd: `C:\Projects\.aib-workspaces\projects\p`, ExpiresAt: now.Add(time.Minute)}
	_, cmd, _, err := r.QueueInspection(ctx, "owner", req, now)
	must(t, err)
	if cmd.Payload["scopeCwd"] != req.Cwd {
		t.Fatalf("managed Windows scope %#v", cmd.Payload)
	}
	for _, kind := range []string{"native_sessions", "native_session"} {
		req.Kind = kind
		_, _, _, err = r.QueueInspection(ctx, "owner", req, now)
		status(t, err, "PROJECT_DIRECTORY_DENIED")
	}
	const attached = `C:\Projects\Main`
	exec(t, pool, `INSERT INTO aib_cp_workspaces(id,project_id,owner_id,machine_id,status,path,record)
        VALUES ('main','p','owner',$1,'ready',$2,'{}')`, n.MachineID, attached)
	req.Cwd = "c:/projects/main"
	for _, kind := range []string{"native_sessions", "native_session", "catalog"} {
		req.Kind = kind
		_, cmd, _, err = r.QueueInspection(ctx, "owner", req, now)
		must(t, err)
		if cmd.Payload["scopeCwd"] != attached {
			t.Fatalf("attached Windows scope %#v", cmd.Payload)
		}
	}
	req.Kind, req.Cwd = "catalog", `C:\Projects\case-worktree`
	_, _, _, err = r.QueueInspection(ctx, "owner", req, now)
	status(t, err, "PROJECT_DIRECTORY_DENIED")
	tx, err := pool.Begin(ctx)
	must(t, err)
	defer tx.Rollback(ctx)
	_, cmd, _, err = r.QueueCaseCatalogTx(ctx, tx, "owner", req, now)
	must(t, err)
	if cmd.Payload["scopeCwd"] != req.Cwd || cmd.Payload["forceRefresh"] != true {
		t.Fatalf("internal Case catalog scope %#v", cmd.Payload)
	}
}

func TestFleetPGHarnessPluginCatalogLifecycle(t *testing.T) {
	pool := fresh(t)
	r := fleetFor(t, pool)
	ctx := t.Context()
	report := fleetReport("plugin-catalog")
	report.Harnesses = append(report.Harnesses, fleet.Harness{ID: "sample", Name: "Sample", Protocol: "acp", PluginVersion: "1", Available: true, Capabilities: fleet.Capabilities{Inspect: true}})
	n := enroll(t, r, "owner", "plugin-catalog", report)
	req := fleet.InspectionRequest{MachineID: n.MachineID, HarnessID: "sample", Kind: "catalog", Cwd: "/workspace", RefreshPolicy: "force", ExpiresAt: now.Add(time.Minute)}
	queue := func(request fleet.InspectionRequest) fleet.Inspection {
		t.Helper()
		op, cmd, _, err := r.QueueInspection(ctx, "owner", request, now)
		must(t, err)
		if cmd.ID == "" {
			t.Fatal("unexpected machine cache hit")
		}
		return op
	}
	const models = `{"kind":"catalog","capabilities":{"models":true},"models":[{"id":"m","name":"Example","configOptions":[]}],"defaultModelId":"m"}`
	const commands = `{"kind":"catalog","catalog":{"state":"ready"},"capabilities":{"commands":true,"models":false,"modelSelection":false},"models":[],"tokens":[{"kind":"command","prefix":"/","name":"project-only","insertText":"/project-only"}]}`
	ack := func(op fleet.Inspection, result string) (fleet.Inspection, error) {
		got, _, err := r.AcknowledgeInspection(ctx, n, fleet.InspectionACK{CommandID: op.ID, Outcome: fleet.CommandResult{OK: true}, Result: json.RawMessage(result)}, now)
		return got, err
	}
	finish := func(op fleet.Inspection, result string, applied bool) {
		t.Helper()
		got, err := ack(op, result)
		must(t, err)
		if got.Applied != applied {
			t.Fatalf("applied=%v for generation %d observation %d", got.Applied, op.Generation, op.ObservationSeq)
		}
	}
	assertEmpty := func(generation, seq int64, invalidated bool) {
		t.Helper()
		c, err := r.Catalog(ctx, n.MachineID, req.HarnessID)
		must(t, err)
		if c.Generation != generation || c.BaseSeq != seq || c.Invalidated != invalidated || len(c.Snapshot) != 0 || c.FetchedAt != "" {
			t.Fatalf("unexpected machine catalog %#v", c)
		}
		if pgValue[int](t, pool, "SELECT count(*) FROM aib_cp_catalog_models WHERE machine_id=$1 AND harness_id=$2", n.MachineID, req.HarnessID) != 0 {
			t.Fatal("stale model options")
		}
	}
	options := req
	options.ModelID = "m"
	finish(queue(req), models, true)
	finish(queue(options), models, true)
	old := queue(req)
	report.Harnesses[1].PluginVersion = "2"
	_, err := r.Heartbeat(ctx, n.MachineID, n.Token, report, now)
	must(t, err)
	finish(old, models, false)
	assertEmpty(old.Generation+1, 0, true)

	finish(queue(req), models, true)
	oldCommands := queue(req)
	finish(queue(options), models, true)
	finish(oldCommands, commands, false)
	older, recent := queue(req), queue(req)
	finish(recent, commands, true)
	finish(older, models, false)
	assertEmpty(recent.Generation, recent.ObservationSeq, false)
	saved, err := r.Inspection(ctx, "owner", recent.ID, now)
	must(t, err)
	if saved.Status != "succeeded" || !strings.Contains(string(saved.Result), "project-only") {
		t.Fatal("project inspection lost its commands")
	}
	req.RefreshPolicy = "auto"
	finish(queue(req), models, true)
	builtin := req
	builtin.HarnessID = "codex"
	for _, invalid := range []fleet.InspectionRequest{builtin, options} {
		_, err := ack(queue(invalid), commands)
		status(t, err, "INVALID_REQUEST")
	}
	req.RefreshPolicy = "force"
	pending := queue(req)
	report.Harnesses = report.Harnesses[:1]
	_, err = r.Heartbeat(ctx, n.MachineID, n.Token, report, now)
	must(t, err)
	finish(pending, commands, false)
	assertEmpty(pending.Generation+1, 0, true)
}

func TestFleetPGCatalogObservationFences(t *testing.T) {
	pool := fresh(t)
	r := fleetFor(t, pool)
	ctx := t.Context()
	n := enroll(t, r, "owner", "catalog", fleetReport("catalog-1"))
	request := fleet.InspectionRequest{MachineID: n.MachineID, HarnessID: "codex", Kind: "catalog", Cwd: "/workspace", ExpiresAt: now.Add(time.Minute)}
	queue := func() fleet.Inspection {
		t.Helper()
		op, c, changes, err := r.QueueInspection(ctx, "owner", request, now)
		must(t, err)
		if c.ID != op.ID || len(changes) != 2 || c.Type != "inspect" {
			t.Fatalf("catalog intent %#v %#v", op, c)
		}
		return op
	}
	finish := func(op fleet.Inspection, name string, stamp time.Time) (fleet.Inspection, error) {
		t.Helper()
		value := json.RawMessage(`{"kind":"catalog","capabilities":{"models":true},"models":[{"id":"m","name":"` + name + `","configOptions":[]}],"defaultModelId":"m","tokens":[{"unsafe":"never shared"}]}`)
		valueOut, _, err := r.AcknowledgeInspection(ctx, n, fleet.InspectionACK{CommandID: op.ID, Outcome: fleet.CommandResult{OK: true}, Result: value}, stamp)
		return valueOut, err
	}
	old, fresh := queue(), queue()
	if old.ObservationSeq <= 0 || fresh.ObservationSeq <= old.ObservationSeq {
		t.Fatalf("observation sequences %d, %d", old.ObservationSeq, fresh.ObservationSeq)
	}
	result, err := finish(fresh, "new", now.Add(time.Second))
	must(t, err)
	if !result.Applied {
		t.Fatal("new catalog did not apply")
	}
	result, err = finish(old, "old", now.Add(2*time.Second))
	must(t, err)
	if result.Applied {
		t.Fatal("older observation replaced the current catalog")
	}
	c, err := r.Catalog(ctx, n.MachineID, "codex")
	must(t, err)
	var public map[string]json.RawMessage
	must(t, json.Unmarshal(c.Snapshot, &public))
	if c.BaseSeq != fresh.ObservationSeq || c.Revision != 1 || public["tokens"] != nil {
		t.Fatalf("catalog %#v", c)
	}

	request.RefreshPolicy, request.ModelID = "auto", "m"
	hit, cmd, changes, err := r.QueueInspection(ctx, "owner", request, now)
	must(t, err)
	if hit.Status != "succeeded" || cmd.ID != "" || len(changes) != 1 || hit.ObservationSeq != 0 {
		t.Fatalf("unexpected cache hit %#v %#v", hit, cmd)
	}
	saved, err := r.Inspection(ctx, "owner", hit.ID, now)
	must(t, err)
	if saved.Status != "succeeded" || string(saved.Result) != string(c.Snapshot) {
		t.Fatalf("unexpected cached operation %#v", saved)
	}
	request.ModelID = ""
	request.RefreshPolicy = "force"
	pending := queue()
	_, err = r.InvalidateCatalog(ctx, "owner", n.MachineID, "codex", now.Add(3*time.Second))
	must(t, err)
	result, err = finish(pending, "stale generation", now.Add(4*time.Second))
	must(t, err)
	if result.Applied {
		t.Fatal("generation fence failed")
	}
	request.RefreshPolicy = "auto"
	latest := queue()
	_, err = finish(latest, "expired", now.Add(2*time.Minute))
	status(t, err, "ACK_STALE")
	c, err = r.Catalog(ctx, n.MachineID, "codex")
	must(t, err)
	if !c.Invalidated || c.Generation != 1 || c.Revision != 1 {
		t.Fatalf("invalidated catalog %#v", c)
	}
}

func TestFleetPGSyncACKAndSecretFences(t *testing.T) {
	pool := fresh(t)
	r := fleetFor(t, pool)
	ctx := t.Context()
	report := fleetReport("sync-1")
	n := enroll(t, r, "owner", "settings", report)
	other := enroll(t, r, "owner", "other", report)
	expires := now.Add(time.Minute)
	settings, cmd, _, err := r.QueueSettings(ctx, "owner", fleet.SettingsRequest{MachineID: n.MachineID, InstanceID: n.InstanceID, Capacity: 8, ExpiresAt: expires}, now)
	must(t, err)
	if cmd.Type != "machine_settings" || cmd.Payload["instanceId"] != n.InstanceID {
		t.Fatalf("settings command %#v", cmd)
	}
	newer := report
	newer.SettingsVersion, newer.Capacity = 1, 8
	observed, err := r.Heartbeat(ctx, n.MachineID, n.Token, newer, now.Add(time.Second))
	must(t, err)
	if observed.Machine.Capacity != report.Capacity {
		t.Fatal("heartbeat applied unconfirmed settings")
	}
	ack := func(node fleet.Node, id string, v int64, body string, at time.Time) error {
		_, _, err := r.AcknowledgeSync(ctx, node, fleet.SyncACK{CommandID: id, Version: v, Outcome: fleet.CommandResult{OK: true}, Result: json.RawMessage(body)}, at)
		return err
	}
	status(t, ack(n, settings.ID, settings.Version, `{"capacity":8,"settingsVersion":2}`, now.Add(time.Second)), "INVALID_REQUEST")
	must(t, ack(n, settings.ID, settings.Version, `{"capacity":8,"settingsVersion":1}`, now.Add(time.Second)))
	status(t, ack(n, settings.ID, settings.Version, `{"capacity":8,"settingsVersion":1}`, now.Add(time.Second)), "ACK_STALE")
	applied, err := r.Authenticate(ctx, n, now.Add(time.Second))
	must(t, err)
	if applied.Capacity != 8 || applied.SettingsVersion != 1 {
		t.Fatalf("settings persisted %#v", applied)
	}

	key := fleet.SyncKey{Domain: fleet.ConfigurationSync, MachineID: n.MachineID, HarnessID: "codex", Purpose: "configuration", ResourceID: "skill"}
	req := fleet.SyncRequest{Key: key, InstanceID: n.InstanceID, Action: "apply", Desired: json.RawMessage(`{"resourceVersion":10}`), ExpiresAt: expires}
	older, _, _, err := r.QueueSync(ctx, "owner", req, now)
	must(t, err)
	req.ExpectedVersion, req.Desired = older.Version, json.RawMessage(`{"resourceVersion":11}`)
	latest, _, _, err := r.QueueSync(ctx, "owner", req, now)
	must(t, err)
	status(t, ack(n, older.ID, older.Version, `{"action":"apply","supported":true,"appliedHash":"absent"}`, now), "ACK_STALE")
	status(t, ack(n, latest.ID, latest.Version-1, `{"action":"apply","supported":true,"appliedHash":"absent"}`, now), "ACK_STALE")
	must(t, ack(n, latest.ID, latest.Version, `{"action":"apply","supported":true,"appliedHash":"absent"}`, now))
	target, err := r.SyncState(ctx, "owner", key)
	must(t, err)
	if target.DesiredVersion != latest.Version || target.AppliedVersion != latest.Version || target.PendingCommandID != "" {
		t.Fatalf("configuration sync target %#v", target)
	}

	exec(t, pool, "CREATE TABLE test_pool_claim (account text PRIMARY KEY)")
	account := fleet.AccountRequest{MachineID: n.MachineID, InstanceID: n.InstanceID, HarnessID: "codex", Purpose: "default",
		PoolID: "pool", Vendor: "codex", Action: "push", ExpiresAt: expires}
	secret := []byte("test-only portable credential")
	hash := sha256.Sum256(secret)
	payloadHash := hex.EncodeToString(hash[:])
	selectAccount := func(ctx context.Context, tx pgx.Tx, q fleet.PoolRequest) (fleet.AccountSelection, error) {
		if q.OwnerID != "owner" || q.PoolID != "pool" || q.MachineID != n.MachineID {
			t.Errorf("unscoped pool reservation %#v", q)
		}
		_, err := tx.Exec(ctx, "INSERT INTO test_pool_claim VALUES('acct')")
		return fleet.AccountSelection{AccountID: "acct", AccountVersion: 4, Vendor: "codex", PayloadHash: payloadHash, Secret: secret}, err
	}
	wrong := account
	wrong.ExpectedVersion = 1
	_, _, _, err = r.QueuePoolFailover(ctx, "owner", wrong, selectAccount, now)
	status(t, err, "VERSION_CONFLICT")
	if pgValue[int](t, pool, "SELECT count(*) FROM test_pool_claim") != 0 {
		t.Fatal("failed command leaked a pool reservation")
	}
	reserved, cmd, _, err := r.QueuePoolFailover(ctx, "owner", account, selectAccount, now)
	must(t, err)
	if pgValue[int](t, pool, "SELECT count(*) FROM test_pool_claim") != 1 || cmd.Payload["operationId"] != reserved.ID {
		t.Fatal("intent and reservation diverged")
	}
	stored := pgValue[[]byte](t, pool, "SELECT secret FROM aib_cp_fleet_sync_intents WHERE id=$1", reserved.ID)
	if len(stored) <= len(secret) || string(stored) == string(secret) {
		t.Fatal("credential was not envelope encrypted")
	}
	delivered, err := r.SyncDelivery(ctx, n, reserved.ID, now)
	must(t, err)
	if string(delivered.Secret) != string(secret) {
		t.Fatal("Node did not receive the authorized credential")
	}
	_, err = r.SyncDelivery(ctx, other, reserved.ID, now)
	status(t, err, "ACK_STALE")
	status(t, ack(n, reserved.ID, reserved.Version, `{"action":"push","vendor":"codex","applied":true,"accountId":"wrong","accountVersion":4}`, now), "INVALID_REQUEST")
	must(t, ack(n, reserved.ID, reserved.Version, `{"action":"push","vendor":"codex","applied":true,"accountId":"acct","accountVersion":4}`, now))
	b, err := r.Binding(ctx, "owner", n.MachineID, "codex", "default")
	must(t, err)
	if b.AccountID != "acct" || b.PoolID != "pool" || b.Version != 1 || !pgValue[bool](t, pool, "SELECT secret IS NULL FROM aib_cp_fleet_sync_intents WHERE id=$1", reserved.ID) {
		t.Fatalf("binding %#v or credential was retained", b)
	}
	observation := fleet.QuotaObservation{HarnessID: "codex", AccountID: "acct", BindingGeneration: reserved.ID, PayloadHash: payloadHash,
		ObservedAt: now, Summary: json.RawMessage(`{"usedPercent":10}`)}
	changes, err := r.RecordQuota(ctx, n, observation, now)
	must(t, err)
	if len(changes) != 1 {
		t.Fatal("quota commit was not reported")
	}
	observation.BindingGeneration = "earlier-command"
	changes, err = r.RecordQuota(ctx, n, observation, now)
	must(t, err)
	if len(changes) != 0 {
		t.Fatal("stale quota report was accepted")
	}

	req.ExpectedVersion = latest.Version
	running, _, _, err := r.QueueSync(ctx, "owner", req, now.Add(time.Second))
	must(t, err)
	newer.InstanceID = "sync-2"
	_, err = r.Heartbeat(ctx, n.MachineID, n.Token, newer, now.Add(2*time.Second))
	must(t, err)
	status(t, ack(n, running.ID, running.Version, `{"action":"apply","supported":true,"appliedHash":"absent"}`, now.Add(2*time.Second)), "INSTANCE_CHANGED")
	abandoned, err := r.SyncOperation(ctx, "owner", running.ID)
	must(t, err)
	if abandoned.Status != "interrupted" {
		t.Fatalf("old intent %#v", abandoned)
	}
}
