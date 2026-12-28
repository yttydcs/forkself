package platform

import (
	"encoding/json"
	"errors"
	"path/filepath"
	"regexp"
	"strings"
	"unicode/utf8"
)

type externalAccountSpec struct {
	Mode string `json:"mode"`
	File string `json:"file"`
}

var externalAccountVendor = regexp.MustCompile(`^plugin-[a-z][a-z0-9_-]{0,47}-[a-f0-9]{32}$`)
var externalAccountProbe = accountProbe{
	strategy: "file_replace", pushModes: []string{"native_file"},
	formats: map[string]accountCredentialFormat{"plugin_account_json_v1": {kinds: []string{"service_credentials"}, shape: "json"}},
}

func (a externalAccountSpec) validate(m harnessManifest) error {
	if a.Mode != "json" && (a.Mode != "adapter" || m.Adapter == "") {
		return errors.New("account mode must be json or adapter with a packaged executable")
	}
	switch m.ID {
	case "agents", "config", "forkself", "aib", "ssh", "aws", "azure", "docker", "kube", "git", "gnupg", "gcloud", "codexhost":
		return errors.New("account directory is reserved")
	}
	for _, base := range []string{"~/." + m.ID + "/", "~/.config/" + m.ID + "/"} {
		if a.File == base+"auth.json" || a.File == base+"credentials.json" {
			return nil
		}
	}
	return errors.New("account file must be auth.json or credentials.json under ~/.<plugin-id>/ or ~/.config/<plugin-id>/")
}

func (p installedHarness) accountPlugin() *accountPlugin {
	m := p.Manifest
	spec := *m.Account
	// A display-name or release change is harmless. Changing the credential
	// store, launch contract or packaged executable requires a new cloud binding.
	fields := []string{"account-v1", m.ID, spec.Mode, spec.File, m.Command, m.Adapter, p.Digest}
	digest := syncHash([]byte(strings.Join(append(fields, m.Args...), "\x00")))
	vendor := "plugin-" + m.ID + "-" + digest[:32]
	probe := externalAccountProbe
	probe.pathLabel = spec.File
	probe.paths = func(_ *AccountSync, home string) (accountSyncPaths, error) {
		path := filepath.Join(home, filepath.FromSlash(strings.TrimPrefix(spec.File, "~/")))
		return accountSyncPaths{Auth: path}, syncCheckPath(path)
	}
	return &accountPlugin{vendor: vendor, probe: probe, exportAccount: spec.exportAccount, importAccount: spec.importAccount, clear: spec.clear}
}

func externalCredential(raw json.RawMessage) (json.RawMessage, error) {
	if len(raw) > accountPayloadMaxBytes || !utf8.Valid(raw) || syncUniqueJSON(raw) != nil {
		return nil, errors.New("plugin credentials require a bounded UTF-8 object without duplicate keys")
	}
	if obj, err := accountJSONObject(raw); err != nil || len(obj) == 0 {
		return nil, errors.New("plugin credentials require a nonempty JSON object")
	}
	return normalizedAccountJSON(raw)
}

func (a externalAccountSpec) exportAccount(t accountTransfer) (AccountPayloadEnvelope, string, error) {
	raw, err := a.transform(t, "export", nil)
	if err != nil {
		return AccountPayloadEnvelope{}, "", err
	}
	if raw == nil {
		return AccountPayloadEnvelope{}, "", errAccountNotPortable
	}
	p := AccountPayloadEnvelope{Version: 1, Vendor: accountVendor(t.profile), Format: "plugin_account_json_v1", AuthKind: "service_credentials", RawJSON: raw}
	if err := validateAccountPayload(p, p.Vendor); err != nil {
		return AccountPayloadEnvelope{}, "", err
	}
	return p, "file", nil
}

func (a externalAccountSpec) importAccount(t accountTransfer, payload AccountPayloadEnvelope, plan *accountWritePlan) error {
	raw, err := externalCredential(payload.RawJSON)
	if err != nil {
		return err
	}
	plan.changes[t.paths.Auth], err = a.transform(t, "import", raw)
	return err
}

func (a externalAccountSpec) clear(t accountTransfer, plan *accountWritePlan) error {
	raw, err := a.transform(t, "clear", nil)
	if err != nil {
		return err
	}
	plan.changes[t.paths.Auth] = raw
	return nil
}

func (a externalAccountSpec) transform(t accountTransfer, action string, account json.RawMessage) (json.RawMessage, error) {
	if len(t.selected) != 0 {
		return nil, errors.New("external account plugins do not support provider selection")
	}
	local, exists, err := accountRead(t.paths.Auth, false, accountPayloadMaxBytes)
	if err != nil {
		return nil, err
	}
	if exists {
		local, err = externalCredential(local)
		if err != nil {
			return nil, err
		}
	} else if action != "import" {
		return nil, nil
	}
	if a.Mode == "json" {
		if action == "export" {
			return local, nil
		}
		return account, nil
	}
	req := struct {
		Version int             `json:"version"`
		Action  string          `json:"action"`
		Local   json.RawMessage `json:"local,omitempty"`
		Account json.RawMessage `json:"account,omitempty"`
	}{1, action, local, account}
	raw, err := json.Marshal(req)
	if err != nil {
		return nil, errors.New("could not encode account adapter request")
	}
	response, err := runAccountAdapter(t.ctx, t.profile, raw)
	if err != nil {
		return nil, err
	}
	return decodeAccountAdapterResult(response, action)
}

// A response can only supply data for this operation. In particular, it
// cannot name a target path or return human-readable error text to the UI.
func decodeAccountAdapterResult(response []byte, action string) (json.RawMessage, error) {
	var result map[string]json.RawMessage
	if decodeHarnessJSON(response, &result) == nil && len(result) == 2 && string(result["version"]) == "1" {
		if action == "export" && string(result["absent"]) == "true" || action == "clear" && string(result["remove"]) == "true" {
			return nil, nil
		}
		if action == "export" {
			return externalCredential(result["account"])
		}
		if action == "import" || action == "clear" {
			return externalCredential(result["local"])
		}
	}
	return nil, errors.New("invalid account adapter response")
}
