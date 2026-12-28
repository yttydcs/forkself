package platform

import (
	"errors"
	"path/filepath"
)

// dir is relative to the user's home. Only plugin-owned locations are
// eligible. In particular ~/.agents/skills is a shared native directory.
func validExternalSkillDir(id, dir string) bool {
	return externalHarnessID.MatchString(id) && filepath.IsLocal(id) && id != "agents" && pluginByID(id) == nil &&
		(dir == "."+id+"/skills" || dir == ".config/"+id+"/skills")
}

// Keep the legacy journal intact. A locally installed plugin gets its own
// receipts and backups per absolute destination, including across hot reloads.
// Removing a plugin never causes us to open or recover its old journal.
type externalSkillJournal struct {
	vendor, root, label string
}

func (s *ResourceSync) forProfile(profile HarnessConfig, roots resourceSyncRoots) (*ResourceSync, error) {
	if profile.external == nil {
		return s, nil
	}
	if syncVendor(profile) == "" {
		return nil, errors.New("external plugin has no verified skill directory")
	}
	dir := profile.external.skillDir
	root := filepath.Join(roots.Home, filepath.FromSlash(dir))
	if err := syncCheckPath(root); err != nil {
		return nil, err
	}
	key := syncHash([]byte(profile.ID + "\x00" + root))
	return &ResourceSync{
		dir:   filepath.Join(s.dir, "plugin-"+key),
		scope: &externalSkillJournal{vendor: profile.ID, root: root, label: "~/" + dir},
		now:   s.now, fault: s.fault,
	}, nil
}

// On replay and rollback a receipt supplies a native path instead of a
// freshly computed target. Never trust a copied or stale plugin receipt.
func (s *ResourceSync) acceptsReceipt(r resourceSyncReceipt) bool {
	if s.scope == nil {
		return resourcesFor(r.Vendor) != nil
	}
	if r.Vendor != s.scope.vendor || r.TargetID != r.Vendor+"-user-skills" || filepath.Clean(r.Path) != r.Path {
		return false
	}
	dir := r.Path
	if !r.Bundle {
		if filepath.Base(dir) != "SKILL.md" {
			return false
		}
		dir = filepath.Dir(dir)
	}
	name := filepath.Base(dir)
	return filepath.Dir(dir) == s.scope.root && syncSkillName.MatchString(name) && len(name) <= 64 && validNodeCloudSkillPath(name)
}
