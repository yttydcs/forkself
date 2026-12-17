package platform

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"
)

func (c *Client) syncSkillArchive(ctx context.Context, operationID, contentHash string) ([]byte, error) {
	if !syncOpaqueID.MatchString(operationID) || !syncValidHash(contentHash) {
		return nil, errors.New("invalid Skill archive operation or hash")
	}
	machine, token := c.store.Credentials()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.base+"/machines/"+machine+"/resource-sync/"+operationID+"/archive", nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+token)
	resp, err := c.http.Do(req)
	if err != nil {
		return nil, errors.New("could not download the Skill archive from the controller")
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, errors.New("Skill archive unavailable or changed; request a new sync preview")
	}
	return readCloudSkillArchive(resp, resp.ContentLength, contentHash)
}

func (r *Runtime) harnessSync(c Command) (HarnessSyncResult, error) {
	var archive []byte
	if c.Payload["resourceKind"] == "skill_bundle" && c.Payload["content"] == nil {
		if c.Payload["operationId"] != c.ID || c.SessionID != "" || (c.Payload["action"] != "preview" && c.Payload["action"] != "apply") {
			return HarnessSyncResult{}, errors.New("invalid Skill archive command")
		}
		var err error
		archive, err = r.client.syncSkillArchive(r.ctx, c.ID, stringValue(c.Payload, "contentHash"))
		if err != nil {
			return HarnessSyncResult{}, err
		}
	}
	request, err := decodeSyncEnvelope(c.Payload, archive)
	if err != nil {
		return HarnessSyncResult{}, err
	}
	if request.OperationID != c.ID || c.SessionID != "" {
		return HarnessSyncResult{}, errors.New("resource operation identity must match its sessionless command")
	}
	profile, err := r.profile(request.HarnessID)
	if err != nil {
		return HarnessSyncResult{}, err
	}
	// Failure to initialize optional file sync must not prevent normal native
	// conversations from starting. All sync commands share their own serial queue.
	r.resourceSyncOnce.Do(func() {
		if r.resourceSync == nil {
			r.resourceSync, r.resourceSyncErr = NewResourceSync(r.store.path)
		}
	})
	if r.resourceSyncErr != nil {
		return HarnessSyncResult{}, r.resourceSyncErr
	}
	ctx, cancel := context.WithTimeout(r.ctx, 25*time.Second)
	defer cancel()
	result, err := r.resourceSync.handleRequest(ctx, profile, request)
	if err != nil {
		return result, err
	}
	if result.Action != request.Action {
		return HarnessSyncResult{}, errors.New("resource sync returned a different operation action")
	}
	if result.Supported && ((result.Action == "apply" && result.AppliedHash != "") || (result.Action == "rollback" && result.RolledBack)) {
		r.staleResourceCatalogs(profile)
		if len(result.Warnings) < 20 {
			result.Warnings = appendOnce(result.Warnings, "Native files changed. Refresh this Harness's cached catalog or start a new native conversation to load updated skills and defaults.")
		}
	}
	raw, err := json.Marshal(result)
	if err != nil || len(raw) > 64<<10 {
		return HarnessSyncResult{}, errors.New("resource sync result exceeds its bounded metadata limit")
	}
	return result, nil
}

func (r *Runtime) staleResourceCatalogs(profile HarnessConfig) {
	prefix := profileFingerprint(profile) + "\x00"
	vendor := canonicalHarnessKey(profile, "")
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.catalogVersions == nil {
		r.catalogVersions = map[string]uint64{}
	}
	r.catalogVersions[catalogVersionKey(profile)]++
	for key, entry := range r.catalogs {
		// User targets are global to this native vendor, including other custom
		// profiles using the same native files. Their last-good model choices stay.
		if !strings.HasPrefix(key, prefix) && (vendor == "" || entry.Result.HarnessKey != vendor) {
			continue
		}
		entry.Result = staleCatalog(entry.Result)
		r.catalogs[key] = entry
	}
}
