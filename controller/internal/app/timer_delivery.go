package app

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/capabilities/messaging"
	"github.com/yttydcs/forkself/controller/internal/contract"
	"github.com/yttydcs/forkself/controller/internal/control/sessions"
	"github.com/yttydcs/forkself/controller/internal/pgutil"
)

// A new session, its first message and the delivery receipt must commit together.
// If an older attempt loses the delivery lease, FinishDeliveryTx rolls back the
// entire attempt, including any queued cluster open.
func (m *messagePorts) deliverTimer(ctx context.Context, in messaging.DeliveryInput) (string, bool, error) {
	var skip bool
	err := pgutil.WithTransaction(ctx, m.app.state, func(ctx context.Context, tx pgx.Tx) error {
		t, err := messaging.DeliveryTimerTx(ctx, tx, in)
		if err != nil {
			return err
		}
		if t.ID == "" {
			skip = true
			return nil
		}
		recipient, err := timerDeliveryRecipient(ctx, tx, t)
		if err != nil {
			return err
		}
		if recipient == "" {
			skip = true
			return nil
		}
		now := m.config.Now()
		target := recipient
		if t.StartsSession() {
			target, err = m.openTimerSession(ctx, tx, t, recipient, now)
			if err != nil {
				return err
			}
		}
		// Keep private instructions out of the project event and its metadata.
		data, err := json.Marshal(in.Event)
		if err != nil {
			return err
		}
		entry, changes, err := m.app.control.Sessions.EnqueueInboxTx(ctx, tx, target, in.Delivery.ID, sessions.InboxEntry{
			Kind: "message", Text: t.Prompt(), Source: "timer", SenderUserID: t.OwnerID, SenderName: "定时任务",
			Attributes: data, RootEventID: in.Event.RootEventID, AutoHop: in.Event.HopCount,
		}, now)
		if err != nil {
			return err
		}
		if _, err = tx.Exec(ctx, `UPDATE aib_message_timers SET last_session_id=$2 WHERE id=$1`, t.ID, target); err != nil {
			return err
		}
		pgutil.AfterCommit(ctx, func() { m.app.control.Publish(changes) })
		return messaging.FinishDeliveryTx(ctx, tx, in.Delivery, entry.ID, now)
	})
	if err == nil && skip {
		return "", true, m.store.SkipEventDelivery(ctx, in.Delivery, "The timer or recipient is no longer active.")
	}
	var problem *contract.Problem
	if errors.As(err, &problem) {
		switch problem.Code {
		case "SESSION_BUDGET", "NO_CAPACITY", "ACCOUNT_BUSY", "CLUSTER_BUSY", "MACHINE_OFFLINE":
			return "", false, messaging.ErrInboxBackpressure
		}
	}
	return "", true, err
}

func timerDeliveryRecipient(ctx context.Context, tx pgx.Tx, t messaging.Timer) (string, error) {
	recipient := t.TargetID
	if t.TargetKind == "resident_agent" {
		// Rollover locks the machine before the role. Only fresh starts need
		// the machine lock. Wake messages are queued without steering the Node.
		if t.StartsSession() {
			if _, err := tx.Exec(ctx, `SELECT id FROM aib_cp_machines WHERE id=(
 SELECT machine_id FROM aib_cp_resident_agents WHERE id=$1) FOR UPDATE`, t.TargetID); err != nil {
				return "", err
			}
		}
		// Keep the role stable until the inbox receipt commits. Authorize in
		// a separate query so a just-committed rollover's new session is visible.
		err := tx.QueryRow(ctx, `SELECT active_session_id FROM aib_cp_resident_agents
 WHERE id=$1 AND owner_id=$2 AND project_id=$3 AND record->>'enabled'='true' FOR SHARE`,
			t.TargetID, t.OwnerID, t.ProjectID).Scan(&recipient)
		if errors.Is(err, pgx.ErrNoRows) {
			return "", nil
		}
		if err != nil {
			return "", err
		}
		if recipient == "" {
			return "", messaging.ErrInboxBackpressure
		}
	}
	ok, err := timerRecipient(ctx, tx, t.TimerScope, recipient)
	if err != nil || !ok {
		return "", err
	}
	return recipient, nil
}

func (m *messagePorts) openTimerSession(ctx context.Context, tx pgx.Tx, t messaging.Timer, recipient string, now time.Time) (string, error) {
	cp := m.app.control
	parent, err := cp.Sessions.OwnedTx(ctx, tx, t.OwnerID, recipient)
	if err != nil {
		return "", err
	}
	machine, err := cp.Fleet.Machine(ctx, t.OwnerID, parent.MachineID, now)
	if err != nil {
		return "", err
	}
	cluster := machine.Kind == "kubernetes_cluster"
	if machine.Revoked || machine.ClusterID != "" || parent.ProjectID != t.ProjectID {
		return "", messaging.Forbidden()
	}
	if !cluster && !machine.Online {
		return "", messaging.ErrInboxBackpressure
	}
	if err := machine.CheckOpenHarness(parent.HarnessID); err != nil {
		return "", err
	}
	endpoint := machine.ControllerURL
	if endpoint == "" {
		endpoint = m.config.PublicOrigin
	}
	if !machine.AIBRuntime || endpoint == "" {
		return "", contract.NewProblem(409, "RUNTIME_UNAVAILABLE", "The timer requires a session runtime on the source machine.")
	}
	// Inherit execution identity, never provider options, skip-approval flags,
	// native history or the parent's currently active Case.
	title := "定时任务 · " + now.UTC().Format(time.RFC3339)
	start := sessions.Start{
		OwnerID: t.OwnerID, ProjectID: t.ProjectID, MachineID: parent.MachineID, HarnessID: parent.HarnessID,
		WorkspaceID: parent.WorkspaceID, ParentSessionID: recipient, Scheduled: true,
		DeferredCluster: cluster, Target: sessions.Instance{MachineID: machine.ID, InstanceID: machine.InstanceID},
		RuntimeEndpoint: endpoint,
		Details:         sessions.Details{Cwd: parent.Cwd, Title: title, ModelID: parent.ModelID, DelegationDepth: parent.DelegationDepth + 1},
		OpenPayload:     map[string]any{"cwd": parent.Cwd, "harnessId": parent.HarnessID, "modelId": parent.ModelID, "title": title, "autoApprove": false},
	}
	child, err := cp.StartAutomation(ctx, start, now)
	if err != nil {
		return "", err
	}
	return child.ID, nil
}
