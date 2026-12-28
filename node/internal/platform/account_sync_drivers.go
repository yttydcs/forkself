package platform

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
)

func accountString(obj map[string]json.RawMessage, key string) string {
	var value string
	_ = json.Unmarshal(obj[key], &value)
	return value
}

// Provider references are detected recursively without interpreting or executing
// them. Unknown upstream fields remain intact in capture and merge operations.
func accountReferences(raw json.RawMessage) (command, environment bool) {
	var value any
	if json.Unmarshal(raw, &value) != nil {
		return false, false
	}
	var walk func(any)
	walk = func(v any) {
		switch v := v.(type) {
		case string:
			command = command || strings.HasPrefix(strings.TrimSpace(v), "!")
			environment = environment || strings.HasPrefix(strings.TrimSpace(v), "$")
		case map[string]any:
			for _, item := range v {
				walk(item)
			}
		case []any:
			for _, item := range v {
				walk(item)
			}
		}
	}
	walk(value)
	return
}

func providerAuthKind(raw json.RawMessage) string {
	var value map[string]json.RawMessage
	_ = json.Unmarshal(raw, &value)
	if accountString(value, "type") == "oauth" {
		return "oauth_session"
	}
	return "api_key"
}

func accountSelected(id string, selected []string) bool {
	if len(selected) == 0 {
		return true
	}
	for _, key := range selected {
		if key == id {
			return true
		}
	}
	return false
}

func (s *AccountSync) Inspect(ctx context.Context, profile HarnessConfig, cwd string) (MachineAccountState, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.inspect(ctx, profile, cwd)
}

func (s *AccountSync) inspect(ctx context.Context, profile HarnessConfig, cwd string) (MachineAccountState, error) {
	return s.inspectAccount(ctx, profile, cwd, true)
}

var errAccountNotPortable = errors.New("no portable local account credentials are available")

func (s *AccountSync) Capture(ctx context.Context, profile HarnessConfig, selected []string) (AccountPayloadEnvelope, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := ctx.Err(); err != nil {
		return AccountPayloadEnvelope{}, err
	}
	paths, err := s.resolve(profile)
	if err != nil {
		return AccountPayloadEnvelope{}, err
	}
	env, err := s.transferEnv(profile)
	if err != nil {
		return AccountPayloadEnvelope{}, err
	}
	payload, _, err := s.capture(ctx, profile, paths, env, selected)
	if err == nil {
		_, err = canonicalAccountPayload(payload)
	}
	return payload, err
}

func (s *AccountSync) capture(ctx context.Context, profile HarnessConfig, paths accountSyncPaths, env map[string]string, selected []string) (AccountPayloadEnvelope, string, error) {
	plugin := accountPluginFor(profile)
	if plugin == nil || plugin.exportAccount == nil {
		return AccountPayloadEnvelope{}, "", errAccountNotPortable
	}
	return plugin.exportAccount(accountTransfer{ctx: ctx, s: s, profile: profile, paths: paths, env: env, selected: selected})
}

func (s *AccountSync) Apply(ctx context.Context, profile HarnessConfig, payload AccountPayloadEnvelope, selected []string, cwd string) (AccountSyncResult, error) {
	return s.changeAccount(ctx, profile, &payload, selected, cwd)
}

func (s *AccountSync) Clear(ctx context.Context, profile HarnessConfig, selected []string, cwd string) (AccountSyncResult, error) {
	return s.changeAccount(ctx, profile, nil, selected, cwd)
}

func (s *AccountSync) changeAccount(ctx context.Context, profile HarnessConfig, payload *AccountPayloadEnvelope, selected []string, cwd string) (AccountSyncResult, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := ctx.Err(); err != nil {
		return AccountSyncResult{}, err
	}
	plugin := accountPluginFor(profile)
	if plugin == nil {
		return AccountSyncResult{}, errors.New("this Harness has no account sync driver")
	}
	if payload != nil {
		if err := validateAccountPayload(*payload, plugin.vendor); err != nil {
			return AccountSyncResult{}, err
		}
	}
	paths, err := s.resolve(profile)
	if err != nil {
		return AccountSyncResult{}, err
	}
	env, err := s.transferEnv(profile)
	if err != nil {
		return AccountSyncResult{}, err
	}
	transfer := accountTransfer{ctx: ctx, s: s, profile: profile, paths: paths, env: env, selected: selected}
	plan := newAccountWritePlan(profile, s, "native_file")
	action := "push"
	if payload == nil {
		if plugin.clear == nil {
			return AccountSyncResult{}, errors.New("this Harness does not support clearing accounts")
		}
		action, plan.mode = "clear", ""
		err = plugin.clear(transfer, plan)
	} else {
		if plugin.importAccount == nil {
			return AccountSyncResult{}, errors.New("this Harness does not support account import")
		}
		err = plugin.importAccount(transfer, *payload, plan)
	}
	if err != nil {
		return AccountSyncResult{}, err
	}
	if plan.mode == "managed_env" {
		if err := plan.putJSON(s.envPath(profile.ID), env); err != nil {
			return AccountSyncResult{}, err
		}
	}
	return s.mutate(ctx, profile, action, plan.mode, plan.changes, plan.keyringChanges, plan.warnings, cwd, payload, selected, plan.changes[paths.Config])
}
