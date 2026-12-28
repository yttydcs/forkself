package platform

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
)

// Hash a deterministic snapshot of the installed tree, independently of gzip
// metadata, tar order or Windows' inability to represent POSIX execute bits.
// The snapshot also serves as the private, integrity-checked rollback image.
type nativeSkillFile struct {
	Path       string
	Data       []byte
	Executable bool
}

// Older Nodes stored only short-lived operation receipts. A recent,
// unambiguous successful installation can still prove ownership. The current
// file must also match this hash before promotion to a managed directory.
func (disk *resourceSyncDisk) inferManagedSkillFiles() {
	disk.ManagedSkills = map[string]string{}
	latest := map[string]resourceSyncReceipt{}
	for _, receipt := range disk.Receipts {
		if receipt.TargetID != receipt.Vendor+"-user-skills" || receipt.Result.Action == "preview" ||
			receipt.Bundle || filepath.Base(receipt.Path) != "SKILL.md" {
			continue
		}
		prior, ok := latest[receipt.Path]
		if !ok || receipt.CreatedAt.After(prior.CreatedAt) {
			latest[receipt.Path] = receipt
		} else if receipt.CreatedAt.Equal(prior.CreatedAt) {
			prior.Failed = true
			latest[receipt.Path] = prior
		}
	}
	for path, r := range latest {
		if !r.Pending && !r.Failed && r.Result.Action == "apply" && r.Result.AppliedHash == r.After && syncValidHash(r.After) {
			disk.ManagedSkills[path] = r.After
		}
	}
}

func (disk *resourceSyncDisk) recordInstall(id string, r resourceSyncReceipt) {
	disk.Receipts[id] = r
	if r.Failed || r.TargetID != r.Vendor+"-user-skills" {
		return
	}
	if disk.ManagedSkills == nil {
		disk.ManagedSkills = map[string]string{}
	}
	source := disk.Receipts[r.SourceID]
	if r.After == "absent" || r.Result.Action == "rollback" && (source.UpgradedSingle || !source.Bundle && !source.OwnedSingle) {
		delete(disk.ManagedSkills, r.Path)
	} else {
		disk.ManagedSkills[r.Path] = r.After
	}
}

// A single-file installation can acquire attachments. Only promote it if the
// entire previous directory still consists of the managed, unchanged file.
func (disk *resourceSyncDisk) managedSingle(path string, old []byte) bool {
	if len(old) == 0 || disk.ManagedSkills[path] != "" {
		return false
	}
	file := filepath.Join(path, "SKILL.md")
	hash := disk.ManagedSkills[file]
	if hash == "" {
		return false
	}
	var entries []nativeSkillFile
	return json.Unmarshal(old, &entries) == nil && len(entries) == 1 && entries[0].Path == "SKILL.md" && !entries[0].Executable && syncHash(entries[0].Data) == hash
}

func decodeNativeSkill(archive []byte) ([]nativeSkillFile, string, error) {
	var files []nativeSkillFile
	var main string
	_, err := visitCloudSkillArchive(archive, func(path string, raw []byte, executable bool) error {
		if path == "SKILL.md" {
			main = string(raw)
		}
		files = append(files, nativeSkillFile{path, raw, executable && runtime.GOOS != "windows"})
		return nil
	})
	return files, main, err
}

func encodeNativeSkill(files []nativeSkillFile) ([]byte, error) {
	slices.SortFunc(files, func(a, b nativeSkillFile) int { return strings.Compare(a.Path, b.Path) })
	return json.Marshal(files)
}

func nativeSkillDiff(old []byte, files []nativeSkillFile) string {
	var previous []nativeSkillFile
	if old != nil {
		if err := json.Unmarshal(old, &previous); err != nil {
			return "Invalid previous skill snapshot"
		}
	}
	before := make(map[string]nativeSkillFile, len(previous))
	for _, f := range previous {
		before[f.Path] = f
	}
	var added, changed, executable int
	for _, f := range files {
		if f.Executable {
			executable++
		}
		v, ok := before[f.Path]
		if !ok {
			added++
		} else if v.Executable != f.Executable || !slices.Equal(v.Data, f.Data) {
			changed++
		}
		delete(before, f.Path)
	}
	return fmt.Sprintf("Files: %d, added: %d, changed: %d, removed: %d, executable: %d. Native contents omitted.", len(files), added, changed, len(before), executable)
}

func readNativeSkillBackup(path string) ([]byte, error) {
	if err := syncCheckPath(path); err != nil {
		return nil, err
	}
	info, err := os.Lstat(path)
	if err != nil || !info.Mode().IsRegular() || checkPrivateFile(path, info) != nil {
		return nil, errors.New("invalid or unsafe native skill backup")
	}
	// JSON base64 encoding of up to 8 MiB, plus up to 64 names.
	return readCloudSkillCacheFile(path, 12<<20)
}

func readNativeResource(path string, bundle bool) ([]byte, string, error) {
	if !bundle {
		return syncRead(path, false)
	}
	if err := syncCheckPath(path); err != nil {
		return nil, "", err
	}
	info, err := os.Lstat(path)
	if os.IsNotExist(err) {
		return nil, "absent", nil
	}
	if err != nil || !info.IsDir() {
		return nil, "", errors.New("native skill target must be a directory")
	}
	root, err := os.OpenRoot(path)
	if err != nil {
		return nil, "", err
	}
	defer root.Close()
	var files []nativeSkillFile
	seen := map[string]cloudSkillPathEntry{}
	remaining := int64(maxNodeCloudSkillBundleBytes)
	dirs := 0
	err = fs.WalkDir(root.FS(), ".", func(name string, entry fs.DirEntry, err error) error {
		if err != nil || name == "." {
			return err
		}
		local := filepath.FromSlash(name)
		info, err := root.Lstat(local)
		if err != nil {
			return err
		}
		if !validNodeCloudSkillPath(name) || info.Mode()&(os.ModeSymlink|os.ModeIrregular) != 0 {
			return errors.New("unsafe path or link in native skill directory")
		}
		if info.IsDir() {
			dirs++
			if dirs > maxNodeCloudSkillFiles*5 {
				return errors.New("native skill directory contains too many folders")
			}
			return nil
		}
		if !info.Mode().IsRegular() || info.Size() > remaining || len(files) >= maxNodeCloudSkillFiles || !addCloudSkillPath(seen, name) {
			return errors.New("invalid, conflicting or oversized files in native skill directory")
		}
		f, err := root.Open(local)
		if err != nil {
			return err
		}
		defer f.Close()
		actual, err := f.Stat()
		if err != nil || !os.SameFile(info, actual) {
			return errors.New("native skill changed while reading")
		}
		ok, err := workspaceSingleLink(f, actual)
		if err != nil || !ok {
			return errors.New("linked native skill file cannot be replaced")
		}
		data, err := io.ReadAll(io.LimitReader(f, remaining+1))
		if err != nil {
			return err
		}
		if int64(len(data)) != actual.Size() || int64(len(data)) > remaining {
			return errors.New("native skill changed while reading")
		}
		remaining -= int64(len(data))
		files = append(files, nativeSkillFile{name, data, actual.Mode().Perm()&0111 != 0})
		return nil
	})
	if err != nil {
		return nil, "", err
	}
	if len(seen) != dirs+len(files) {
		return nil, "", errors.New("native skill contains an unmanaged empty folder")
	}
	raw, err := encodeNativeSkill(files)
	if err != nil {
		return nil, "", err
	}
	return raw, syncHash(raw), nil
}

func writeNativeSkill(dest string, files []nativeSkillFile) error {
	if err := os.Mkdir(dest, 0700); err != nil {
		return err
	}
	root, err := os.OpenRoot(dest)
	if err != nil {
		return err
	}
	defer root.Close()
	for _, file := range files {
		if !validNodeCloudSkillPath(file.Path) {
			return errors.New("invalid path in native skill image")
		}
		if err := writeSkillFile(root, file.Path, file.Data, file.Executable, true); err != nil {
			return err
		}
	}
	return syncDirectory(dest)
}

func requireNativeTree(path, expected string) error {
	_, hash, err := readNativeResource(path, true)
	if err != nil {
		return err
	}
	if hash != expected {
		return errors.New("native skill directory changed; refresh the preview")
	}
	return nil
}

// The staged tree and destination must share a filesystem. The previous tree
// survives the rename gap, including a process crash between the two renames.
func (s *ResourceSync) commitBundle(ctx context.Context, disk *resourceSyncDisk, id string, receipt resourceSyncReceipt, files []nativeSkillFile) (result HarnessSyncResult, retErr error) {
	parent := filepath.Dir(receipt.Path)
	if err := syncCheckPath(parent); err != nil {
		return result, err
	}
	if err := os.MkdirAll(parent, 0700); err != nil {
		return result, err
	}
	stage, err := makePrivateSkillTempDir(parent, ".forkself-skill-")
	if err != nil {
		return result, err
	}
	persisted := false
	defer func() {
		if !persisted {
			retErr = errors.Join(retErr, os.RemoveAll(stage))
		}
	}()
	next, old := filepath.Join(stage, "new"), filepath.Join(stage, "old")
	if files != nil {
		if err := writeNativeSkill(next, files); err != nil {
			return result, err
		}
		if err := requireNativeTree(next, receipt.After); err != nil {
			return result, err
		}
	}
	receipt.Stage = filepath.Base(stage)
	disk.Receipts[id] = receipt
	if err := s.save(*disk); err != nil {
		return result, err
	}
	persisted = true
	if err := s.interrupt("intent"); err != nil {
		return result, err
	}
	if err := ctx.Err(); err != nil {
		return result, err
	}
	if err := requireNativeTree(receipt.Path, receipt.Before); err != nil {
		return result, err
	}
	if receipt.Before != "absent" {
		if err := os.Rename(receipt.Path, old); err != nil {
			return result, err
		}
		if err := s.interrupt("shifted"); err != nil {
			return result, err
		}
	}
	if files != nil {
		if err := os.Rename(next, receipt.Path); err != nil {
			if receipt.Before != "absent" {
				err = errors.Join(err, os.Rename(old, receipt.Path))
			}
			return result, err
		}
	}
	if err := syncDirectory(parent); err != nil {
		return result, err
	}
	if err := s.interrupt("replaced"); err != nil {
		return result, err
	}
	if err := s.finishBundle(disk, id, receipt); err != nil {
		return result, err
	}
	return receipt.Result, nil
}

func recoverInstalledSkills(statePath string, profiles ...HarnessConfig) error {
	if _, err := os.Lstat(statePath + ".resource-sync"); os.IsNotExist(err) {
		return nil
	} else if err != nil {
		return err
	}
	s, err := NewResourceSync(statePath)
	if err != nil {
		return err
	}
	roots, err := s.resolve()
	if err != nil {
		return err
	}
	failure := s.recoverInstalled(roots)
	for _, profile := range profiles {
		if profile.external == nil || syncVendor(profile) == "" {
			continue
		}
		journal, err := s.forProfile(profile, roots)
		if err == nil {
			err = journal.recoverInstalled(roots)
		}
		failure = errors.Join(failure, err)
	}
	return failure
}

func (s *ResourceSync) recoverInstalled(roots resourceSyncRoots) error {
	if err := syncCheckPath(s.dir); err != nil {
		return err
	}
	if _, err := os.Lstat(filepath.Join(s.dir, "manifest.json")); os.IsNotExist(err) {
		return nil
	} else if err != nil {
		return err
	}
	lease, err := lockState(filepath.Join(s.dir, "receipts.lock"))
	if err != nil {
		return err
	}
	defer lease.Close()
	disk, err := s.load()
	if err != nil {
		return err
	}
	return s.recoverBundles(&disk, roots)
}

func (s *ResourceSync) recoverBundles(disk *resourceSyncDisk, roots resourceSyncRoots) error {
	for id, r := range disk.Receipts {
		if !r.Bundle || !r.Pending {
			continue
		}
		// Do not let a stale receipt select a path outside the current native home.
		var base string
		if resources := s.resources(r.Vendor); resources != nil && resources.skillRoot != nil {
			base, _ = resources.skillRoot(roots)
		}
		if base == "" || filepath.Dir(r.Path) != base || !syncSkillName.MatchString(filepath.Base(r.Path)) || r.TargetID != r.Vendor+"-user-skills" || !strings.HasPrefix(r.Stage, ".forkself-skill-") || !validNodeCloudSkillPath(r.Stage) || filepath.Base(r.Stage) != r.Stage {
			return errors.New("cannot recover native skill under a different home or invalid path")
		}
		if err := s.finishBundle(disk, id, r); err != nil {
			return err
		}
	}
	return nil
}

func (s *ResourceSync) finishBundle(disk *resourceSyncDisk, id string, r resourceSyncReceipt) error {
	stage := filepath.Join(filepath.Dir(r.Path), r.Stage)
	if err := syncCheckPath(stage); err != nil {
		return err
	}
	old, next := filepath.Join(stage, "old"), filepath.Join(stage, "new")
	_, current, err := readNativeResource(r.Path, true)
	if err != nil {
		return err
	}
	_, previous, err := readNativeResource(old, true)
	if err != nil {
		return err
	}
	if previous != "absent" {
		if previous != r.Before {
			return errors.New("preserved native skill changed during installation; manual recovery required")
		}
		if current == "absent" && r.After != "absent" {
			if err := os.Rename(old, r.Path); err != nil {
				return err
			}
			current = previous
		} else if current == r.After {
			if err := os.RemoveAll(old); err != nil {
				return err
			}
		} else {
			return errors.New("local skill changed during installation; preserved the previous directory")
		}
	}
	if _, err := os.Lstat(next); err == nil {
		if err := requireNativeTree(next, r.After); err != nil {
			return err
		}
		if err := os.RemoveAll(next); err != nil {
			return err
		}
	} else if !os.IsNotExist(err) {
		return err
	}
	if err := os.Remove(stage); err != nil && !os.IsNotExist(err) {
		return err
	}
	if err := syncDirectory(filepath.Dir(r.Path)); err != nil {
		return err
	}
	r.Pending = false
	r.Failed = current != r.After
	r.Stage = ""
	disk.recordInstall(id, r)
	return s.save(*disk)
}
