package platform

import (
	"encoding/json"
	"errors"
	"strings"
)

func exportProviderAccount(t accountTransfer, vendor string) (AccountPayloadEnvelope, string, error) {
	p := AccountPayloadEnvelope{Version: 1, Vendor: vendor}
	obj, _, err := accountReadObject(t.paths.Auth)
	if err != nil {
		return p, "file", err
	}
	p.Providers = map[string]json.RawMessage{}
	for id, raw := range obj {
		command, environment := accountReferences(raw)
		if accountSelected(id, t.selected) && !command && !environment {
			p.Providers[id] = raw
		}
	}
	p.Format, p.AuthKind = vendor+"_auth_providers_v1", "provider_bundle"
	if len(p.Providers) == 0 {
		return p, "file", errAccountNotPortable
	}
	return p, "file", nil
}

func exportOpenCodeAccount(t accountTransfer) (AccountPayloadEnvelope, string, error) {
	return exportProviderAccount(t, "opencode")
}

func exportPiAccount(t accountTransfer) (AccountPayloadEnvelope, string, error) {
	p, mode, err := exportProviderAccount(t, "pi")
	if err != nil {
		return p, mode, err
	}

	// Companion settings are optional. Keep the existing portability rule:
	// export usable provider credentials even when local metadata cannot travel.
	fields := map[string]string{}
	if settings, exists, sErr := accountReadObject(t.paths.Settings); sErr == nil && exists {
		if dp := accountString(settings, "defaultProvider"); dp != "" && validConfigIdentity(dp) {
			fields["defaultProvider"] = dp
		}
		if dm := accountString(settings, "defaultModel"); dm != "" && len(dm) <= 256 && !strings.ContainsAny(dm, "\r\n\x00") {
			fields["defaultModel"] = dm
		}
	}
	if raw, exists, readErr := accountRead(t.paths.Config, false, 65536); readErr == nil && exists && len(raw) > 0 {
		if models, jsonErr := normalizedAccountJSON(raw); jsonErr == nil {
			command, _ := accountReferences(models)
			if _, objErr := accountJSONObject(models); objErr == nil && !command {
				fields["modelsJson"] = string(models)
			}
		}
	}
	if len(fields) > 0 {
		p.ConfigFields = fields
	}
	return p, mode, nil
}

func importProviderAccount(t accountTransfer, p AccountPayloadEnvelope, plan *accountWritePlan) error {
	providers, _, err := accountReadObject(t.paths.Auth)
	if err != nil {
		return err
	}
	count := 0
	for id, raw := range p.Providers {
		if accountSelected(id, t.selected) {
			providers[id] = raw
			count++
		}
	}
	if count == 0 {
		return errors.New("selected providers are absent from the cloud account")
	}
	return plan.putJSON(t.paths.Auth, providers)
}

func importOpenCodeAccount(t accountTransfer, p AccountPayloadEnvelope, plan *accountWritePlan) error {
	return importProviderAccount(t, p, plan)
}

func importPiAccount(t accountTransfer, p AccountPayloadEnvelope, plan *accountWritePlan) error {
	if err := importProviderAccount(t, p, plan); err != nil {
		return err
	}
	if p.ConfigFields["defaultProvider"] != "" || p.ConfigFields["defaultModel"] != "" {
		settings, _, err := accountReadObject(t.paths.Settings)
		if err != nil {
			return err
		}
		for _, key := range []string{"defaultProvider", "defaultModel"} {
			if value := p.ConfigFields[key]; value != "" {
				settings[key], _ = json.Marshal(value)
			}
		}
		if err := plan.putJSON(t.paths.Settings, settings); err != nil {
			return err
		}
	}
	if models := p.ConfigFields["modelsJson"]; models != "" && t.paths.Config != "" {
		raw, err := ensurePiCustomProviderAPIKeys([]byte(models))
		if err != nil {
			return err
		}
		plan.changes[t.paths.Config] = raw
	}
	return nil
}

func clearProviderAccount(t accountTransfer, plan *accountWritePlan) error {
	if len(t.selected) == 0 {
		plan.warnings = append(plan.warnings, "No provider selection supplied; existing native providers were preserved.")
		return nil
	}
	obj, exists, err := accountReadObject(t.paths.Auth)
	if err != nil || !exists {
		return err
	}
	for _, id := range t.selected {
		delete(obj, id)
	}
	return plan.putJSON(t.paths.Auth, obj)
}

func ensurePiCustomProviderAPIKeys(raw []byte) ([]byte, error) {
	root, err := accountJSONObject(raw)
	if err != nil {
		return nil, err
	}
	if provsRaw, ok := root["providers"]; ok {
		if provs, pErr := accountJSONObject(provsRaw); pErr == nil {
			for provID, itemRaw := range provs {
				if item, iErr := accountJSONObject(itemRaw); iErr == nil {
					if accountString(item, "apiKey") == "" {
						placeholder := "AIB_PI_" + strings.Map(func(r rune) rune {
							if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') {
								return r
							}
							return '_'
						}, strings.ToUpper(provID)) + "_API_KEY"
						item["apiKey"], _ = json.Marshal(placeholder)
						provs[provID], _ = json.Marshal(item)
					}
				}
			}
			root["providers"], _ = json.Marshal(provs)
		}
	}
	return json.Marshal(root)
}
