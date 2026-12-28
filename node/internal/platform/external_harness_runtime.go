package platform

import (
	"context"
	"log/slog"
	"slices"
	"time"
)

// A new catalog only changes future opens. Active sessions retain their
// original adapter process, even when the operator rolls a version back.
type harnessSnapshot struct {
	hash     string
	profiles []HarnessConfig
}

func (r *Runtime) harnesses() []HarnessConfig {
	if current := r.pluginSnapshot.Load(); current != nil && current.profiles != nil {
		return current.profiles
	}
	return r.cfg.Harnesses
}

func (r *Runtime) reloadHarnessPlugins(force bool) error {
	dir := harnessPluginDir(r.store.path)
	entries, hash, err := readHarnessInstallations(dir)
	previous := r.pluginSnapshot.Load()
	if err == nil && !force && previous != nil && previous.hash == hash {
		return nil
	}
	var external []HarnessConfig
	if err == nil {
		external, err = installedProfiles(dir, r.cfg.Harnesses, entries)
	}
	if err != nil {
		// A broken optional registry must not take built-in profiles offline
		// or keep a stale external executable available for new sessions.
		hash = ""
		external = nil
	}
	reported := r.probe(external)
	r.discoveryMu.Lock()
	defer r.discoveryMu.Unlock()
	if previous != nil {
		for _, p := range previous.profiles {
			if p.external != nil {
				delete(r.discovered, p.ID)
			}
		}
	}
	for _, h := range reported {
		r.discovered[h.ID] = h
	}
	var profiles []HarnessConfig
	if len(external) > 0 {
		profiles = slices.Concat(r.cfg.Harnesses, external)
	}
	r.pluginSnapshot.Store(&harnessSnapshot{hash: hash, profiles: profiles})
	return err
}

func (r *Runtime) watchHarnessPlugins(ctx context.Context) {
	var lastError string
	for tick := 1; wait(ctx, 5*time.Second); tick++ {
		if err := r.reloadHarnessPlugins(tick%12 == 0); err != nil {
			if err.Error() != lastError {
				slog.Warn("external Harness plugins disabled; check the local plugin index", "error", err)
				lastError = err.Error()
			}
		} else {
			lastError = ""
		}
	}
}

func negotiationKey(p HarnessConfig) string {
	if p.external != nil {
		return p.ID + "#" + p.external.fingerprint
	}
	return p.ID
}
