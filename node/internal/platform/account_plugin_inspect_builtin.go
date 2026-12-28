package platform

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"time"

	"github.com/BurntSushi/toml"
)

var codexAccountProbe = accountProbe{
	pathLabel: "$CODEX_HOME/auth.json", strategy: "file_replace", pushModes: []string{"native_file"}, canInspectQuota: true,
	paths: func(s *AccountSync, home string) (accountSyncPaths, error) {
		root := s.accountDir(home, "CODEX_HOME", ".codex")
		return accountSyncPaths{Auth: filepath.Join(root, "auth.json"), Config: filepath.Join(root, "config.toml")}, nil
	},
	formats: map[string]accountCredentialFormat{
		"codex_auth_json_v1": {kinds: []string{"api_key", "oauth_session"}, shape: "json"},
		"codex_api_key_v1":   {kinds: []string{"api_key"}, shape: "token"},
	},
	inspect: inspectCodexCredentials,
}

func inspectCodexCredentials(r accountProbeRequest, state *MachineAccountState) error {
	s, payload, paths := r.sync, r.payload, r.paths
	if payload.Format == "codex_auth_json_v1" {
		state.AuthType = "apiKey"
		if payload.AuthKind == "oauth_session" {
			state.AuthType = "chatgpt"
			obj, _ := accountJSONObject(payload.RawJSON)
			tokens, _ := accountJSONObject(obj["tokens"])
			state.AccountID = shortText(accountString(tokens, "account_id"), 128)
		}
	}
	keyring, err := s.codexKeyring(paths)
	if err != nil {
		return err
	}
	state.QuotaStatus = "unavailable"
	if keyring {
		state.Warnings = append(state.Warnings, codexKeyringGuidance)
		if !state.Capabilities.CanPull {
			state.StorageMode, state.Capabilities.PullBlockedReason = "keyring", codexKeyringGuidance
		}
	}
	if !r.remoteQuota || s.inspectCodex == nil || r.cwd == "" {
		return nil
	}
	if info, err := os.Stat(r.cwd); err != nil || !info.IsDir() {
		return nil
	}
	// The live quota call is optional. Keep the local account status when
	// the executable is unavailable or the native account probe failed.
	executable, err := r.resolveExecutable(r.profile, true)
	if err != nil {
		return nil
	}
	r.profile.Command = executable
	result, err := s.inspectCodex(r.ctx, r.profile, r.cwd)
	if err != nil {
		return nil
	}
	state.Warnings = append(state.Warnings, result.Warnings...)
	if result.Account != nil && result.Account.Status != "unavailable" {
		account := result.Account
		state.Status, state.Email, state.Plan, state.AuthType = account.Status, account.Email, account.Plan, account.AuthType
		state.QuotaStatus, state.Quotas = account.QuotaStatus, account.Quotas
		if state.Quotas == nil {
			state.Quotas = []NativeAccountQuota{}
		}
		if account.Status == "authenticated" && !state.Capabilities.CanPull {
			state.StorageMode, state.Capabilities.PullBlockedReason = "keyring", codexKeyringGuidance
		}
	}
	return nil
}

var piAccountProbe = accountProbe{
	pathLabel: "$PI_CODING_AGENT_DIR/auth.json", strategy: "json_provider_merge", pushModes: []string{"native_file"},
	paths: func(s *AccountSync, home string) (accountSyncPaths, error) {
		root := s.accountDir(home, "PI_CODING_AGENT_DIR", ".pi", "agent")
		return accountSyncPaths{Auth: filepath.Join(root, "auth.json"), Settings: filepath.Join(root, "settings.json"), Config: filepath.Join(root, "models.json")}, nil
	},
	formats: map[string]accountCredentialFormat{
		"pi_auth_providers_v1": {kinds: []string{"provider_bundle"}, shape: "providers"},
	},
	inspect:     inspectProviderCredentials,
	validConfig: validPiAccountConfig,
}

func validPiAccountConfig(name, value string) bool {
	switch name {
	case "defaultProvider":
		return validConfigIdentity(value)
	case "defaultModel":
		return value != "" && len(value) <= 256 && !strings.ContainsAny(value, "\r\n\x00")
	case "modelsJson":
		if value == "" || len(value) > 65536 {
			return false
		}
		raw, err := normalizedAccountJSON([]byte(value))
		if err != nil {
			return false
		}
		if command, _ := accountReferences(raw); command {
			return false
		}
		_, err = accountJSONObject(raw)
		return err == nil
	}
	return false
}

var openCodeAccountProbe = accountProbe{
	pathLabel: "$XDG_DATA_HOME/opencode/auth.json", strategy: "json_provider_merge", pushModes: []string{"native_file"},
	paths: func(s *AccountSync, home string) (accountSyncPaths, error) {
		var paths accountSyncPaths
		paths.Auth = filepath.Join(s.accountDir(home, "XDG_DATA_HOME", ".local", "share"), "opencode", "auth.json")
		if runtime.GOOS == "windows" && s.getenv("XDG_DATA_HOME") == "" {
			_, exists, err := accountRead(paths.Auth, false, accountPayloadMaxBytes)
			if err != nil {
				return paths, err
			}
			if !exists && s.getenv("LOCALAPPDATA") != "" {
				other := filepath.Join(s.getenv("LOCALAPPDATA"), "opencode", "auth.json")
				_, exists, err = accountRead(other, false, accountPayloadMaxBytes)
				if err != nil {
					return paths, err
				}
				if exists {
					paths.Auth = other
				}
			}
		}
		return paths, nil
	},
	formats: map[string]accountCredentialFormat{
		"opencode_auth_providers_v1": {kinds: []string{"provider_bundle"}, shape: "providers"},
	},
	inspect: inspectProviderCredentials,
}

func inspectProviderCredentials(r accountProbeRequest, state *MachineAccountState) error {
	obj, _, err := accountReadObject(r.paths.Auth)
	if err != nil {
		return err
	}
	keys := make([]string, 0, len(obj))
	for key := range obj {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	for _, key := range keys {
		command, environment := accountReferences(obj[key])
		provider := AccountProvider{ID: key, AuthKind: providerAuthKind(obj[key]), Portable: !command && !environment}
		if !provider.Portable {
			provider.Note = "References a local environment variable or executable command."
		}
		state.Providers = append(state.Providers, provider)
	}
	if len(keys) > 0 {
		state.Status, state.StorageMode, state.AuthKind = "authenticated", "file", "provider_bundle"
	}
	return nil
}

var claudeAccountProbe = accountProbe{
	pathLabel: "$CLAUDE_CONFIG_DIR/.credentials.json", strategy: "env_or_file", pushModes: []string{"native_file", "managed_env"},
	paths: func(s *AccountSync, home string) (accountSyncPaths, error) {
		return accountSyncPaths{Auth: filepath.Join(s.accountDir(home, "CLAUDE_CONFIG_DIR", ".claude"), ".credentials.json")}, nil
	},
	formats: map[string]accountCredentialFormat{
		"claude_api_key_v1":     {kinds: []string{"api_key"}, shape: "token"},
		"claude_credentials_v1": {kinds: []string{"oauth_session"}, shape: "json"},
	},
	inspect: inspectClaudeCredentials,
}

func inspectClaudeCredentials(r accountProbeRequest, state *MachineAccountState) error {
	s, env, payload := r.sync, r.env, r.payload
	if s.getenv("ANTHROPIC_API_KEY") != "" {
		state.EnvOverrides = []string{"ANTHROPIC_API_KEY"}
		state.Warnings = append(state.Warnings, "Host ANTHROPIC_API_KEY overrides native OAuth credentials.")
		if env["ANTHROPIC_API_KEY"] == "" {
			state.Status, state.StorageMode = "authenticated", "env"
			if payload.Format == "" {
				state.AuthKind = "api_key"
			}
		}
	}
	if payload.Format == "claude_credentials_v1" {
		obj, _ := accountJSONObject(payload.RawJSON)
		oauth, _ := accountJSONObject(obj["claudeAiOauth"])
		state.Plan = shortText(accountString(oauth, "subscriptionType"), 128)
	}
	return nil
}

var qwenAccountProbe = accountProbe{
	pathLabel: "~/.qwen/oauth_creds.json", strategy: "file_plus_config", pushModes: []string{"native_file", "managed_env"},
	paths: func(_ *AccountSync, home string) (accountSyncPaths, error) {
		return accountSyncPaths{Auth: filepath.Join(home, ".qwen", "oauth_creds.json"), Settings: filepath.Join(home, ".qwen", "settings.json")}, nil
	},
	formats: map[string]accountCredentialFormat{
		"qwen_oauth_v1":   {kinds: []string{"oauth_session"}, shape: "json"},
		"qwen_api_key_v1": {kinds: []string{"api_key"}, shape: "token"},
	},
	validConfig: func(name, value string) bool { return name == "selectedType" && validConfigIdentity(value) },
	inspect:     inspectQwenCredentials,
}

func inspectQwenCredentials(r accountProbeRequest, state *MachineAccountState) error {
	s, payload := r.sync, r.payload
	if payload.Format == "qwen_oauth_v1" {
		state.AuthType = payload.ConfigFields["selectedType"]
		obj, _ := accountJSONObject(payload.RawJSON)
		var expiry int64
		_ = json.Unmarshal(obj["expiry_date"], &expiry)
		if expiry > 0 && expiry < s.now().UnixMilli() {
			state.Warnings = append(state.Warnings, "Qwen OAuth access token is expired; the native CLI may need to refresh it.")
		}
	}
	return nil
}

var copilotAccountProbe = accountProbe{
	pathLabel: "$COPILOT_HOME/config.json", strategy: "env_or_file", pushModes: []string{"managed_env"},
	paths: func(s *AccountSync, home string) (accountSyncPaths, error) {
		return accountSyncPaths{Auth: filepath.Join(s.accountDir(home, "COPILOT_HOME", ".copilot"), "config.json")}, nil
	},
	formats: map[string]accountCredentialFormat{
		"copilot_token_v1": {kinds: []string{"api_key"}, shape: "token"},
	},
	inspect: inspectCopilotCredentials,
}

func inspectCopilotCredentials(r accountProbeRequest, state *MachineAccountState) error {
	s, paths := r.sync, r.paths
	if !state.Capabilities.CanPull {
		_, exists, _, err := copilotReadConfig(paths.Auth)
		if err != nil {
			return err
		}
		if runtime.GOOS == "darwin" || runtime.GOOS == "windows" {
			state.StorageMode = "keyring"
		} else if exists {
			state.StorageMode = "file"
		}
	}
	for _, key := range []string{"COPILOT_GITHUB_TOKEN", "GH_TOKEN", "GITHUB_TOKEN"} {
		if s.getenv(key) != "" {
			state.EnvOverrides = append(state.EnvOverrides, key)
		}
	}
	if len(state.EnvOverrides) > 0 {
		state.Status, state.StorageMode, state.AuthKind = "authenticated", "env", "api_key"
		state.Warnings = append(state.Warnings, "Host GitHub token variables take precedence over stored Copilot credentials.")
	}
	if !state.Capabilities.CanPull {
		state.Capabilities.PullBlockedReason = copilotKeyringGuidance
	}
	return nil
}

var antigravityAccountProbe = accountProbe{
	pathLabel: "~/.gemini/antigravity-cli/antigravity-oauth-token", strategy: "adc_or_file", pushModes: []string{"native_file", "managed_env"}, canInspectQuota: true,
	paths: func(s *AccountSync, home string) (accountSyncPaths, error) {
		return accountSyncPaths{
			Auth:           filepath.Join(home, ".gemini", "antigravity-cli", "antigravity-oauth-token"),
			StandaloneAuth: filepath.Join(home, ".gemini", "jetski-standalone-oauth-token"),
			HostADC:        s.accountDir(home, "GOOGLE_APPLICATION_CREDENTIALS", ".config", "gcloud", "application_default_credentials.json"),
		}, nil
	},
	formats: map[string]accountCredentialFormat{
		"antigravity_adc_v1":         {kinds: []string{"service_credentials"}, shape: "json"},
		"antigravity_oauth_token_v1": {kinds: []string{"oauth_session"}, shape: "token", validToken: func(token string) bool { return normalizeAntigravityOAuthToken(token) != "" }},
	},
	inspect: inspectAntigravityCredentials,
}

func inspectAntigravityCredentials(r accountProbeRequest, state *MachineAccountState) error {
	s, mode, payload := r.sync, r.mode, r.payload
	if mode == "managed_env" || payload.Format == "antigravity_adc_v1" {
		state.PathLabel = "GCP ADC credentials"
	} else if mode == "keyring" {
		state.PathLabel = "系统钥匙串 (gemini:antigravity)"
	}
	if payload.Format == "antigravity_oauth_token_v1" {
		email, authMethod, expiry := antigravityTokenMeta(payload.Token)
		state.Email = email
		if authMethod != "" {
			state.AuthType = authMethod
		} else {
			state.AuthType = "oauth"
		}
		state.QuotaStatus = "unavailable"
		if r.remoteQuota && s.inspectAntigravity != nil {
			quotaRes, qErr := s.inspectAntigravity(r.ctx, r.profile, r.paths, mode, payload.Token)
			if qErr == nil {
				if quotaRes.Plan != "" {
					state.Plan = quotaRes.Plan
				}
				if len(quotaRes.Quotas) > 0 {
					state.QuotaStatus = "available"
					state.Quotas = quotaRes.Quotas
				}
				state.Warnings = append(state.Warnings, quotaRes.Warnings...)
			} else {
				state.Warnings = append(state.Warnings, "未能读取 Antigravity 实时额度："+qErr.Error())
			}
		}
		if state.QuotaStatus != "available" && expiry != "" {
			if parsed, err := time.Parse(time.RFC3339Nano, expiry); err == nil && parsed.Before(s.now()) {
				state.Warnings = append(state.Warnings, "Antigravity OAuth access token 已过期，下次运行 agy 时将自动使用 refresh_token 刷新。")
			}
		}
	}
	if !state.Capabilities.CanPull {
		state.Capabilities.PullBlockedReason = "本机未检测到 Antigravity 登录凭据（系统钥匙串 gemini:antigravity、Token 文件或 GCP ADC），请先登录 agy 后刷新探测，或直接从云端下发。"
	}
	return nil
}

const codexKeyringGuidance = `Codex 当前使用系统钥匙串保存凭据，请在 ~/.codex/config.toml 设置 cli_auth_credentials_store = "file" 后重新登录，或直接配置 API Key。`
const antigravityKeyringGuidance = "桌面端 Antigravity 默认使用系统钥匙串，跨机/集群同步建议使用 GCP ADC 凭证或无头 Token 文件。"
const copilotKeyringGuidance = "Copilot 桌面端凭据保存在系统钥匙串或宿主机环境变量中，无法直接拉取；建议在云端添加 Fine-grained GitHub PAT 后下发。"

func stripJSONComments(raw []byte) []byte {
	text := strings.TrimPrefix(string(raw), "\ufeff")
	out := make([]byte, 0, len(text))
	inString := false
	escaped := false
	for i := 0; i < len(text); i++ {
		c := text[i]
		if inString {
			out = append(out, c)
			if escaped {
				escaped = false
			} else if c == '\\' {
				escaped = true
			} else if c == '"' {
				inString = false
			}
			continue
		}
		if c == '"' {
			inString = true
			out = append(out, c)
			continue
		}
		if c == '/' && i+1 < len(text) && text[i+1] == '/' {
			for i += 2; i < len(text) && text[i] != '\n'; i++ {
			}
			if i < len(text) && text[i] == '\n' {
				out = append(out, '\n')
			}
			continue
		}
		if c == '/' && i+1 < len(text) && text[i+1] == '*' {
			for i += 2; i+1 < len(text) && !(text[i] == '*' && text[i+1] == '/'); i++ {
			}
			i++
			continue
		}
		out = append(out, c)
	}
	return out
}

func copilotReadConfig(path string) (map[string]json.RawMessage, bool, bool, error) {
	raw, exists, err := accountRead(path, false, accountPayloadMaxBytes)
	if err != nil || !exists {
		return map[string]json.RawMessage{}, exists, true, err
	}
	if obj, err := accountJSONObject(raw); err == nil {
		return obj, true, true, nil
	}
	if obj, err := accountJSONObject(stripJSONComments(raw)); err == nil {
		return obj, true, false, nil
	}
	return nil, true, false, nil
}

func (s *AccountSync) codexKeyring(paths accountSyncPaths) (bool, error) {
	raw, exists, err := accountRead(paths.Config, false, 1<<20)
	if err != nil || !exists {
		return false, err
	}
	var config struct {
		Store string `toml:"cli_auth_credentials_store"`
	}
	if toml.Unmarshal(raw, &config) != nil {
		return false, errors.New("cannot parse Codex credential storage configuration")
	}
	return config.Store == "keyring", nil
}
