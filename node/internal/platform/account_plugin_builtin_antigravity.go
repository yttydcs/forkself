package platform

import "errors"

func exportAntigravityAccount(t accountTransfer) (AccountPayloadEnvelope, string, error) {
	adc, mode := t.paths.HostADC, "file"
	if t.env["AGY_ADC_AUTH"] == "true" && t.env["GOOGLE_APPLICATION_CREDENTIALS"] != "" {
		adc, mode = t.env["GOOGLE_APPLICATION_CREDENTIALS"], "managed_env"
	}
	p, err := exportCredentialObject("antigravity", adc, "antigravity_adc_v1", "service_credentials")
	if !errors.Is(err, errAccountNotPortable) {
		return p, mode, err
	}
	oauth := func(token, source string) (AccountPayloadEnvelope, string, error) {
		p.Token, p.Format, p.AuthKind = token, "antigravity_oauth_token_v1", "oauth_session"
		return p, source, nil
	}
	if ring := t.s.keyring; ring != nil && ring.Available() {
		secret, exists, readErr := ring.Get(antigravityKeyringService, antigravityKeyringUser)
		if readErr != nil {
			return p, mode, readErr
		}
		if exists {
			if token := normalizeAntigravityOAuthToken(secret); token != "" {
				return oauth(token, "keyring")
			}
		}
	}
	for _, path := range []string{t.paths.Auth, t.paths.StandaloneAuth} {
		if path == "" {
			continue
		}
		raw, exists, readErr := accountRead(path, false, accountPayloadMaxBytes)
		if readErr != nil {
			return p, mode, readErr
		}
		if exists {
			if token := normalizeAntigravityOAuthToken(string(raw)); token != "" {
				return oauth(token, "file")
			}
		}
	}
	return p, mode, errAccountNotPortable
}

func importAntigravityAccount(t accountTransfer, p AccountPayloadEnvelope, plan *accountWritePlan) error {
	adc := t.s.adcPath(t.profile.ID)
	if p.Format == "antigravity_adc_v1" {
		if err := plan.replaceCredentials(adc, p.RawJSON); err != nil {
			return err
		}
		t.env["AGY_ADC_AUTH"], t.env["GOOGLE_APPLICATION_CREDENTIALS"], plan.mode = "true", adc, "managed_env"
		return nil
	}
	token := normalizeAntigravityOAuthToken(p.Token)
	plan.changes[adc] = nil
	if ring := t.s.keyring; ring != nil && ring.Available() {
		plan.keyringChanges[accountKeyringTarget{Service: antigravityKeyringService, User: antigravityKeyringUser}] = &token
		plan.updateStandalone(t.paths.StandaloneAuth, []byte(token))
	} else {
		plan.changes[t.paths.Auth] = []byte(token)
	}
	return nil
}

// Never create a second token file when the standalone application is absent.
func (plan *accountWritePlan) updateStandalone(path string, data []byte) {
	if path == "" {
		return
	}
	_, exists, err := accountRead(path, false, accountPayloadMaxBytes)
	if err != nil {
		plan.warnings = append(plan.warnings, "The optional Antigravity standalone credential file was unreadable and was preserved.")
		return
	}
	if exists {
		plan.changes[path] = data
	}
}

func clearAntigravityAccount(t accountTransfer, plan *accountWritePlan) error {
	plan.changes[t.paths.Auth], plan.changes[t.s.adcPath(t.profile.ID)] = nil, nil
	plan.updateStandalone(t.paths.StandaloneAuth, nil)
	if ring := t.s.keyring; ring != nil && ring.Available() {
		plan.keyringChanges[accountKeyringTarget{Service: antigravityKeyringService, User: antigravityKeyringUser}] = nil
	}
	plan.warnings = append(plan.warnings, "Host ADC credentials are outside Node management and were preserved.")
	return nil
}
