package app

import (
	"context"
	"errors"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/control/sessions"
	"github.com/yttydcs/forkself/controller/internal/kernel"
	"github.com/yttydcs/forkself/controller/internal/pgutil"
)

type failedWorkTurn struct {
	sessions.RuntimeFault
	CommandID string `json:"commandId,omitempty"`
	Epoch     int64  `json:"epoch,omitempty"`
	TaskID    string `json:"taskId"`
	Assignee  string `json:"assigneeSessionId"`
	ResultSeq int64  `json:"resultSequence"`
}

// Use the same delivery worker for live and pre-restart assignments. Only the
// still-sent assignment index is paged; submitted or reassigned work leaves it.
func (p *casePorts) workNoticePump() func(context.Context) error {
	var cursor workNoticeKey
	return func(ctx context.Context) error {
		return errors.Join(p.checkWorkFailures(ctx, &cursor), p.deliverWorkNotices(ctx))
	}
}

func (p *casePorts) checkWorkFailures(ctx context.Context, cursor *workNoticeKey) error {
	const limit = 32
	rows, err := p.app.state.Query(ctx, `WITH page AS MATERIALIZED (
 SELECT case_id,seq,task_id,recipient_session_id FROM aib_work_notices
 WHERE kind='task_assigned' AND status='sent' AND (case_id,seq)>($1,$2)
 ORDER BY case_id,seq LIMIT $3
)
SELECT n.case_id,n.seq,n.task_id,n.recipient_session_id,
 coalesce(s.last_seq,0)
 FROM page n
 LEFT JOIN aib_cp_sessions s ON s.id=n.recipient_session_id AND s.status IN ('idle','error','interrupted') AND s.archived_at IS NULL
 AND s.work_case_id=n.case_id
 AND NOT EXISTS(SELECT FROM aib_work_notices x WHERE x.case_id=n.case_id AND x.seq=n.seq AND x.kind='task_turn_failed')
 AND (EXISTS(SELECT FROM aib_cp_session_events e WHERE e.session_id=s.id AND e.sequence IN (s.last_result_seq,s.last_seq)
 AND (e.event_json->>'type'='error' OR e.event_json#>>'{data,reason}'='harness_exited' OR e.event_json#>>'{data,status}' IN ('failed','error') OR e.event_json#>>'{data,turnFailed}'='true'))
 OR (s.meta->>'hibernated'='true' AND (SELECT result->>'ok' FROM aib_cp_commands
 WHERE session_id=s.id AND session_epoch=s.execution_epoch AND kind='message' AND NOT retired ORDER BY ord DESC LIMIT 1)='false'))
 ORDER BY n.case_id,n.seq`, cursor.CaseID, cursor.Seq, limit)
	if err != nil {
		return err
	}
	refs, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (workInteractionRef, error) {
		ref := workInteractionRef{Failure: &failedWorkTurn{}}
		err := row.Scan(&ref.CaseID, &ref.WorkSeq, &ref.Failure.TaskID, &ref.Failure.Assignee, &ref.Failure.ResultSeq)
		return ref, err
	})
	if err != nil {
		return err
	}
	var failures error
	for _, ref := range refs {
		cursor.CaseID, cursor.Seq = ref.CaseID, ref.WorkSeq
		if ref.Failure.ResultSeq == 0 {
			continue
		}
		err := pgutil.WithTransaction(ctx, p.app.state, func(ctx context.Context, tx pgx.Tx) error {
			var owner, project, creator string
			err := tx.QueryRow(ctx, `SELECT owner_session_id,project_id,created_by FROM aib_work_cases
 WHERE id=$1 AND status='active' AND owner_session_id IS NOT NULL FOR UPDATE SKIP LOCKED`, ref.CaseID).Scan(&owner, &project, &creator)
			if errors.Is(err, pgx.ErrNoRows) {
				return nil
			}
			if err != nil {
				return err
			}
			if current, err := currentFailedAssignment(ctx, tx, ref, owner); err != nil || !current {
				return err
			}
			// The original assignment already identifies its generation. Its second
			// recipient is the owner; the existing notice key makes this one-shot.
			tag, err := tx.Exec(ctx, `INSERT INTO aib_work_notices(case_id,seq,recipient_session_id,kind,task_id,payload)
 VALUES($1,$2,$3,'task_turn_failed',$4,$5) ON CONFLICT DO NOTHING`, ref.CaseID, ref.WorkSeq, owner, ref.Failure.TaskID, ref.Failure)
			if err == nil && tag.RowsAffected() == 1 {
				return p.publishWorkEvent(ctx, tx, kernel.WorkEvent{ProjectID: project, CreatorID: creator, CaseID: ref.CaseID, Kind: "task.turn_failed", SubjectID: ref.Failure.TaskID, Seq: ref.WorkSeq, Recipients: []string{owner}})
			}
			return err
		})
		failures = errors.Join(failures, err)
	}
	if len(refs) < limit {
		*cursor = workNoticeKey{}
	}
	return failures
}

// The assignment, command and failure must all refer to the same turn.
// Older Nodes echoed plain text for the command, newer deployments also
// record its envelope ID. A supplied envelope must match the original receipt.
func currentFailedAssignment(ctx context.Context, tx pgx.Tx, ref workInteractionRef, owner string) (bool, error) {
	f := ref.Failure
	key := workNoticeKey{CaseID: ref.CaseID, Seq: ref.WorkSeq, SessionID: f.Assignee}
	var live bool
	var signal, command string
	var epoch int64
	err := tx.QueryRow(ctx, `SELECT cmd.id,s.execution_epoch,coalesce(nullif(concat_ws(' ',nullif(cmd.result->>'error',''),af.kind),''),
 CASE WHEN failed.event_json->>'type'='error' AND failed.sequence>sent.sequence THEN concat_ws(' ',failed.event_json->>'text',failed.event_json#>>'{data,message}',failed.event_json#>>'{data,reason}') END,'')
 FROM aib_work_notices n
 JOIN aib_work_events a ON a.case_id=n.case_id AND a.seq=n.seq
 JOIN aib_work_cases c ON c.id=n.case_id AND c.owner_session_id=a.actor_session_id
 JOIN aib_work_tasks t ON t.case_id=c.id AND t.id=n.task_id AND t.assignee_session_id=n.recipient_session_id
 JOIN aib_cp_sessions s ON s.id=t.assignee_session_id AND s.project_id=c.project_id AND s.work_case_id=c.id
 JOIN aib_cp_sessions lead ON lead.id=c.owner_session_id AND lead.owner_id=s.owner_id AND lead.project_id=c.project_id
 LEFT JOIN aib_cp_session_events failed ON failed.session_id=s.id AND failed.sequence=s.last_result_seq
 JOIN aib_cp_session_receipts receipt ON receipt.session_id=s.id AND receipt.kind='inbox' AND receipt.receipt_id=$7
 JOIN LATERAL (SELECT sequence,event_json FROM aib_cp_session_events WHERE session_id=s.id
   AND sequence<=$6 AND event_json->>'type'='user_message' ORDER BY sequence DESC LIMIT 1) sent ON true
 JOIN LATERAL (SELECT id,kind,record,result,retired FROM aib_cp_commands WHERE session_id=s.id AND session_id<>''
   AND session_epoch=s.execution_epoch AND kind IN ('open','message','steer','interrupt','close','resume')
   ORDER BY ord DESC LIMIT 1) cmd ON true
 LEFT JOIN aib_cp_account_failures af ON af.command_id=cmd.id
 JOIN LATERAL (SELECT bool_or(event_json#>>'{data,turnFailed}'='true' OR event_json#>>'{data,status}'='error') AS explicit,
 bool_or(event_json#>>'{data,turnOutcome}'='canceled' OR event_json#>>'{data,turnInterrupted}'='true'
 OR ((event_json#>>'{data,status}'='interrupted' OR event_json#>>'{data,turnOutcome}'='interrupted')
 AND event_json#>>'{data,reason}' IS DISTINCT FROM 'harness_exited')) AS stopped,
 max(sequence) FILTER(WHERE event_json#>>'{data,status}' IN ('idle','error','interrupted')) AS ended,
 max(sequence) FILTER(WHERE event_json#>>'{data,status}'='running') AS started
 FROM aib_cp_session_events WHERE session_id=s.id AND sequence>sent.sequence AND event_json->>'type'='status') turn ON true
 WHERE n.case_id=$1 AND n.seq=$2 AND n.kind='task_assigned' AND n.status='sent'
 AND n.task_id=$3 AND n.recipient_session_id=$4 AND n.recipient_session_id<>$5
 AND c.status='active' AND c.owner_session_id=$5 AND t.state='working' AND t.current_submission_id IS NULL
 AND s.status IN ('idle','error','interrupted') AND s.archived_at IS NULL AND s.meta#>>'{session,caseExecution,caseId}' IS NULL
 AND (s.meta->'automationScopes' IS NULL OR (s.meta->'automationScopes') ? 'sessions')
 AND (failed.sequence IS NULL OR failed.sequence<=$6 OR failed.event_json->>'type'='error') AND turn.ended>coalesce(turn.started,0) AND turn.stopped IS NOT TRUE
 AND NOT EXISTS(SELECT FROM aib_cp_session_events later WHERE later.session_id=s.id AND later.sequence>$6
 AND (later.event_json->>'type' NOT IN ('error','status') OR later.event_json->>'type'='status' AND
 (later.event_json#>>'{data,status}' IS DISTINCT FROM 'idle' OR later.event_json#>>'{data,turnOutcome}' IN ('canceled','interrupted'))))
 AND (turn.explicit AND cmd.result->>'ok'='false' OR
 (cmd.result->>'ok'='true' AND failed.sequence>sent.sequence AND failed.sequence<turn.ended
 AND NOT EXISTS(SELECT FROM aib_cp_session_events x WHERE x.session_id=s.id AND x.sequence>failed.sequence
 AND (x.event_json->>'type',x.event_json#>>'{data,status}') IS DISTINCT FROM ('status','idle'))
 AND failed.event_json->>'type'='tool_result' AND failed.event_json#>>'{data,status}'='failed')
 OR (cmd.result->>'ok'='false' AND failed.sequence>sent.sequence AND failed.event_json->>'type'='error'))
 AND cmd.kind='message' AND NOT cmd.retired AND cmd.result IS NOT NULL
 AND coalesce(cmd.result->>'error','') NOT ILIKE '%outcome is unknown%'
 AND lower(trim(coalesce(cmd.result->>'error',''))) NOT IN ('context canceled','context cancelled','canceled','cancelled','user canceled','user cancelled')
 AND (af.command_id IS NULL OR af.handled)
 AND NOT EXISTS(SELECT FROM aib_work_events WHERE case_id=c.id AND subject_id=t.id AND seq>n.seq AND kind IN ('task.assign','task.claim','task.cancel','task.submitted'))
 AND NOT EXISTS(SELECT FROM aib_cp_session_account_switches WHERE session_id=s.id AND status='pending') AND cmd.record#>>'{command,payload,text}' IN ($8,$9)
 AND sent.event_json->>'text'=cmd.record#>>'{command,payload,text}' AND (
   (sent.event_json#>>'{data,source}'='work_case' AND sent.event_json#>>'{data,envelopeId}'=receipt.entity_id)
   OR (sent.event_json#>>'{data,source}' IS NULL AND sent.event_json#>>'{data,envelopeId}' IS NULL
     AND cmd.record#>>'{command,payload,controllerMessage}' IS NULL))
 AND NOT EXISTS(SELECT FROM aib_cp_session_permissions WHERE session_id=s.id)
 AND NOT EXISTS(SELECT FROM aib_cp_session_inbox WHERE session_id=s.id)
 AND NOT EXISTS(SELECT FROM aib_cp_commands WHERE session_id=s.id AND session_id<>'' AND result IS NULL AND NOT retired)
 AND NOT EXISTS(SELECT FROM aib_work_notices WHERE recipient_session_id=s.id AND status='pending')
 AND NOT EXISTS(SELECT FROM aib_work_events WHERE case_id=c.id AND seq>n.seq AND kind='case.assign_owner')
`, ref.CaseID, ref.WorkSeq, f.TaskID, f.Assignee, owner, f.ResultSeq, workNoticeReceipt(key),
		workNoticeText(ref.CaseID, "task_assigned", f.TaskID, ""), previousAssignmentText(ref.CaseID, f.TaskID)).Scan(&command, &epoch, &signal)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if f.CommandID != "" && (f.CommandID != command || f.Epoch != epoch) {
		return false, nil
	}
	f.CommandID, f.Epoch = command, epoch
	f.RuntimeFault = sessions.ClassifyFault(signal)
	// Messaging is optional and may have been disabled after an earlier run.
	var hasInteractions bool
	if err = tx.QueryRow(ctx, `SELECT to_regclass('aib_interactions') IS NOT NULL`).Scan(&hasInteractions); err != nil {
		return false, err
	}
	if !hasInteractions {
		return true, nil
	}
	err = tx.QueryRow(ctx, `SELECT NOT EXISTS(SELECT FROM aib_interactions WHERE subject_kind='session'
 AND subject_id=$1 AND status='open' AND (expires_at IS NULL OR expires_at>now()))`, f.Assignee).Scan(&live)
	return live, err
}
