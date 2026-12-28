package platform

import (
	"context"
	"encoding/json"
	"errors"
)

// Native adapters only prepare mutations. AccountSync owns backup, commit,
// read-back verification and rollback while holding its transaction lock.
type accountTransfer struct {
	ctx      context.Context
	s        *AccountSync
	profile  HarnessConfig
	paths    accountSyncPaths
	env      map[string]string
	selected []string
}

type accountWritePlan struct {
	changes        accountChanges
	keyringChanges accountKeyringChanges
	warnings       []string
	mode           string
}

func newAccountWritePlan(profile HarnessConfig, s *AccountSync, mode string) *accountWritePlan {
	// Removing a stale managed environment lets a native file take effect.
	changes := accountChanges{}
	if profile.external == nil {
		changes[s.envPath(profile.ID)] = nil
	}
	return &accountWritePlan{
		changes:        changes,
		keyringChanges: accountKeyringChanges{},
		mode:           mode,
	}
}

func (plan *accountWritePlan) putJSON(path string, value any) error {
	raw, err := json.Marshal(value)
	if err != nil {
		return err
	}
	plan.changes[path] = raw
	return nil
}

func (plan *accountWritePlan) replaceCredentials(path string, raw json.RawMessage) error {
	normalized, err := normalizedAccountJSON(raw)
	if err != nil {
		return err
	}
	plan.changes[path] = normalized
	return nil
}

func clearFileAccount(t accountTransfer, plan *accountWritePlan) error {
	plan.changes[t.paths.Auth] = nil
	return nil
}

func exportCredentialObject(vendor, path, format, kind string) (AccountPayloadEnvelope, error) {
	p := AccountPayloadEnvelope{Version: 1, Vendor: vendor}
	obj, exists, err := accountReadObject(path)
	if err != nil {
		return p, err
	}
	if !exists || len(obj) == 0 {
		return p, errAccountNotPortable
	}
	p.RawJSON, err = json.Marshal(obj)
	p.Format, p.AuthKind = format, kind
	return p, err
}

func exportManagedKey(vendor, format, token string) (AccountPayloadEnvelope, string, error) {
	return AccountPayloadEnvelope{Version: 1, Vendor: vendor, Format: format, AuthKind: "api_key", Token: token}, "managed_env", nil
}

func exportCodexAccount(t accountTransfer) (AccountPayloadEnvelope, string, error) {
	p, err := exportCredentialObject("codex", t.paths.Auth, "codex_auth_json_v1", "api_key")
	if err == nil {
		obj, _ := accountJSONObject(p.RawJSON)
		if len(obj["tokens"]) > 0 && string(obj["tokens"]) != "null" || accountString(obj, "auth_mode") == "chatgpt" {
			p.AuthKind = "oauth_session"
		}
	}
	return p, "file", err
}

func importCodexAccount(t accountTransfer, p AccountPayloadEnvelope, plan *accountWritePlan) error {
	var err error
	if p.Format == "codex_api_key_v1" {
		err = plan.putJSON(t.paths.Auth, map[string]string{"OPENAI_API_KEY": p.Token})
	} else {
		err = plan.replaceCredentials(t.paths.Auth, p.RawJSON)
	}
	if err != nil {
		return err
	}
	keyring, err := t.s.codexKeyring(t.paths)
	if err != nil {
		return err
	}
	if keyring {
		plan.warnings = append(plan.warnings, codexKeyringGuidance)
	}
	return nil
}

func exportClaudeAccount(t accountTransfer) (AccountPayloadEnvelope, string, error) {
	if token := t.env["ANTHROPIC_API_KEY"]; token != "" {
		return exportManagedKey("claude", "claude_api_key_v1", token)
	}
	p, err := exportCredentialObject("claude", t.paths.Auth, "claude_credentials_v1", "oauth_session")
	return p, "file", err
}

func importClaudeAccount(t accountTransfer, p AccountPayloadEnvelope, plan *accountWritePlan) error {
	if p.Format == "claude_api_key_v1" {
		t.env["ANTHROPIC_API_KEY"], plan.mode = p.Token, "managed_env"
		return nil
	}
	return plan.replaceCredentials(t.paths.Auth, p.RawJSON)
}

func exportQwenAccount(t accountTransfer) (AccountPayloadEnvelope, string, error) {
	for _, name := range []string{"DASHSCOPE_API_KEY", "OPENAI_API_KEY"} {
		if token := t.env[name]; token != "" {
			return exportManagedKey("qwen", "qwen_api_key_v1", token)
		}
	}
	p, err := exportCredentialObject("qwen", t.paths.Auth, "qwen_oauth_v1", "oauth_session")
	if err != nil {
		return p, "file", err
	}
	settings, _, err := accountReadObject(t.paths.Settings)
	if err != nil {
		return p, "file", err
	}
	security, _ := accountJSONObject(settings["security"])
	auth, _ := accountJSONObject(security["auth"])
	if value := accountString(auth, "selectedType"); value != "" {
		p.ConfigFields = map[string]string{"selectedType": value}
	}
	return p, "file", nil
}

func importQwenAccount(t accountTransfer, p AccountPayloadEnvelope, plan *accountWritePlan) error {
	selectedType := p.ConfigFields["selectedType"]
	if p.Format == "qwen_api_key_v1" {
		t.env["OPENAI_API_KEY"], t.env["DASHSCOPE_API_KEY"], plan.mode = p.Token, p.Token, "managed_env"
		if selectedType == "" {
			return nil
		}
	} else {
		if err := plan.replaceCredentials(t.paths.Auth, p.RawJSON); err != nil {
			return err
		}
		if selectedType == "" {
			selectedType = "qwen-oauth"
		}
	}
	raw, err := mergeQwenSettings(t.paths.Settings, selectedType)
	if err != nil {
		return err
	}
	plan.changes[t.paths.Settings] = raw
	return nil
}

var copilotTokenFields = []string{"github_token", "githubToken", "oauth_token", "token"}

func exportCopilotAccount(t accountTransfer) (AccountPayloadEnvelope, string, error) {
	if token := t.env["COPILOT_GITHUB_TOKEN"]; token != "" {
		return exportManagedKey("copilot", "copilot_token_v1", token)
	}
	p := AccountPayloadEnvelope{Version: 1, Vendor: "copilot"}
	obj, _, _, err := copilotReadConfig(t.paths.Auth)
	if err != nil {
		return p, "file", err
	}
	for _, name := range copilotTokenFields {
		if value := accountString(obj, name); value != "" {
			p.Token, p.Format, p.AuthKind = value, "copilot_token_v1", "api_key"
			return p, "file", nil
		}
	}
	return p, "file", errAccountNotPortable
}

func importCopilotAccount(t accountTransfer, p AccountPayloadEnvelope, plan *accountWritePlan) error {
	t.env["COPILOT_GITHUB_TOKEN"], plan.mode = p.Token, "managed_env"
	return nil
}

func clearCopilotAccount(t accountTransfer, plan *accountWritePlan) error {
	// Only strict JSON can be safely rewritten without losing comments.
	obj, exists, strictJSON, err := copilotReadConfig(t.paths.Auth)
	if err != nil || !exists {
		return err
	}
	if !strictJSON {
		plan.warnings = append(plan.warnings, "Copilot config.json uses JSONC comments and was preserved; managed environment was cleared.")
		return nil
	}
	for _, key := range copilotTokenFields {
		delete(obj, key)
	}
	return plan.putJSON(t.paths.Auth, obj)
}

func mergeQwenSettings(path, selectedType string) ([]byte, error) {
	settings, _, err := accountReadObject(path)
	if err != nil {
		return nil, err
	}
	nested := func(parent map[string]json.RawMessage, key string) (map[string]json.RawMessage, error) {
		if raw, exists := parent[key]; exists {
			return accountJSONObject(raw)
		}
		return map[string]json.RawMessage{}, nil
	}
	security, err := nested(settings, "security")
	if err != nil {
		return nil, errors.New("Qwen settings security must be a JSON object")
	}
	auth, err := nested(security, "auth")
	if err != nil {
		return nil, errors.New("Qwen settings security.auth must be a JSON object")
	}
	auth["selectedType"], _ = json.Marshal(selectedType)
	security["auth"], _ = json.Marshal(auth)
	settings["security"], _ = json.Marshal(security)
	return json.Marshal(settings)
}
