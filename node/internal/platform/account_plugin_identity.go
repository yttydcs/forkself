package platform

import (
	"encoding/json"
	"maps"
)

func codexNativeIdentity(p *AccountPayloadEnvelope, _ []byte) error {
	if p.Format == "codex_api_key_v1" {
		p.RawJSON, _ = json.Marshal(map[string]string{"OPENAI_API_KEY": p.Token})
		p.Format, p.Token = "codex_auth_json_v1", ""
	}
	return nil
}

func piNativeIdentity(p *AccountPayloadEnvelope, appliedConfig []byte) error {
	// Push may add provider keys. Compare the exact planned file in the same
	// canonical form used by capture without changing the cloud payload.
	if p.Format == "pi_auth_providers_v1" && appliedConfig != nil {
		models, err := normalizedAccountJSON(appliedConfig)
		if err != nil {
			return err
		}
		p.ConfigFields = maps.Clone(p.ConfigFields)
		if p.ConfigFields == nil {
			p.ConfigFields = map[string]string{}
		}
		p.ConfigFields["modelsJson"] = string(models)
	}
	return nil
}

func qwenNativeIdentity(p *AccountPayloadEnvelope, _ []byte) error {
	switch p.Format {
	case "qwen_oauth_v1":
		selectedType := p.ConfigFields["selectedType"]
		if selectedType == "" {
			selectedType = "qwen-oauth"
		}
		p.ConfigFields = map[string]string{"selectedType": selectedType}
	case "qwen_api_key_v1":
		p.ConfigFields = nil
	}
	return nil
}

func antigravityNativeIdentity(p *AccountPayloadEnvelope, _ []byte) error {
	antigravityObservedIdentity(p)
	return nil
}

func antigravityObservedIdentity(p *AccountPayloadEnvelope) {
	if p.Format == "antigravity_oauth_token_v1" {
		p.Token = antigravityStableTokenIdentity(p.Token)
	}
}
