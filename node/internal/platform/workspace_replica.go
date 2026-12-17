package platform

import (
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
)

// Replica creation is deliberately independent from Git checkout. A Session may
// request only its generated directory under a configured Harness root.
func (r *Runtime) prepareEmptyReplica(c Command) error {
	cwd, project := stringValue(c.Payload, "cwd"), stringValue(c.Payload, "projectId")
	id := filepath.Base(cwd)
	if !safeID.MatchString(project) || !workspaceIDPattern.MatchString(id) || cwd != stringValue(c.Payload, "scopeCwd") ||
		c.Payload["repoManifest"] != nil || stringValue(c.Payload, "locationMode") == "managed" ||
		boolValue(c.Payload, "worktree") || boolValue(c.Payload, "worktreeIfGit") {
		return errors.New("creating an empty workspace requires an authorized project replica path without checkout")
	}
	for _, root := range r.cfg.Roots {
		expected := filepath.Join(root, ".forkself", "projects", project, "workspaces", id)
		if filepath.FromSlash(cwd) == expected {
			dir, err := r.openWorkspaceBase(cwd, true)
			if err != nil {
				return err
			}
			return dir.Close()
		}
	}
	return errStoragePathForbidden
}

func (r *Runtime) workspaceRoot(base string) (*os.Root, error) {
	return r.openWorkspaceBase(base, false)
}

// The storage sandbox also contains caches and managed volumes. Restrict
// Session file operations to the subset explicitly configured as Node roots.
func (r *Runtime) openWorkspaceBase(base string, create bool) (*os.Root, error) {
	if r.sandbox == nil || !filepath.IsAbs(base) || r.sandbox.touchesState(base) ||
		strings.ContainsRune(base, 0) || strings.Contains("/"+filepath.ToSlash(base)+"/", "/../") {
		return nil, errStoragePathForbidden
	}
	for _, anchor := range r.sandbox.roots {
		rel, ok := pathWithin(anchor.path, base)
		if !ok || !slices.Contains(r.cfg.Roots, anchor.path) {
			continue
		}
		root, err := openStorageAnchor(anchor)
		if err != nil {
			return nil, err
		}
		if rel == "." {
			return root, nil
		}
		defer root.Close()
		return workspaceDirectory(root, rel, create)
	}
	return nil, errStoragePathForbidden
}

// Traverse one component at a time. os.Root prevents escaping its directory,
// but alone would permit redirecting one project into a sibling via symlink.
func workspaceDirectory(root *os.Root, rel string, create bool) (*os.Root, error) {
	if !filepath.IsLocal(rel) || filepath.Clean(rel) != rel {
		return nil, errStoragePathForbidden
	}
	dir, err := root.OpenRoot(".")
	if err != nil {
		return nil, err
	}
	if rel != "." {
		for part := range strings.SplitSeq(rel, string(filepath.Separator)) {
			next, err := workspaceChild(dir, part, create)
			dir.Close()
			if err != nil {
				return nil, err
			}
			dir = next
		}
	}
	return dir, nil
}

func workspaceChild(parent *os.Root, name string, create bool) (*os.Root, error) {
	info, err := parent.Lstat(name)
	if create && errors.Is(err, os.ErrNotExist) {
		if err := parent.Mkdir(name, 0700); err != nil && !errors.Is(err, os.ErrExist) {
			return nil, err
		}
		info, err = parent.Lstat(name)
	}
	if err != nil {
		return nil, err
	}
	if !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return nil, errStoragePathForbidden
	}
	child, err := parent.OpenRoot(name)
	if err != nil {
		return nil, err
	}
	opened, err := child.Stat(".")
	if err != nil || !os.SameFile(info, opened) {
		child.Close()
		if err != nil {
			return nil, err
		}
		return nil, errStoragePathForbidden
	}
	return child, nil
}
