package fleet

import (
	"context"
	"encoding/json"
	"regexp"
	"slices"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/contract"
)

var (
	pluginHarnessID = regexp.MustCompile(`^[a-z][a-z0-9_-]{0,47}$`)
	pluginVersion   = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`)
)

func validHarnessPlugin(h Harness) bool {
	if h.Protocol != "acp" || !pluginHarnessID.MatchString(h.ID) || !pluginVersion.MatchString(h.PluginVersion) {
		return false
	}
	for _, preset := range defaultManagedHarnesses() {
		if h.ID == preset.ID {
			return false
		}
	}
	return true
}

func (m Machine) reportedHarness(id string) Harness {
	for _, h := range m.Harnesses {
		if h.ID == id {
			return h
		}
	}
	return Harness{}
}

func changedPluginCatalogs(before, after []Harness) []string {
	type identity struct{ version, provider string }
	versions := make(map[string]identity)
	for _, h := range before {
		if h.PluginVersion != "" {
			versions[h.ID] = identity{h.PluginVersion, h.AccountProvider}
		}
	}
	var changed []string
	for _, h := range after {
		if versions[h.ID] != (identity{h.PluginVersion, h.AccountProvider}) {
			changed = append(changed, h.ID)
		}
		delete(versions, h.ID)
	}
	for id := range versions {
		changed = append(changed, id)
	}
	slices.Sort(changed)
	return changed
}

// A version change (including replacing a legacy alias) is an identity
// change. Even a stale snapshot is unsafe as a fallback for the new adapter.
func (m Machine) invalidateChangedPlugins(ctx context.Context, tx pgx.Tx, next []Harness, now time.Time) (contract.CommittedChanges, error) {
	out, err := m.supersedeReplacedPluginAccounts(ctx, tx, next, now)
	if err != nil {
		return nil, err
	}
	for _, id := range changedPluginCatalogs(m.Harnesses, next) {
		if err := invalidateCatalogSnapshot(ctx, tx, m.ID, id, now, true); err != nil {
			return nil, err
		}
		out = emit(out, m.ID, "catalog", id)
	}
	return out, nil
}

// Missing negotiated capabilities alone do not establish a replacement.
// Compare with the intent, not just the last heartbeat: A -> unknown -> B
// must revoke A's queued commands even if A is later reinstalled.
func (m Machine) supersedeReplacedPluginAccounts(ctx context.Context, tx pgx.Tx, next []Harness, now time.Time) (contract.CommittedChanges, error) {
	providers := make(map[string]string)
	for _, h := range next {
		if h.AccountProvider == "" && (h.PluginVersion != "" || !h.Available) {
			continue
		}
		old := m.reportedHarness(h.ID)
		if old.Available && old.PluginVersion == h.PluginVersion && old.AccountProvider == h.AccountProvider {
			continue
		}
		providers[h.ID] = h.AccountProvider
	}
	if len(providers) == 0 {
		return nil, nil
	}
	rows, err := tx.Query(ctx, `WITH superseded AS (
		UPDATE aib_cp_fleet_sync_intents i SET status='superseded',secret=NULL,updated_at=$3
		FROM jsonb_each_text($2::jsonb) p(harness,provider)
		WHERE i.machine_id=$1 AND i.domain='account' AND i.status='pending' AND i.harness_id=p.harness
			AND i.record->>'vendor' LIKE 'plugin-%' AND i.record->>'vendor'<>p.provider
		RETURNING i.id
	), retired AS (
		UPDATE aib_cp_commands SET retired=true,updated_at=$3 WHERE id IN (SELECT id FROM superseded) AND result IS NULL
	), cleared AS (
		UPDATE aib_cp_fleet_sync_targets SET pending_command_id=NULL,updated_at=$3
		WHERE domain='account' AND machine_id=$1 AND pending_command_id IN (SELECT id FROM superseded)
	) SELECT id FROM superseded`, m.ID, providers, now)
	if err != nil {
		return nil, err
	}
	ids, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		return nil, err
	}
	var changes contract.CommittedChanges
	for _, id := range ids {
		changes = emit(changes, m.ID, "sync_operation", id)
	}
	return changes, nil
}

func isPluginCommandCatalog(raw json.RawMessage) bool {
	var result struct {
		Kind, DefaultModelID, ModelID, Error, ErrorCode string
		Catalog                                         struct {
			State, Activity, ModelID, Error, ErrorCode string
		}
		Capabilities struct {
			Models, ModelSelection *bool
			Commands               bool
		}
		Models []json.RawMessage
		Tokens []struct{ Kind, Prefix, Name string }
	}
	if json.Unmarshal(raw, &result) != nil {
		return false
	}
	c, caps := result.Catalog, result.Capabilities
	if result.Kind != "catalog" || result.DefaultModelID != "" || result.ModelID != "" || result.Error != "" || result.ErrorCode != "" ||
		c.State != "ready" || c.Activity == "failed" || c.ModelID != "" || c.Error != "" || c.ErrorCode != "" ||
		!caps.Commands || caps.Models == nil || *caps.Models || caps.ModelSelection == nil || *caps.ModelSelection ||
		result.Models == nil || len(result.Models) != 0 || len(result.Tokens) == 0 || len(result.Tokens) > 100 {
		return false
	}
	for _, token := range result.Tokens {
		if token.Kind != "command" || token.Prefix != "/" || !label(token.Name, 256) {
			return false
		}
	}
	return true
}

func (i SyncIntent) policyRequest() SyncRequest {
	return SyncRequest{Key: i.SyncKey, PolicyVersion: i.PolicyVersion, Action: i.Action, Desired: i.Desired}
}

// A previously queued operation may target an ID now owned by an external
// adapter. Recheck the local plugin contract before releasing any content.
func pluginSyncAllowed(req SyncRequest) bool {
	switch req.Key.Domain {
	case ResourceSync:
	case ConfigurationSync:
		if req.PolicyVersion == nil {
			return false
		}
	default:
		return false
	}
	if req.Action == "targets" {
		return len(req.Secret) == 0
	}
	var spec ResourceIntent
	if json.Unmarshal(req.Desired, &spec) != nil || spec.TargetID != req.Key.HarnessID+"-user-skills" || spec.Scope != "user" {
		return false
	}
	return spec.ResourceKind == "skill" && spec.Filename == "SKILL.md" ||
		spec.ResourceKind == SkillBundleKind && spec.Filename == SkillBundleFilename
}
