package app

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/api/controlhttp"
	"github.com/yttydcs/forkself/controller/internal/capabilities/resources"
	"github.com/yttydcs/forkself/controller/internal/contract"
	"github.com/yttydcs/forkself/controller/internal/control/fleet"
	"github.com/yttydcs/forkself/controller/internal/pgutil"
)

func bundleSnapshot(rec resources.Record, entries []resources.SkillFileEntry, origin string) (controlhttp.ResourceSnapshot, error) {
	content, _, _, _, err := resources.BuildSkillArchive(rec, entries, origin)
	if err != nil {
		return controlhttp.ResourceSnapshot{}, contract.NewProblem(422, "INVALID_SKILL_ARCHIVE", err.Error())
	}
	if len(content) > resources.MaxSkillArchiveBytes {
		return controlhttp.ResourceSnapshot{}, contract.NewProblem(413, "SYNC_CONTENT_TOO_LARGE", "The Skill package exceeds the Node archive limit.")
	}
	return controlhttp.ResourceSnapshot{Name: rec.Name, Kind: fleet.SkillBundleKind, Filename: fleet.SkillBundleFilename, Category: "skill", Version: int64(rec.Version), Content: content}, nil
}

func (a *App) reconcileConfigurations(ctx context.Context, c Config, load controlhttp.LoadResourceSnapshot) error {
	rows, err := a.state.Query(ctx, `SELECT p.owner_id,p.record->'policy',
        CASE WHEN (r.record->>'skillBundle')::boolean THEN (r.record->>'version')::bigint ELSE 0 END
        FROM aib_cp_configuration_sync p
        JOIN aib_res_records r ON r.id=p.id AND r.record->>'ownerId'=p.owner_id
        WHERE p.record#>>'{policy,autoSync}'='true' ORDER BY p.id`)
	if err != nil {
		return err
	}
	type task struct {
		owner         string
		policy        fleet.ConfigurationPolicy
		bundleVersion int64
	}
	tasks, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (task, error) {
		var t task
		err := row.Scan(&t.owner, &t.policy, &t.bundleVersion)
		return t, err
	})
	if err != nil {
		return err
	}
	now := c.Now()
	var failures error
	for _, t := range tasks {
		machines, err := a.control.Fleet.List(ctx, t.owner, now)
		if err != nil {
			failures = errors.Join(failures, err)
			continue
		}
		limit := 256
		for _, m := range machines {
			if m.OwnerID != t.owner || !m.Online || !m.ResourceSync {
				continue
			}
			for _, h := range m.Harnesses {
				if limit == 0 {
					break
				}
				if !h.Available || !t.policy.Matches(m.ID, h.ID) {
					continue
				}
				limit--
				err := a.reconcileConfiguration(ctx, c.PublicOrigin, load, m, h.ID, t.policy, t.bundleVersion, now)
				var p *contract.Problem
				if err != nil && !errors.As(err, &p) {
					failures = errors.Join(failures, err)
				}
			}
		}
	}
	return failures
}

func (a *App) reconcileConfiguration(ctx context.Context, origin string, load controlhttp.LoadResourceSnapshot,
	m fleet.Machine, harness string, policy fleet.ConfigurationPolicy, bundleVersion int64, now time.Time) error {
	repo := a.control.Fleet
	return pgutil.WithTransaction(ctx, a.state, func(ctx context.Context, tx pgx.Tx) error {
		current, err := repo.ConfigurationProgress(ctx, m.OwnerID, policy.ResourceID, m.ID, harness)
		if err != nil {
			return err
		}
		op := current.Latest
		currentPolicy := op.InstanceID == m.InstanceID && op.PolicyVersion != nil && *op.PolicyVersion == policy.Version
		if m.ControllerURL != "" {
			origin = m.ControllerURL
		}
		// A saved package depends only on its version and the Node origin. Skip
		// decompressing and repacking unchanged bundles on every scheduler tick.
		if currentPolicy && bundleVersion > 0 && current.Spec.ResourceVersion == bundleVersion &&
			current.Spec.ResourceKind == fleet.SkillBundleKind && current.Spec.ArchiveOrigin == origin &&
			(op.Status != "succeeded" || !current.Result.Supported || !op.ExpiresAt.After(now) || op.Action == "apply" ||
				op.Action == "preview" && (!current.CanApply() || current.Result.CurrentHash == current.Result.ResultHash) ||
				op.Action == "targets" && !current.SupportsBundle()) {
			return nil
		}
		snapshot, err := load(ctx, m.OwnerID, policy.ResourceID, m, origin)
		if err != nil {
			return err
		}
		if snapshot.Category != "mcp" && snapshot.Category != "skill" {
			return nil
		}
		sum := sha256.Sum256(snapshot.Content)
		hash := hex.EncodeToString(sum[:])
		spec := fleet.ResourceIntent{ResourceVersion: snapshot.Version, ContentHash: hash}
		inline := snapshot.Bind(&spec)
		if snapshot.Kind == fleet.SkillBundleKind {
			spec.ArchiveOrigin = origin
		}
		action, expires := "targets", now.Add(10*time.Minute)
		var secret []byte
		if currentPolicy && current.Spec.ResourceKind == snapshot.Kind && current.Spec.ResourceVersion == snapshot.Version && current.Spec.ContentHash == hash {
			if op.Status != "succeeded" || !current.Result.Supported || !op.ExpiresAt.After(now) {
				return nil
			}
			switch op.Action {
			case "targets":
				suffix := "-user-skills"
				if snapshot.Category == "mcp" {
					suffix = "-user-mcp"
				}
				for _, target := range current.Result.Targets {
					if strings.HasSuffix(target.ID, suffix) && target.Supports(snapshot.Kind, "user") && target.Fits(snapshot.Kind, len(snapshot.Content)) {
						spec.TargetID, spec.Scope = target.ID, "user"
						break
					}
				}
				if spec.TargetID == "" {
					return nil
				}
				action, secret = "preview", inline
			case "preview":
				if !current.CanApply() || current.Result.CurrentHash == current.Result.ResultHash {
					return nil
				}
				spec.TargetID, spec.Scope = current.Spec.TargetID, current.Spec.Scope
				spec.ExpectedTargetHash, spec.ExpectedResultHash = current.Result.CurrentHash, current.Result.ResultHash
				spec.SourceOperationID = op.ID
				action, secret, expires = "apply", inline, op.ExpiresAt
			default:
				return nil
			}
		}
		if spec.TargetID != "" {
			if err := pgutil.LockTransactionKey(ctx, tx, "config-target", m.ID+":"+spec.TargetID); err != nil {
				return err
			}
			var busy bool
			err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM aib_cp_fleet_sync_intents WHERE machine_id=$1
                AND record->>'targetId'=$2 AND status='pending' AND expires_at>$3 AND id<>$4)`, m.ID, spec.TargetID, now, op.ID).Scan(&busy)
			if err != nil || busy {
				return err
			}
		}
		raw, err := json.Marshal(spec)
		if err != nil {
			return err
		}
		key := fleet.SyncKey{Domain: fleet.ConfigurationSync, MachineID: m.ID, HarnessID: harness, ResourceID: policy.ResourceID, Purpose: "automatic"}
		_, _, changes, err := repo.QueueSync(ctx, m.OwnerID, fleet.SyncRequest{Key: key, InstanceID: m.InstanceID, ExpectedVersion: op.Version,
			PolicyVersion: &policy.Version, Action: action, Desired: raw, Secret: secret, ExpiresAt: expires}, now)
		if err == nil {
			pgutil.AfterCommit(ctx, func() { a.control.Publish(changes) })
		}
		return err
	})
}
