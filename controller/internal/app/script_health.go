package app

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/capabilities/messaging"
	"github.com/yttydcs/forkself/controller/internal/capabilities/scripts"
	"github.com/yttydcs/forkself/controller/internal/contract"
)

func scriptFailureSource(ctx context.Context, tx pgx.Tx, id, scope, project, user string) (messaging.EventSource, error) {
	binding := messaging.RouteSourceBinding{SourceKind: "event_source", SourceRef: id}
	if err := messaging.LockRouteMessageAssets(ctx, tx, []messaging.RouteSourceBinding{binding}, nil); err != nil {
		return messaging.EventSource{}, err
	}
	src, err := messaging.LoadSource(ctx, tx, id)
	if err != nil {
		return messaging.EventSource{}, err
	}
	if src.Kind != "custom" || src.ChannelID != "" || src.OriginKind != "" ||
		src.Scope != scope || src.ProjectID != project || scope == "personal" && src.OwnerID != user {
		return messaging.EventSource{}, messagingDenied()
	}
	return src, nil
}

// Both Node reports and lost executors finalize the run in this transaction.
// A revoked grant or retired destination must not prevent the run from ending.
func (a *App) scriptFinishedTx(ctx context.Context, tx pgx.Tx, run scripts.ScriptRun, status, _ string) error {
	if run.TriggeredByKind == "case" {
		if err := a.caseStore.ScriptFinishedTx(ctx, tx, run.ID); err != nil {
			return err
		}
	}
	store := a.messageStore
	if store == nil || (status != "failed" && status != "timed_out") || !contract.AllowsModule(run.AllowedScopes, "messages") {
		return nil
	}
	event := messaging.HealthEvent{
		Scope: run.Scope, Project: run.ProjectID, Owner: run.OwnerID, Kind: "script", Ref: run.ScriptID,
		EventType: "script.run." + status, Severity: "error", SubjectKind: "script", SubjectID: run.ScriptID,
		Dedup: "script-run:" + run.ID, Hop: run.HopCount, Scopes: run.AllowedScopes,
	}
	// A project-wide binding and a direct script binding share a single event.
	if run.Scope == "project" && store.HasScopedConsumer(run.Scope, "project_health", run.ProjectID, run.ProjectID, run.OwnerID, event.EventType) {
		event.Kind, event.Ref = "project_health", run.ProjectID
	}
	var def struct {
		OnFailureSourceID string
	}
	if len(run.Definition) != 0 {
		if err := json.Unmarshal(run.Definition, &def); err != nil {
			return err
		}
	}
	observed := store.ObservesHealth(event)
	if !observed && def.OnFailureSourceID == "" {
		return nil
	}
	var problem *contract.Problem
	users := []string{run.TriggeredByUser}
	if run.AuthorizedBy != run.TriggeredByUser {
		users = append(users, run.AuthorizedBy)
	}
	for _, user := range users {
		if user == "" || run.Scope == "personal" && user != run.OwnerID {
			return nil
		}
		if err := lockMessagingScope(ctx, tx, user, run.Scope, run.ProjectID); err != nil {
			if errors.As(err, &problem) && problem.Status == 403 {
				return nil
			}
			return err
		}
	}
	root, err := store.ScriptRunRoot(ctx, tx, run.RootEventID, run.TriggerEventID)
	if err != nil {
		return err
	}
	if root != "" {
		event.Root, event.Hop = root, run.HopCount+1
	}
	if observed {
		event.Details = map[string]any{"runId": run.ID, "status": status}
		if err := scriptEventResult(store.EmitHealthTx(ctx, tx, event), run.ID); err != nil {
			return err
		}
	}
	if def.OnFailureSourceID == "" {
		return nil
	}
	// This optional user-defined source predates lifecycle routing. It uses its
	// own event names. Never include untrusted stderr, inputs or the script body.
	src, err := scriptFailureSource(ctx, tx, def.OnFailureSourceID, run.Scope, run.ProjectID, run.TriggeredByUser)
	if err != nil {
		if errors.As(err, &problem) && (problem.Status == 404 || problem.Status == 403) {
			return nil
		}
		return err
	}
	return scriptEventResult(store.EmitScriptFailureTx(ctx, tx, src, event, run.ID, status), run.ID)
}

// A user-supplied deduplication key can already exist on a shared source.
// Rejecting the terminal Node report would strand the run in the running state.
func scriptEventResult(err error, runID string) error {
	var problem *contract.Problem
	if errors.As(err, &problem) && problem.Code == "DEDUP_CONFLICT" {
		slog.Warn("Script notification deduplication key already in use", "runId", runID)
		return nil
	}
	return err
}
