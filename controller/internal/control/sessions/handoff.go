package sessions

import (
	"context"
	"errors"
	"strings"

	"github.com/jackc/pgx/v5"
)

// Resolve the cutoff and the native handle together under the source lock.
// A browser only selects an event. It cannot supply a native path or turn ID.
func prepareHandoff(ctx context.Context, tx pgx.Tx, in *Start) error {
	d := &in.Details
	source, err := readSession(ctx, tx, d.HandoffFromSessionID, true)
	if err != nil {
		return err
	}
	if source.OwnerID != in.OwnerID || source.ProjectID != in.ProjectID ||
		d.HandoffUpToSequence < 0 || d.HandoffUpToSequence > source.LastSeq {
		return invalid("Choose an owned source session and a valid sequence in this project.")
	}
	if in.OpenPayload["resumeSessionId"] != nil {
		return invalid("A handoff or branch cannot also resume another native session.")
	}
	switch d.HandoffMode {
	case "", "handoff":
		d.HandoffMode = "handoff"
		if d.HandoffUpToSequence == 0 {
			d.HandoffUpToSequence = source.LastSeq
		}
		return nil
	case "branch":
	default:
		return invalid("Unknown handoff mode.")
	}
	if in.DeferredCluster || source.WorkerMachineID != "" || d.Worktree || source.Worktree || source.WorktreeCleaned ||
		in.MachineID != source.MachineID || in.WorkspaceID != source.WorkspaceID ||
		in.HarnessID != source.HarnessID || d.Cwd != source.Cwd || in.OpenPayload == nil {
		return invalid("A native branch requires the original device, harness, workspace and directory.")
	}
	var supported bool
	if err := tx.QueryRow(ctx, `SELECT coalesce(record#>>'{machine,nativeFork}'='true',false)
		FROM aib_cp_machines WHERE id=$1 AND instance_id=$2`, in.MachineID, in.Target.InstanceID).Scan(&supported); err != nil {
		return missingRow(err)
	}
	if !supported {
		return conflict("NODE_UPDATE_REQUIRED", "Update the Node before creating native branches.")
	}
	if source.NativeSessionID == "" || !source.Capabilities.Fork || source.ArchivedAt != nil ||
		source.Status == "opening" || source.Status == "closing" || source.AllowNativeIDReset {
		return conflict("FORK_UNAVAILABLE", "This session cannot create a native branch. Reopen it on a supported device or use handoff.")
	}
	fork := map[string]any{"sourceSessionId": source.ID, "nativeSessionId": source.NativeSessionID}
	if d.HandoffUpToSequence != 0 {
		if !source.Capabilities.ForkAt {
			return conflict("FORK_POINT_UNAVAILABLE", "This session cannot branch at an earlier reply.")
		}
		var anchor string
		err := tx.QueryRow(ctx, `SELECT event_json#>>'{data,forkAnchor}' FROM aib_cp_session_events
			WHERE session_id=$1 AND sequence=$2 AND event_json->>'type'='assistant_message'
			AND jsonb_typeof(event_json#>'{data,forkAnchor}')='string'`, source.ID, d.HandoffUpToSequence).Scan(&anchor)
		if errors.Is(err, pgx.ErrNoRows) || err == nil && (strings.TrimSpace(anchor) == "" || len(anchor) > 4096) {
			return conflict("FORK_POINT_UNAVAILABLE", "Choose a completed reply with a valid native branch point.")
		}
		if err != nil {
			return err
		}
		fork["anchor"] = anchor
	} else {
		if source.Status != "idle" || source.LastSeq == 0 || source.turnStarted {
			return conflict("SESSION_BUSY", "Wait for this session to finish before branching from its latest progress.")
		}
		d.HandoffUpToSequence = source.LastSeq
	}
	d.NativeBranch = true
	// Automatically provisioned workspaces already exist. A missing directory
	// here means the native binding can no longer be trusted.
	delete(in.OpenPayload, "createDirectory")
	in.OpenPayload["nativeFork"] = fork
	return nil
}

// Without an exact anchor the harness snapshots the live tail when it handles
// open. Leave new input queued until that open is settled or retired.
const pendingTailForkSQL = `EXISTS (SELECT 1 FROM aib_cp_sessions child
		JOIN aib_cp_commands cmd ON cmd.session_id=child.id
		WHERE child.handoff_from_session_id=$1 AND cmd.kind='open' AND cmd.result IS NULL AND NOT cmd.retired
		AND cmd.record#>'{command,payload,nativeFork}' IS NOT NULL
		AND cmd.record#>'{command,payload,nativeFork,anchor}' IS NULL)`

func pendingTailFork(ctx context.Context, tx pgx.Tx, id string) (bool, error) {
	var pending bool
	err := tx.QueryRow(ctx, "SELECT "+pendingTailForkSQL, id).Scan(&pending)
	return pending, err
}
