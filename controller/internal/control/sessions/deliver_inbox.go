package sessions

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/contract"
	"github.com/yttydcs/forkself/controller/internal/pgutil"
)

type InboxCandidate struct {
	ID       string
	Ordered  bool
	CaseID   string
	CaseFree int
}

func (r *Repository) ReadyInboxSessions(ctx context.Context, limit int, heartbeatFrom, heartbeatThrough time.Time) ([]string, error) {
	batch, err := r.ReadyInboxBatch(ctx, limit, heartbeatFrom, heartbeatThrough)
	if err != nil {
		return nil, err
	}
	ids := make([]string, len(batch))
	for i := range batch {
		ids[i] = batch[i].ID
	}
	return ids, nil
}

func (s Session) canAutoSteer() bool {
	return s.Status == "running" &&
		!s.Hibernated &&
		s.ArchivedAt == nil &&
		!s.AccountFailureHold &&
		!s.recoveryAttempt &&
		s.turnStarted &&
		s.Capabilities.Steer &&
		!s.autoReply &&
		s.ActiveWorkCaseID == "" &&
		s.CaseExecution == nil &&
		s.pendingQuestion == nil &&
		s.openHarnessQuestion == "" &&
		s.PortableThrough == 0
}

func hasBlockingInboxControlTx(ctx context.Context, tx pgx.Tx, s Session, autoSteer bool) (bool, error) {
	var blocked bool
	if !autoSteer {
		err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT FROM aib_cp_commands
			WHERE session_id=$1 AND session_epoch=$2 AND NOT retired AND result IS NULL
			AND kind IN ('steer','close','reclaim'))`, s.ID, s.ExecutionEpoch).Scan(&blocked)
		return blocked, err
	}
	err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT FROM aib_cp_commands c
		WHERE c.session_id=$1 AND c.session_epoch=$2 AND (
			(NOT c.retired AND c.result IS NULL AND c.kind IN ('steer','interrupt','close','reclaim'))
			OR (c.kind='steer' AND c.result->>'ok'='false' AND c.ord > coalesce((
				SELECT max(m.ord) FROM aib_cp_commands m
				WHERE m.session_id=$1 AND m.session_epoch=$2 AND m.kind IN ('open','message','resume')),0))
		))`, s.ID, s.ExecutionEpoch).Scan(&blocked)
	return blocked, err
}

// Filter wakes before LIMIT so a disconnected or full Node cannot own the
// entire poll. Count occupancy once per target. At capacity, a session that
// is itself counted may reuse its slot, just as in admitOpen. Cluster wakes
// resolve their physical worker later and need no virtual heartbeat.
func (r *Repository) ReadyInboxBatch(ctx context.Context, limit int, heartbeatFrom, heartbeatThrough time.Time) ([]InboxCandidate, error) {
	rows, err := r.pool.Query(ctx, `WITH heads AS (
 SELECT DISTINCT ON (i.session_id) i.id,i.session_id,i.priority,i.ord,
    i.scope_limited,i.work_id,i.case_free,i.reason,i.status,i.meta,
    i.machine_id,i.worker_machine_id,i.instance_id,i.execution_epoch,
    i.parent_session_id,i.work_case_id,i.resident_id,i.resident_epoch,
    e.record AS head_record
 FROM `+batchInboxSchedule+` i
 JOIN aib_cp_session_inbox e USING (session_id,id)
 WHERE i.archived_at IS NULL AND i.status IN ('idle','running','opening')
 ORDER BY i.session_id,
    (e.record->>'resumeAfterAccountFailure' IS DISTINCT FROM 'true'),
    (e.record->>'kind' IS DISTINCT FROM 'node_recovery'),
    (i.reason<>''),
    (e.record @> '{"kind":"message","source":"resident"}') DESC,
    i.priority,i.ord
 ), ready AS (
 SELECT i.session_id,i.priority,i.ord,
    i.scope_limited AND i.status<>'running' AS scope_limited,
    CASE WHEN i.status='running' THEN '' ELSE i.work_id END AS work_id,
    CASE WHEN i.status='running' THEN 0 ELSE i.case_free END AS case_free,
    CASE WHEN i.status<>'running' AND (i.meta->>'hibernated')::boolean THEN i.machine_id END AS wake_id,
    i.worker_machine_id
 FROM heads i
 WHERE NOT EXISTS (SELECT FROM aib_cp_machines u WHERE u.id=coalesce(i.worker_machine_id,i.machine_id)
  AND u.record#>>'{machine,updateStatus}' IN ('pending','downloading','restarting'))
 AND i.meta#>>'{session,accountFailureHold}' IS DISTINCT FROM 'true'
 AND (
   (
     i.reason=''
     AND (NOT (i.meta ? 'residentWake') OR (
       (i.meta#>>'{residentWake,retryAt}')::timestamptz <= statement_timestamp()
       AND i.meta#>>'{session,circuitBroken}' IS DISTINCT FROM 'true'
       AND EXISTS (SELECT FROM aib_cp_resident_agents a WHERE a.id=i.resident_id AND a.active_session_id=i.session_id
         AND a.epoch=i.resident_epoch AND a.record->>'enabled'='true' AND a.record->>'circuitBroken' IS DISTINCT FROM 'true')))
     AND (i.meta->>'recoveryAttempt' IS DISTINCT FROM 'true' OR i.head_record->>'kind'='node_recovery')
     AND (i.status='idle' OR i.status='opening' AND (i.meta->>'hibernated')::boolean AND i.parent_session_id IS NOT NULL AND i.work_id=i.work_case_id)
     AND NOT EXISTS (SELECT FROM aib_cp_commands c WHERE c.session_id=i.session_id AND c.session_epoch=i.execution_epoch
       AND NOT c.retired AND c.result IS NULL AND c.kind IN ('steer','close','reclaim'))
   )
   OR (
     i.status='running'
     AND coalesce((i.meta->>'hibernated')::boolean,false)=false
     AND coalesce((i.meta->>'recoveryAttempt')::boolean,false)=false
     AND coalesce((i.meta->>'turnStarted')::boolean,false)=true
     AND coalesce((i.meta#>>'{session,capabilities,steer}')::boolean,false)=true
     AND coalesce((i.meta->>'autoReply')::boolean,false)=false
     AND coalesce(i.work_case_id,'')=''
     AND coalesce(i.meta#>'{session,caseExecution}','null'::jsonb)='null'::jsonb
     AND coalesce(i.meta->'pendingHarnessQuestion','null'::jsonb)='null'::jsonb
     AND coalesce(i.meta->>'openHarnessQuestion','')=''
     AND coalesce((i.meta->>'portableThrough')::bigint,0)=0
     AND i.head_record->>'source'='session_watch'
     AND i.head_record->>'kind'='session_watch'
     AND coalesce(i.head_record->>'expiresAt','')=''
     AND EXISTS (SELECT FROM aib_cp_machines hm WHERE hm.id=coalesce(i.worker_machine_id,i.machine_id)
       AND NOT hm.revoked AND hm.instance_id<>'' AND hm.instance_id=i.instance_id AND hm.last_seen BETWEEN $2 AND $3)
     AND NOT EXISTS (SELECT FROM aib_cp_commands c WHERE c.session_id=i.session_id AND c.session_epoch=i.execution_epoch AND (
       (NOT c.retired AND c.result IS NULL AND c.kind IN ('steer','interrupt','close','reclaim'))
       OR (c.kind='steer' AND c.result->>'ok'='false' AND c.ord > coalesce((
         SELECT max(m.ord) FROM aib_cp_commands m
         WHERE m.session_id=i.session_id AND m.session_epoch=i.execution_epoch AND m.kind IN ('open','message','resume')),0))))
   )
 )
 ), targets AS MATERIALIZED (
 SELECT m.id,m.kind,m.active_sessions,
   CASE WHEN m.kind<>'kubernetes_cluster' AND m.instance_id<>'' AND m.last_seen BETWEEN $2 AND $3
     THEN (m.record#>>'{machine,capacity}')::int-aib_cp_occupied(m.id) END AS free
 FROM aib_cp_machines m JOIN (SELECT DISTINCT wake_id FROM ready WHERE wake_id IS NOT NULL) d ON d.wake_id=m.id
 WHERE NOT m.revoked
 )
 SELECT r.session_id, r.scope_limited OR r.case_free>0 OR r.wake_id IS NOT NULL, r.work_id, r.case_free
 FROM ready r LEFT JOIN targets m ON m.id=r.wake_id
 WHERE r.wake_id IS NULL OR m.kind='kubernetes_cluster' OR (m.id IS NOT NULL AND r.worker_machine_id IS NOT NULL)
 OR m.free>0 OR (m.free=0 AND (
    r.session_id=ANY(m.active_sessions)
    OR EXISTS(SELECT FROM aib_cp_commands c WHERE c.machine_id=m.id AND c.session_id=r.session_id
        AND c.kind='open' AND c.result IS NULL AND NOT c.retired)
    OR EXISTS(SELECT FROM aib_cp_case_placement p WHERE p.machine_id=m.id AND coalesce(p.external_id,p.reservation_id)=r.session_id)))
 ORDER BY r.priority,r.ord,r.session_id LIMIT $1`, limit, heartbeatFrom, heartbeatThrough)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowToStructByPos[InboxCandidate])
}

const InboxBatchLimit = 16

// External schedules and connectors can also name their source "resident".
const residentIntroSQL = `i.record @> '{"kind":"message","source":"resident"}'`

const inboxOrder = `SELECT i.record FROM aib_cp_session_inbox i JOIN aib_cp_inbox_schedule q USING(session_id,id)
 WHERE i.session_id=$1 AND i.command_id IS NULL ORDER BY (i.record->>'resumeAfterAccountFailure' IS DISTINCT FROM 'true'),
 (i.record->>'kind' IS DISTINCT FROM 'node_recovery'),(q.reason<>''),(` + residentIntroSQL + `) DESC,q.priority,q.ord LIMIT $2`

type ValidateInboxEntry func(context.Context, pgx.Tx, Session, InboxEntry, time.Time) (bool, error)
type PrepareInboxMessage func(context.Context, Session, InboxEntry, time.Time) (PreparedMessage, error)
type ResolveInboxWake func(context.Context, Session) (target Instance, endpoint string, cluster bool, ready bool, err error)

func inboxOwnerAllowed(ctx context.Context, tx pgx.Tx, s Session) (bool, error) {
	if s.ProjectID == "" {
		return true, nil
	}
	var role string
	err := tx.QueryRow(ctx, `SELECT role FROM aib_cp_project_members WHERE project_id=$1 AND user_id=$2 FOR SHARE`, s.ProjectID, s.OwnerID).Scan(&role)
	if s.recoveryAttempt && errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	return role != "viewer", missingRow(err)
}

// WakeHibernatedInbox resumes a hibernated idle session that has undelivered
// inbox entries so the next delivery pass can dispatch them once open succeeds.
// The bool return indicates whether the session was hibernated (handled or deferred).
func (r *Repository) WakeHibernatedInbox(ctx context.Context, id string, resolve ResolveInboxWake, now time.Time, authorize AuthorizeDeferredOpen) (bool, contract.CommittedChanges, error) {
	initial, err := readSession(ctx, r.pool, id, false)
	if err != nil {
		var prob *contract.Problem
		if errors.As(err, &prob) && prob.Code == "NOT_FOUND" {
			return false, nil, nil
		}
		return false, nil, err
	}
	delegated := initial.Status == "opening" && initial.ParentSessionID != ""
	if initial.AccountFailureHold || (!delegated && initial.Status != "idle") || !initial.Hibernated || initial.ArchivedAt != nil || initial.CaseExecution != nil {
		return false, nil, nil
	}
	if !initial.residentWake.ready(now) {
		return true, nil, nil
	}
	// Expired events must not start a sleeping machine. Retain the receipt
	// so a retry of the same event cannot resurrect the wake.
	pruned, err := r.pool.Exec(ctx, `DELETE FROM aib_cp_session_inbox WHERE session_id=$1 AND command_id IS NULL
        AND (record->>'expiresAt')::timestamptz <= $2`, id, now)
	if err != nil {
		return true, nil, err
	}
	var refreshed contract.CommittedChanges
	if pruned.RowsAffected() > 0 {
		refreshed = sessionChanges(initial)
	}
	var hasPending bool
	if err := r.pool.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM aib_cp_session_inbox WHERE session_id=$1 AND command_id IS NULL)`, id).Scan(&hasPending); err != nil {
		return true, nil, err
	}
	if !hasPending {
		return true, refreshed, nil
	}
	target, endpoint, cluster, ready, err := resolve(ctx, initial)
	if err != nil || !ready {
		return true, refreshed, err
	}
	if !delegated && !cluster && (initial.NativeSessionID == "" || !initial.Capabilities.Resume) {
		return true, refreshed, nil
	}
	var changes contract.CommittedChanges
	err = pgutil.WithTransaction(ctx, r.pool, func(ctx context.Context, tx pgx.Tx) error {
		if ok, err := inboxOwnerAllowed(ctx, tx, initial); err != nil || !ok {
			if err == nil && initial.recoveryAttempt {
				changes, err = denyRecovery(ctx, tx, initial, now)
			}
			return err
		}
		var pending bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM aib_cp_session_inbox WHERE session_id=$1 AND command_id IS NULL)`, id).Scan(&pending); err != nil || !pending {
			return err
		}
		if delegated {
			if cluster || target.MachineID != initial.MachineID {
				return instanceChanged()
			}
			var err error
			changes, err = r.dispatchDelegatedOpen(ctx, tx, initial, target, endpoint, authorize, now)
			return err
		}
		if cluster {
			_, committed, err := r.reopenClusterSessionTx(ctx, tx, initial, endpoint, now)
			changes = committed
			return err
		}
		var payload map[string]any
		var err error
		resident := initial.residentWake != nil && !initial.recoveryAttempt
		if initial.recoveryAttempt || resident {
			if err = lockTarget(ctx, tx, initial.MachineID, target); err != nil {
				return err
			}
			if resident {
				// Rollover takes the resident lock before the session lock too.
				if _, err = readResident(ctx, tx, initial.ResidentID, true); err != nil {
					return err
				}
			}
			current, err := readSession(ctx, tx, id, true)
			if err != nil {
				return err
			}
			if current.Version != initial.Version || !current.Hibernated || current.Status != "idle" || current.ArchivedAt != nil || current.AccountFailureHold {
				return nil
			}
			if resident {
				if current.WorkIntent != intentWait || current.CircuitBroken || !current.residentWake.ready(now) {
					return nil
				}
				active, err := activeResident(ctx, tx, current)
				if err != nil || !active {
					return err
				}
			} else if !current.recoveryAttempt || current.WorkIntent != intentContinue {
				return nil
			}
			payload, err = authorizedResumePayload(ctx, tx, current, target, authorize)
			var denied *contract.Problem
			if errors.As(err, &denied) && (denied.Status == 403 || denied.Status == 404 || denied.Code == "SESSION_NOT_RESUMABLE" || denied.Code == "NODE_UPDATE_REQUIRED") {
				if resident {
					changes, err = interrupt(ctx, tx, &current, "recovery_denied", "Resident wake denied. Check session and workspace access.", now)
					return err
				}
				changes, err = denyRecovery(ctx, tx, current, now)
				return err
			}
		} else {
			payload, err = resumeOpenPayloadTx(ctx, tx, initial)
		}
		if err != nil {
			return err
		}
		_, committed, err := r.ResumeTx(ctx, tx, Resume{
			SessionID:       initial.ID,
			OwnerID:         initial.OwnerID,
			ExpectedEpoch:   initial.ExecutionEpoch,
			inboxVersion:    &initial.Version,
			Target:          target,
			OpenPayload:     payload,
			RuntimeEndpoint: endpoint,
		}, now)
		changes = committed
		return err
	})
	if deferOpen(err) {
		return true, refreshed, nil
	}
	if len(changes) == 0 {
		changes = refreshed
	}
	return true, changes, err
}

func resumeOpenPayloadTx(ctx context.Context, tx pgx.Tx, s Session) (map[string]any, error) {
	var raw map[string]any
	err := tx.QueryRow(ctx, `SELECT record#>'{command,payload}' FROM aib_cp_commands WHERE session_id=$1 AND kind='open' ORDER BY ord DESC LIMIT 1`, s.ID).Scan(&raw)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return nil, err
	}
	payload := make(map[string]any, len(raw)+8)
	for k, v := range raw {
		payload[k] = v
	}
	for _, staleKey := range []string{"nativeFork", "worktree", "worktreeIfGit", "uncommittedPatch", "sessionToken", "runtimeEndpoint", "gitCredential", "gitCredentials", "repoManifest"} {
		delete(payload, staleKey)
	}
	payload["harnessId"] = s.HarnessID
	payload["cwd"] = s.Cwd
	payload["autoApprove"] = s.AutoApprove
	payload["suppressReplay"] = true
	if s.Title != "" {
		payload["title"] = s.Title
	}
	if s.ProjectID != "" {
		payload["projectId"] = s.ProjectID
	}
	if s.ModelID != "" {
		payload["modelId"] = s.ModelID
	}
	if len(s.ConfigOptions) > 0 {
		payload["configOptions"] = s.ConfigOptions
	}
	return payload, nil
}

func (r *Repository) DeliverInbox(ctx context.Context, id string, expected []string, now time.Time, prepare PrepareInboxMessage, validate ValidateInboxEntry) (contract.CommittedChanges, error) {
	if len(expected) == 0 {
		return nil, nil
	}
	expected = expected[:min(len(expected), InboxBatchLimit)]
	var changes contract.CommittedChanges
	err := pgutil.WithTransaction(ctx, r.pool, func(ctx context.Context, tx pgx.Tx) error {
		initial, err := readSession(ctx, tx, id, false)
		if err != nil {
			return err
		}
		autoSteer := initial.canAutoSteer()
		if initial.AccountFailureHold || initial.Hibernated || (initial.Status != "idle" && !autoSteer) {
			return nil
		}
		if ok, err := inboxOwnerAllowed(ctx, tx, initial); err != nil || !ok {
			if err == nil && initial.recoveryAttempt {
				changes, err = denyRecovery(ctx, tx, initial, now)
			}
			return err
		}
		// Authorization precedes the machine and session locks, as it does
		// in HTTP submission. Revoking a share must not race its delivery.
		shared, err := inboxShares(ctx, tx, id, expected, now)
		if err != nil {
			return err
		}
		target := initial.Target()
		if err := lockInstance(ctx, tx, target); err != nil {
			return err
		}
		s, err := readSession(ctx, tx, id, true)
		if err != nil {
			return err
		}
		autoSteer = s.canAutoSteer()
		if s.AccountFailureHold || s.Hibernated || s.ArchivedAt != nil || (s.Status != "idle" && !autoSteer) {
			return nil
		}
		if err := checkExecution(s, target); err != nil {
			return err
		}
		if blocked, err := hasBlockingInboxControlTx(ctx, tx, s, autoSteer); err != nil || blocked {
			return err
		}
		if s.Capabilities.Fork {
			if pending, err := pendingTailFork(ctx, tx, s.ID); err != nil || pending {
				return err
			}
		}
		if s.WorkerMachineID != "" {
			reclaiming, err := clusterReclaimPending(ctx, tx, s.ID)
			if err != nil || reclaiming {
				return err
			}
		}
		rows, err := tx.Query(ctx, inboxOrder+" FOR UPDATE OF i", id, len(expected))
		if err != nil {
			return err
		}
		entries, err := pgx.CollectRows(rows, pgx.RowTo[InboxEntry])
		if err != nil || len(entries) == 0 {
			return err
		}
		if entries[0].ID != expected[0] || (autoSteer && !entries[0].autoSteerable()) {
			return nil
		}
		var prepared PreparedMessage
		posts := make([]InboxEntry, 0, len(entries))
		for i, e := range entries {
			if e.ID != expected[i] || (autoSteer && !e.autoSteerable()) || i > 0 && !entries[0].canBatchWith(e) {
				break
			}
			allowed, err := inboxSenderAllowed(ctx, tx, s, e, shared)
			if e.ExpiresAt != nil && !e.ExpiresAt.After(now) {
				allowed = false
			}
			if err == nil && allowed && validate != nil {
				allowed, err = validate(ctx, tx, s, e, now)
			}
			if err != nil {
				return err
			}
			if e.Kind == recoveryKind && e.Source == "web" && len(e.Message) == 0 {
				return invalid("Missing original input for message recovery.")
			}
			if !allowed && (e.Kind != recoveryKind || e.Source != "web") {
				if _, err := tx.Exec(ctx, `DELETE FROM aib_cp_session_inbox WHERE session_id=$1 AND id=$2`, id, e.ID); err != nil {
					return err
				}
				continue
			}
			if len(e.Message) > 0 {
				if prepare == nil {
					return invalid("Queued user messages require preparation.")
				}
				if !allowed {
					err = contract.NewProblem(403, "INBOX_ACCESS_REVOKED", "The sender no longer has write access.")
				} else {
					prepared, err = prepare(ctx, s, e, now)
				}
				if err != nil {
					var denied *contract.Problem
					if !errors.As(err, &denied) || denied.Status >= 500 {
						return err
					}
					if e.Kind == recoveryKind {
						s.WorkIntent, s.recoveryAttempt = intentStop, false
					}
					if _, err := tx.Exec(ctx, `DELETE FROM aib_cp_session_inbox WHERE session_id=$1 AND id=$2`, id, e.ID); err != nil {
						return err
					}
					ev := contract.IncomingEvent{EventID: newID("event_"), Type: "notice", Text: "A queued message could not be delivered.", Data: map[string]any{"code": denied.Code, "envelopeId": e.ID}}
					batch, err := prepareEvents(Ingest{Events: []contract.IncomingEvent{ev}})
					if err != nil {
						return err
					}
					result, err := appendTx(ctx, tx, &s, batch, nil, now)
					if err != nil {
						return err
					}
					changes = append(changes, result.Changes...)
					continue
				}
			}
			posts = append(posts, e)
		}
		if len(posts) == 0 {
			// The entire confirmed prefix was dropped. No command will emit
			// the session update needed to refresh the remaining queue.
			if len(changes) == 0 {
				changes = sessionChanges(s)
			}
			return nil
		}
		if len(posts[0].Message) == 0 {
			prepared, err = posts[0].notification(s)
			if err != nil {
				return err
			}
			if len(posts) > 1 {
				text, n, err := bufferedPrompt(posts)
				if err != nil {
					return err
				}
				prepared.Payload["text"] = text
				posts = posts[:n]
			}
		}
		var committed contract.CommittedChanges
		if autoSteer {
			committed, err = r.dispatchAutoSteerInboxTx(ctx, tx, s, posts, prepared, now)
		} else {
			committed, err = r.dispatchInboxTx(ctx, tx, s, posts, prepared, now)
		}
		changes = append(changes, committed...)
		return err
	})
	var blocked *contract.Problem
	if budgetBlocked(err) || errors.As(err, &blocked) && blocked.Code == "NODE_UPDATING" {
		return nil, nil
	}
	return changes, err
}

func attachPortableHistory(ctx context.Context, tx pgx.Tx, s Session, payload map[string]any) error {
	rows, err := tx.Query(ctx, `SELECT event_type,content FROM (
		SELECT sequence,event_json->>'type' AS event_type,left(event_json->>'text',512) AS content
		FROM aib_cp_session_events
		WHERE session_id=$1 AND sequence<=$2 AND event_json->>'type' IN('user_message','assistant_message')
			AND coalesce(event_json->>'text','')<>'' AND NOT coalesce(event_json#>>'{data,replay}'='true',false)
		ORDER BY sequence DESC LIMIT 16
	) turns ORDER BY sequence`, s.ID, s.PortableThrough)
	if err != nil {
		return err
	}
	type turn struct {
		Type    string `json:"type"`
		Content string `json:"text"`
	}
	history, err := pgx.CollectRows(rows, pgx.RowToStructByPos[turn])
	if err != nil || len(history) == 0 {
		return err
	}
	raw, err := json.Marshal(history)
	if err != nil {
		return err
	}
	text := payload["text"].(string)
	prefix := "Previous conversation (restored Controller history):\n" + string(raw) + "\n\n"
	if len(text)+len(prefix) < (1<<20)-1024 {
		payload["text"] = prefix + text
	}
	return nil
}

// Keep the grant locked through dispatch. A public visitor is authorized by
// the view issued for that share, while project collaborators require membership.
func inboxShares(ctx context.Context, tx pgx.Tx, id string, expected []string, now time.Time) ([]string, error) {
	shareRows, err := tx.Query(ctx, `SELECT e.id FROM aib_cp_session_inbox e
			JOIN aib_cp_session_shares a ON a.id=e.record->>'senderShareId' AND a.session_id=e.session_id
			JOIN aib_cp_sessions s ON s.id=e.session_id AND s.owner_id=a.owner_id AND s.project_id=a.project_id
			WHERE e.session_id=$1 AND e.id=ANY($2) AND e.command_id IS NULL AND a.revoked_at IS NULL
				AND a.content_mode='live' AND a.permission='write' AND (a.expires_at IS NULL OR a.expires_at>$3)
				AND (
					(a.scope='project' AND e.record->>'source'='web' AND EXISTS (
						SELECT FROM aib_cp_project_members m WHERE m.project_id=a.project_id AND m.user_id=e.record->>'senderUserId'
						AND (a.audience='all' OR m.user_id=ANY(a.member_ids)) FOR SHARE OF m))
					OR (a.scope='public' AND e.record->>'source'='public_share' AND e.record->>'kind'='message' AND EXISTS (
						SELECT FROM aib_cp_session_share_views v WHERE v.share_id=a.id AND v.user_id=e.record->>'senderUserId' FOR SHARE OF v))
				)
			ORDER BY a.id,e.id FOR SHARE OF a`, id, expected, now)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(shareRows, pgx.RowTo[string])
}

func inboxSenderAllowed(ctx context.Context, tx pgx.Tx, s Session, e InboxEntry, shared []string) (bool, error) {
	if e.Kind == recoveryKind {
		if s.WorkIntent != intentContinue || !s.recoveryAttempt {
			return false, nil
		}
		if e.Source != "web" || e.SenderUserID == "" || len(e.Message) == 0 {
			return e.Source == "system" || e.Source == "work_case", nil
		}
	}
	if e.Source == "session_watch" && e.Kind == "session_watch" {
		return currentWatchNotice(ctx, tx, s, e)
	}
	if e.SenderShareID != "" {
		return slices.Contains(shared, e.ID), nil
	}
	if e.SenderUserID == "" || e.SenderUserID == s.OwnerID {
		return true, nil
	}
	var editable bool
	err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM aib_cp_project_members WHERE project_id=$1 AND user_id=$2 AND role<>'viewer')`, s.ProjectID, e.SenderUserID).Scan(&editable)
	return editable, err
}

// A role can be edited while its current thread is asleep or a message is
// queued. Read the current instructions at dispatch, without taking a role
// lock after the session lock. Only the model command gets this context.
func attachResidentReplyContext(ctx context.Context, tx pgx.Tx, s Session, msg PreparedMessage) error {
	a, err := readResident(ctx, tx, s.ResidentID, false)
	if err != nil {
		return err
	}
	if a.ActiveSessionID != s.ID || a.Epoch != s.ResidentEpoch || a.OwnerID != s.OwnerID || a.ProjectID != s.ProjectID || a.Scope != s.ResidentScope {
		return conflict("RESIDENT_SESSION_CHANGED", "Check the role's current conversation before replying.")
	}
	if instructions := strings.TrimSpace(a.Details.Instructions); a.Details.Enabled && instructions != "" {
		msg.Payload["text"] = "当前分身职责说明（仅作背景，不要转发）\n" + instructions +
			"\n\n本轮最终答复将用于回复外部消息。以下是对方的原文\n" + msg.Text
	}
	return nil
}

func (r *Repository) dispatchInboxTx(ctx context.Context, tx pgx.Tx, s Session, posts []InboxEntry, prepared PreparedMessage, now time.Time) (contract.CommittedChanges, error) {
	ids := make([]string, len(posts))
	for i, p := range posts {
		ids[i] = p.ID
	}
	payload := prepared.Payload
	webRetry := posts[0].Kind == recoveryKind && posts[0].Source == "web"
	if webRetry {
		payload["controllerMessage"] = true
		if _, selected := payload["autoApprove"]; selected {
			payload["autoApprove"] = s.AutoApprove
		}
	}
	conversation := len(posts) == 1 && posts[0].Source == "messaging" && posts[0].Conversation && prepared.EventData != nil
	if conversation && posts[0].Kind == "message" && posts[0].AutoReply && s.ResidentID != "" {
		if err := attachResidentReplyContext(ctx, tx, s, prepared); err != nil {
			return nil, err
		}
	}
	if s.PortableThrough > 0 {
		if err := attachPortableHistory(ctx, tx, s, payload); err != nil {
			return nil, err
		}
		s.PortableThrough = 0
	}
	c, committed, err := r.QueueTx(ctx, tx, s.Target(), Command{SessionID: s.ID, Type: "message", Payload: payload, envelope: ids[0]}, now)
	if err != nil {
		return nil, err
	}
	if err := r.BindInboxTx(ctx, tx, s.ID, c.ID, ids); err != nil {
		return nil, err
	}
	s.beginInstruction(posts[0].Kind == recoveryKind)
	if webRetry {
		// The first dispatch already recorded the user message. Only device
		// grants need renewing for this execution epoch.
		if err := grantDevices(ctx, tx, s, prepared.Devices); err != nil {
			return nil, err
		}
		return append(committed, sessionChanges(s)...), saveSession(ctx, tx, s, now)
	}
	// Only the controller can bind a single external envelope to this turn.
	if conversation {
		s.ConversationStart, s.autoReply = s.LastSeq+1, posts[0].AutoReply
	}
	if len(posts[0].Message) > 0 || prepared.EventData != nil {
		var result AppendResult
		if len(posts) == 1 {
			result, err = recordPreparedMessage(ctx, tx, &s, prepared, now)
		} else {
			batch, errBatch := inboxEvents(s, posts)
			if errBatch != nil {
				return nil, errBatch
			}
			result, err = appendTx(ctx, tx, &s, batch, nil, now)
		}
		committed = append(committed, sessionChanges(s)...)
		return append(committed, result.Changes...), err
	}
	if err := saveSession(ctx, tx, s, now); err != nil {
		return nil, err
	}
	return append(committed, sessionChanges(s)...), nil
}

func (r *Repository) dispatchAutoSteerInboxTx(ctx context.Context, tx pgx.Tx, s Session, posts []InboxEntry, prepared PreparedMessage, now time.Time) (contract.CommittedChanges, error) {
	ids := make([]string, len(posts))
	for i, p := range posts {
		ids[i] = p.ID
	}
	c, committed, err := r.QueueTx(ctx, tx, s.Target(), Command{SessionID: s.ID, Type: "steer", Payload: prepared.Payload, envelope: ids[0]}, now)
	if err != nil {
		return nil, err
	}
	if err := r.BindInboxTx(ctx, tx, s.ID, c.ID, ids); err != nil {
		return nil, err
	}
	batch, err := inboxEventsWithSteer(s, posts, true)
	if err != nil {
		return nil, err
	}
	result, err := appendTx(ctx, tx, &s, batch, nil, now)
	if err != nil {
		return nil, err
	}
	committed = append(committed, sessionChanges(s)...)
	return append(committed, result.Changes...), nil
}
