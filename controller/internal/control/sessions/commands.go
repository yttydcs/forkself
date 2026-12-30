package sessions

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/contract"
	"github.com/yttydcs/forkself/controller/internal/pgutil"
)

type Command struct {
	ID        string         `json:"id"`
	MachineID string         `json:"machineId"`
	SessionID string         `json:"sessionId"`
	Type      string         `json:"type"`
	Payload   map[string]any `json:"payload"`
	CreatedAt time.Time      `json:"createdAt"`

	RequireModel      bool `json:"requireModel,omitempty"`
	ResumeAfterUpdate bool `json:"resumeAfterUpdate,omitempty"`

	// Admission context is controller-local and never part of the Node wire format.
	envelope       string
	delegatedBy    string
	continuation   bool
	archiveOnClose bool
	webDelivery    *InboxEntry
}

type CommandResult struct {
	OK       bool   `json:"ok"`
	Error    string `json:"error,omitempty"`
	DataHash string `json:"dataHash,omitempty"`
}

type ACK struct {
	CommandID string
	CommandResult
	Data           json.RawMessage
	AccountFailure *AccountFailure
}

type Settlement struct {
	Command  Command
	Session  *Session
	Changes  contract.CommittedChanges
	Replayed bool
}

type OnACK func(context.Context, pgx.Tx, Command, *Session, ACK) (contract.CommittedChanges, error)

func machineCommand(kind string) bool {
	switch kind {
	case "inspect", "inspect_cancel", "account_sync", "harness_sync", "machine_settings", "self_update",
		"repo_sync", "case_merge", "case_prepare", "case_merge_back", "git_diff", "workspace_probe", "workspace_files", "fetch_attachment", "workspace_prepare", "workspace_derive",
		"workspace_delete", "workspace_diff", "workspace_merge_back", "worktree_cleanup", "configuration_sync", "resource_sync":
		return true
	}
	return false
}

func sessionCommand(kind string) bool {
	switch kind {
	case "open", "message", "interrupt", "close", "reclaim", "permission_reply", "permission", "question_answer", "steer", "set_auto_approve":
		return true
	}
	return false
}

func (r *Repository) QueueTx(ctx context.Context, tx pgx.Tx, target Instance, c Command, now time.Time) (Command, contract.CommittedChanges, error) {
	if c.SessionID == "" && !machineCommand(c.Type) || c.SessionID != "" && !sessionCommand(c.Type) {
		return Command{}, nil, invalid("Machine commands require an empty sessionId; session commands require a sessionId.")
	}
	if c.MachineID != "" && c.MachineID != target.MachineID {
		return Command{}, nil, invalid("Command machine does not match its target.")
	}
	if err := lockInstance(ctx, tx, target); err != nil {
		return Command{}, nil, err
	}
	epoch := int64(0)
	if c.SessionID != "" {
		s, err := readSession(ctx, tx, c.SessionID, true)
		if err != nil {
			return Command{}, nil, err
		}
		if err := checkExecution(s, target); err != nil {
			return Command{}, nil, err
		}
		if (terminal(s.Status) || s.ArchivedAt != nil) && c.Type != "close" {
			return Command{}, nil, conflict("SESSION_TERMINAL", "The session has ended.")
		}
		epoch = s.ExecutionEpoch
	}
	if c.ID == "" {
		c.ID = newID("command_")
	}
	c.MachineID, c.CreatedAt = target.MachineID, now
	if c.Payload == nil {
		c.Payload = map[string]any{}
	}
	err := insertCommand(ctx, tx, target, c, epoch, now)
	if err != nil {
		return Command{}, nil, err
	}
	return c, commandChange(c), nil
}

func insertCommand(ctx context.Context, tx pgx.Tx, target Instance, c Command, epoch int64, now time.Time) error {
	if c.Type == "open" || c.Type == "message" || c.Type == "steer" {
		updating, err := NodeUpdatingTx(ctx, tx, target.MachineID)
		if err != nil {
			return err
		}
		if updating {
			return nodeUpdatingError()
		}
	}
	if c.Type == "open" {
		if err := admitOpen(ctx, tx, target, &c); err != nil {
			return err
		}
	}
	switch c.Type {
	case "permission", "permission_reply":
		c.continuation = true
		fallthrough
	case "open", "message":
		if err := admitTurn(ctx, tx, c); err != nil {
			return err
		}
	}
	// Keep the unexpanded user input off the Node wire. Only a pre-execution
	// rejection may need to prepare it again under the sender's current grants.
	_, err := tx.Exec(ctx, `INSERT INTO aib_cp_commands(id,machine_id,session_id,instance_id,kind,session_epoch,record,updated_at,catalog_generation)
        VALUES($1,$2,$3,$4,$5,$6,CASE WHEN $9::jsonb IS NULL THEN jsonb_build_object('command',$7::jsonb)
            ELSE jsonb_build_object('command',$7::jsonb,'webDelivery',$9::jsonb) END,$8,CASE WHEN $5 IN('open','resume')
			THEN coalesce((SELECT c.generation FROM aib_cp_sessions s JOIN aib_cp_catalog_records c USING(machine_id,harness_id) WHERE s.id=$3),0) END)`,
		c.ID, target.MachineID, c.SessionID, target.InstanceID, c.Type, epoch, c, now, c.webDelivery)
	return err
}

func commandChange(c Command) contract.CommittedChanges {
	return contract.CommittedChanges{{Kind: "command", ID: contract.EntityID(c.ID), MachineID: contract.EntityID(c.MachineID)}}
}

func (r *Repository) Pending(ctx context.Context, node Node, limit int, now time.Time) ([]Command, error) {
	if limit < 1 || limit > 256 {
		return nil, invalid("Choose a command limit from 1 to 256.")
	}
	var out []Command
	err := pgx.BeginTxFunc(ctx, r.pool, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly}, func(tx pgx.Tx) error {
		if err := authorizeNode(ctx, tx, node, false); err != nil {
			return err
		}
		rows, err := tx.Query(ctx, `SELECT c.record->'command',coalesce(c.record->>'runtimeCipher',''),coalesce(c.record->>'runtimeEndpoint',''),
            CASE WHEN c.kind='open' THEN coalesce(jsonb_array_length(s.meta->'mcpResourceIds'),0) ELSE 0 END
            FROM aib_cp_commands c
            LEFT JOIN aib_cp_sessions s ON s.id=c.session_id
            LEFT JOIN aib_cp_workspaces w ON w.id=c.workspace_id
            LEFT JOIN aib_cp_commands d ON d.id=c.depends_on
            LEFT JOIN aib_cp_fleet_sync_intents i ON i.id=c.id
            LEFT JOIN aib_cp_operations o ON o.command_id=c.id
            WHERE c.machine_id=$1 AND c.instance_id=$2 AND NOT c.retired AND c.result IS NULL
              AND (c.session_id='' OR (s.id IS NULL AND c.kind='close')
                OR (s.instance_id=$2 AND coalesce(s.worker_machine_id,s.machine_id)=$1
                AND s.execution_epoch=c.session_epoch AND (s.archived_at IS NULL OR c.kind='close')))
              AND (c.workspace_id IS NULL OR w.pending_command_id=c.id AND NOT w.deleted)
              AND (c.depends_on IS NULL OR d.result->>'ok'='true')
              AND (i.id IS NULL OR i.domain='native' OR i.status='pending' AND i.expires_at>$4)
              AND (o.id IS NULL OR o.status='pending' AND coalesce(o.expires_at>$4,true))
            -- A long-running prompt stays unacknowledged until the turn ends.
            -- Keep confirmed prompts from filling every poll ahead of an
            -- update or interrupt, without reordering new work on a session.
            ORDER BY coalesce(c.kind='message' AND s.meta @> '{"turnStarted":true}', false),c.ord LIMIT $3`, node.MachineID, node.InstanceID, limit, now)
		if err != nil {
			return err
		}
		out, err = pgx.CollectRows(rows, func(row pgx.CollectableRow) (Command, error) {
			var c Command
			var sealed, endpoint string
			var mcpCount int
			if err := row.Scan(&c, &sealed, &endpoint, &mcpCount); err != nil {
				return c, err
			}
			// Only the count goes into the open command. Credentials are rendered on
			// demand for its current owner, also after a session has been resumed.
			if mcpCount > 0 {
				if c.Payload == nil {
					c.Payload = make(map[string]any)
				}
				c.Payload["sessionMcpCount"] = mcpCount
			}
			if sealed != "" {
				if err := r.attachRuntimeToken(&c, sealed, endpoint); err != nil {
					return c, err
				}
			}
			return c, nil
		})
		return err
	})
	return out, err
}

func (r *Repository) Acknowledge(ctx context.Context, node Node, ack ACK, apply OnACK, now time.Time) (Settlement, error) {
	if !contract.EntityID(ack.CommandID).Valid() || len(ack.Error) > 8192 || len(ack.Data) > 1<<20 ||
		len(ack.Data) > 0 && !json.Valid(ack.Data) {
		return Settlement{}, invalid("Invalid Node command outcome.")
	}
	if len(ack.Data) > 0 && ack.AccountFailure == nil {
		var semantic any
		if err := json.Unmarshal(ack.Data, &semantic); err != nil {
			return Settlement{}, invalid("Invalid command result data.")
		}
		raw, _ := json.Marshal(semantic)
		ack.DataHash = digest(raw)
	}
	var value Settlement
	err := pgutil.Transact(ctx, r.pool, func(tx pgx.Tx) error {
		if err := authorizeNode(ctx, tx, node, true); err != nil {
			return err
		}
		var sessionID string
		err := tx.QueryRow(ctx, `SELECT session_id FROM aib_cp_commands WHERE id=$1 AND machine_id=$2 AND instance_id=$3`,
			ack.CommandID, node.MachineID, node.InstanceID).Scan(&sessionID)
		if errors.Is(err, pgx.ErrNoRows) {
			return staleACK()
		}
		if err != nil {
			return err
		}
		var s *Session
		sessionDeleted := false
		if sessionID != "" {
			current, err := readSession(ctx, tx, sessionID, true)
			if err != nil {
				var prob *contract.Problem
				if errors.As(err, &prob) && prob.Status == 404 {
					sessionDeleted = true
				} else {
					return err
				}
			} else {
				if err := checkExecution(current, node.Instance); err != nil {
					return err
				}
				s = &current
			}
		}
		var pending *pendingOutcome
		var prior *CommandResult
		var epoch int64
		var retired bool
		err = tx.QueryRow(ctx, `SELECT record->'command',session_epoch,result,retired,record->'pendingOutcome',record @> '{"archiveOnClose":true}',
            CASE WHEN $4 THEN record->'webDelivery' END FROM aib_cp_commands WHERE id=$1
            AND machine_id=$2 AND instance_id=$3 FOR UPDATE`, ack.CommandID, node.MachineID, node.InstanceID, ack.lostSession()).
			Scan(&value.Command, &epoch, &prior, &retired, &pending, &value.Command.archiveOnClose, &value.Command.webDelivery)
		if err != nil {
			return missingRow(err)
		}
		if sessionDeleted && value.Command.Type != "close" {
			return staleACK()
		}
		if s != nil && s.CaseExecution != nil && value.Command.Type != "close" {
			if err := checkCase(ctx, tx, *s); err != nil {
				return err
			}
		}
		if retired || s != nil && s.ExecutionEpoch != epoch {
			return staleACK()
		}
		value.Session = s
		if prior != nil {
			if *prior != ack.CommandResult {
				return conflict("COMMAND_RESULT_CONFLICT", "The command already has a different result.")
			}
			value.Replayed = true
			return nil
		}
		if !sessionDeleted && s == nil && !machineCommand(value.Command.Type) || s != nil && !sessionCommand(value.Command.Type) {
			return invalid("The command does not match its session scope.")
		}
		extra, err := apply(ctx, tx, value.Command, s, ack)
		if err != nil {
			return err
		}
		discard := []string{"runtimeCipher", "runtimeEndpoint", "webDelivery"}
		if pending != nil && s != nil && value.Command.Type == "message" && s.Status == "idle" && (s.Hibernated || pending.Failed) &&
			s.ArchivedAt == nil && !ack.OK && ack.AccountFailure != nil && !uncertainOrCanceled(ack.Error) {
			// Keep the deferred idle on this command until failover is decided.
			// Reopening it would revive a sleeper or count an explicit failure twice.
			pending = nil
		} else {
			discard = append(discard, "pendingOutcome")
		}
		if _, err := tx.Exec(ctx, `UPDATE aib_cp_commands SET result=$2,updated_at=$3,record=record-$4::text[] WHERE id=$1`,
			value.Command.ID, ack.CommandResult, now, discard); err != nil {
			return err
		}
		if s != nil {
			if pending != nil && value.Command.Type == "message" {
				changes, err := settlePendingOutcome(ctx, tx, s, *pending, ack, now)
				if err != nil {
					return err
				}
				extra = append(extra, changes...)
			}
			value.Changes, err = applyCommandOutcome(ctx, tx, s, value.Command, ack, now)
			if err != nil {
				return err
			}
		}
		operations, err := finishOperation(ctx, tx, value.Command.ID, node.Instance, ack, now)
		if err != nil {
			return err
		}
		value.Changes = append(value.Changes, operations...)
		value.Changes = append(append(value.Changes, commandChange(value.Command)...), extra...)
		return nil
	})
	if err != nil {
		return Settlement{}, err
	}
	return value, nil
}

func applyCommandOutcome(ctx context.Context, tx pgx.Tx, s *Session, c Command, ack ACK, now time.Time) (contract.CommittedChanges, error) {
	if !ack.OK && (c.Type == "interrupt" || c.Type == "steer") && (s.Status == "running" || s.Status == "idle" && s.Hibernated) {
		changes, err := settleAfterRejectedControl(ctx, tx, s, c.ID, now)
		if err != nil || len(changes) != 0 {
			return changes, err
		}
	}
	if c.Type == "close" {
		if err := closeAccountSwitch(ctx, tx, c.ID, ack.OK, now); err != nil {
			return nil, err
		}
	}
	if s.ArchivedAt == nil && !terminal(s.Status) {
		switch c.Type {
		case "open":
			if ack.OK {
				s.residentWake = nil
			}
			if ack.OK && s.Status == "opening" {
				s.Status = "idle"
				if !s.recoveryAttempt {
					s.WorkIntent = intentWait
				}
			}
			if !ack.OK && s.Status == "opening" {
				handled, err := settleResidentWake(ctx, tx, s, c, ack, now)
				if err != nil {
					return nil, err
				}
				if !handled {
					s.Status, s.Error = "error", ack.Error
				}
			}
		case "close":
			if ack.OK {
				s.Status = "closed"
			} else if s.Status == "closing" {
				s.closeFailed = true
				s.Status, s.Error = "error", ack.Error
			}
		case "reclaim":
			if ack.OK && s.Status == "idle" {
				s.Hibernated = true
			}
		}
		// Open failures and close receipts need not have a Node status event.
		if terminal(s.Status) {
			if err := queueWatchStop(ctx, tx, *s, c.ID, now); err != nil {
				return nil, err
			}
		}
	}
	// The Node's closed status event can arrive before the close receipt.
	if c.Type == "close" && c.archiveOnClose && ack.OK && s.Status == "closed" && s.ArchivedAt == nil {
		s.ArchivedAt = &now
	}
	// A failed turn can already have executed tools. Its result records the
	// failure, so consume the bound envelopes on either outcome.
	if c.Type == "message" {
		if ack.lostSession() && s.canWakeDelivery() && !s.turnStarted && s.Status == "running" && !s.recoveryAttempt && s.WorkIntent == intentContinue {
			retrying, err := recoverUndeliveredMessage(ctx, tx, s, c, now)
			if err != nil || retrying {
				return sessionChanges(*s), err
			}
		}
		if _, err := tx.Exec(ctx, `DELETE FROM aib_cp_session_inbox WHERE session_id=$1 AND command_id=$2`, s.ID, c.ID); err != nil {
			return nil, err
		}
		// A Node can reject input before emitting running. Its only idle may
		// have been ignored while the command was pending. Account failures
		// must wait for the failover decision instead.
		if !ack.OK && ack.AccountFailure == nil && s.Status == "running" && !s.turnStarted {
			changes, err := settleRejectedMessage(ctx, tx, s, c.ID, "", ack.Error, now)
			if err != nil || len(changes) != 0 {
				return changes, err
			}
		}
	}
	if c.Type == "steer" {
		if ack.OK {
			if _, err := tx.Exec(ctx, `DELETE FROM aib_cp_session_inbox WHERE session_id=$1 AND command_id=$2`, s.ID, c.ID); err != nil {
				return nil, err
			}
		} else {
			if _, err := tx.Exec(ctx, `UPDATE aib_cp_session_inbox SET command_id=NULL WHERE session_id=$1 AND command_id=$2`, s.ID, c.ID); err != nil {
				return nil, err
			}
		}
	}
	if terminal(s.Status) {
		if _, err := tx.Exec(ctx, `DELETE FROM aib_cp_session_permissions WHERE session_id=$1`, s.ID); err != nil {
			return nil, err
		}
	}
	return sessionChanges(*s), saveSession(ctx, tx, *s, now)
}

type Operation struct {
	ID        string          `json:"id"`
	OwnerID   string          `json:"-"`
	ProjectID string          `json:"projectId,omitempty"`
	MachineID string          `json:"machineId"`
	HarnessID string          `json:"harnessId"`
	Kind      string          `json:"kind"`
	Status    string          `json:"status"`
	CreatedAt time.Time       `json:"createdAt"`
	ExpiresAt time.Time       `json:"expiresAt"`
	Result    json.RawMessage `json:"result,omitempty"`
	Error     string          `json:"error,omitempty"`
}

func (r *Repository) BindOperationTx(ctx context.Context, tx pgx.Tx, target Instance, c Command, op Operation, now time.Time) (Operation, contract.CommittedChanges, error) {
	if op.ID == "" {
		op.ID = newID("operation_")
	}
	if !op.ExpiresAt.After(now) || !contract.EntityID(op.ID).Valid() || c.ID == "" || c.MachineID != target.MachineID {
		return Operation{}, nil, invalid("Invalid operation expiry or command.")
	}
	op.MachineID, op.Status, op.CreatedAt = target.MachineID, "pending", now
	tag, err := tx.Exec(ctx, `INSERT INTO aib_cp_operations(id,owner_id,project_id,machine_id,harness_id,instance_id,kind,status,
        expires_at,command_id,record,updated_at)
        SELECT $1,$2,$3,$4,$5,$6,$7,'pending',$8,id,$10,$11 FROM aib_cp_commands
        WHERE id=$9 AND machine_id=$4 AND instance_id=$6 AND result IS NULL AND NOT retired`,
		op.ID, op.OwnerID, op.ProjectID, target.MachineID, op.HarnessID, target.InstanceID, op.Kind, op.ExpiresAt, c.ID, op, now)
	if err != nil {
		return Operation{}, nil, err
	}
	if tag.RowsAffected() != 1 {
		return Operation{}, nil, staleACK()
	}
	return op, contract.CommittedChanges{{Kind: "operation", ID: contract.EntityID(op.ID), MachineID: contract.EntityID(op.MachineID)}}, nil
}

func finishOperation(ctx context.Context, tx pgx.Tx, command string, target Instance, ack ACK, now time.Time) (contract.CommittedChanges, error) {
	next := "failed"
	if ack.OK {
		next = "succeeded"
	}
	rows, err := tx.Query(ctx, `UPDATE aib_cp_operations SET status=CASE WHEN expires_at<=$6 THEN 'expired' ELSE $4 END,
        result=CASE WHEN expires_at<=$6 THEN NULL ELSE $5::jsonb END,
        record=record || jsonb_build_object('error',$7::text),updated_at=$6
        WHERE command_id=$1 AND machine_id=$2 AND instance_id=$3 AND status='pending' RETURNING id`,
		command, target.MachineID, target.InstanceID, next, ack.Data, now, ack.Error)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (contract.Change, error) {
		var id contract.EntityID
		err := row.Scan(&id)
		return contract.Change{Kind: "operation", ID: id, MachineID: contract.EntityID(target.MachineID)}, err
	})
}

func (r *Repository) Operation(ctx context.Context, owner, id string) (Operation, error) {
	var op, record Operation
	err := r.pool.QueryRow(ctx, `SELECT id,owner_id,project_id,machine_id,harness_id,kind,status,expires_at,result,record
        FROM aib_cp_operations WHERE id=$1 AND owner_id=$2`, id, owner).Scan(&op.ID, &op.OwnerID, &op.ProjectID, &op.MachineID,
		&op.HarnessID, &op.Kind, &op.Status, &op.ExpiresAt, &op.Result, &record)
	if err != nil {
		return Operation{}, missingRow(err)
	}
	op.CreatedAt, op.Error = record.CreatedAt, record.Error
	return op, nil
}

func staleACK() error { return conflict("ACK_STALE", "The command can no longer be acknowledged.") }

func (r *Repository) ExpireOperation(ctx context.Context, owner, id string, now time.Time) (contract.CommittedChanges, error) {
	var machine string
	err := r.pool.QueryRow(ctx, `UPDATE aib_cp_operations SET status='expired',updated_at=$3
        WHERE id=$1 AND owner_id=$2 AND status='pending' AND expires_at<=$3 RETURNING machine_id`, id, owner, now).Scan(&machine)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return contract.CommittedChanges{{Kind: "operation", ID: contract.EntityID(id), MachineID: contract.EntityID(machine)}}, nil
}
