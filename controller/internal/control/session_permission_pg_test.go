package control_test

import (
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/contract"
	"github.com/yttydcs/forkself/controller/internal/control/sessions"
)

func TestSessionsPGPermissionAbandonedOnIdle(t *testing.T) {
	pool := fresh(t)
	ctx := t.Context()
	r := sessionsFor(t, pool)
	n := sessionNode(enroll(t, fleetFor(t, pool), "owner", "node", fleetReport("instance")))
	id := startSession(t, pool, r, n, "abandoned", "owner", "").ID
	prompt := sessions.Ingest{Events: []contract.IncomingEvent{
		{EventID: "start", Type: "status", Data: map[string]any{"status": "running"}},
		{EventID: "permissions", Type: "capabilities", Data: map[string]any{"permissions": true}},
		{EventID: "ask", Type: "permission_request", Data: map[string]any{"requestId": "perm1", "options": []any{map[string]any{"id": "allow", "name": "Allow", "kind": "allow_once"}}}},
		{EventID: "waiting", Type: "status", Data: map[string]any{"status": "waiting_permission"}},
		{EventID: "end", Type: "status", Data: map[string]any{"status": "idle", "turnFailed": true}},
	}}
	for range 2 {
		_, err := r.Append(ctx, n, id, prompt, now)
		must(t, err)
	}
	_, err := r.Append(ctx, n, id, sessions.Ingest{Events: []contract.IncomingEvent{
		{EventID: "next", Type: "status", Data: map[string]any{"status": "running"}},
	}}, now)
	must(t, err)
	view, err := r.View(ctx, verifyAs("owner"), id, now)
	must(t, err)
	pending := pgValue[int](t, pool, "SELECT count(*) FROM aib_cp_session_permissions WHERE session_id=$1", id)
	canceled := pgValue[int](t, pool, "SELECT count(*) FROM aib_cp_session_message_outbox WHERE session_id=$1 AND payload->>'kind'='permission_canceled' AND payload->>'requestId'='perm1'", id)
	failed := pgValue[int](t, pool, "SELECT count(*) FROM aib_cp_session_message_outbox WHERE session_id=$1 AND payload->>'kind'='session.failed'", id)
	if view.Status != "running" || pending != 0 || canceled != 1 || failed != 1 {
		t.Errorf("next status=%s pending=%d canceled=%d failed=%d", view.Status, pending, canceled, failed)
	}
	_, _, err = r.Permission(ctx, "owner", id, "perm1", "allow", false, now)
	status(t, err, "PERMISSION_NOT_PENDING")
}

func TestSessionsPGOverlappingDeviceApprovals(t *testing.T) {
	pool := fresh(t)
	r := sessionsFor(t, pool)
	fl := fleetFor(t, pool)
	for _, test := range []struct{ name, initial, during, final string }{
		{"idle", "idle", "", "idle"},
		{"running", "running", "", "running"},
		{"turn_started", "idle", "running", "running"},
		{"turn_ended", "running", "idle", "idle"},
	} {
		t.Run(test.name, func(t *testing.T) {
			ctx := t.Context()
			n := sessionNode(enroll(t, fl, "owner", test.name, fleetReport(test.name)))
			id := "devices_" + test.name
			must(t, pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
				_, _, err := r.StartTx(ctx, tx, sessions.Start{ID: id, OwnerID: "owner", MachineID: n.MachineID, Target: n.Instance, HarnessID: "codex", OpenPayload: map[string]any{"cwd": "/workspace"}, RuntimeEndpoint: "https://controller.test", Details: sessions.Details{Cwd: "/workspace"}}, now)
				return err
			}))
			cmds, err := r.Pending(ctx, n, 10, now)
			must(t, err)
			if len(cmds) != 1 || cmds[0].Type != "open" {
				t.Fatal("expected open")
			}
			secret := cmds[0].Payload["sessionToken"].(string)
			_, err = r.Acknowledge(ctx, n, sessions.ACK{CommandID: cmds[0].ID, CommandResult: sessions.CommandResult{OK: true}}, noACK, now)
			must(t, err)
			_, err = r.Append(ctx, n, id, sessions.Ingest{Events: []contract.IncomingEvent{
				{EventID: "initial", Type: "status", Data: map[string]any{"status": test.initial}},
			}}, now)
			must(t, err)
			ask := func() string {
				t.Helper()
				key, _, err := r.RequestDeviceApproval(ctx, secret, "test", nil, now.Add(time.Minute), now)
				must(t, err)
				return key
			}
			first, second := ask(), ask()
			if test.during != "" {
				_, err = r.Append(ctx, n, id, sessions.Ingest{Events: []contract.IncomingEvent{
					{EventID: "during", Type: "status", Data: map[string]any{"status": test.during}},
				}}, now)
				must(t, err)
				if pgValue[int](t, pool, "SELECT count(*) FROM aib_cp_session_permissions WHERE session_id=$1", id) != 2 {
					t.Fatal("a Node event canceled a Controller device request")
				}
			}
			for _, key := range []string{first, second} {
				_, err := r.ResolveDeviceApproval(ctx, "owner", id, key, "deny", false, now)
				must(t, err)
				view, err := r.View(ctx, verifyAs("owner"), id, now)
				must(t, err)
				want := "waiting_permission"
				if key == second || test.during == "idle" {
					want = test.final
				}
				if view.Status != want {
					t.Errorf("got %s after answer, want %s", view.Status, want)
				}
			}
		})
	}
}
