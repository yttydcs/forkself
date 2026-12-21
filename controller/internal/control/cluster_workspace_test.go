package control

import (
	"testing"

	"github.com/yttydcs/forkself/controller/internal/control/sessions"
	"github.com/yttydcs/forkself/controller/internal/control/workspaces"
)

func TestPersistentClusterWorktree(t *testing.T) {
	const source = "/workspace/repo"
	const target = "/workspace/.aib-worktrees/repo-session_abc"
	w := workspaces.Workspace{ID: "ws_test", Path: source, ProjectID: "project_test"}
	s := sessions.Session{ProjectID: w.ProjectID, ExpectedWorktreePath: target,
		Details: sessions.Details{Cwd: source, Worktree: true, WorktreeSourceCwd: source}}
	open := map[string]any{"cwd": source, "worktree": true, "locationMode": "attached"}
	if err := applyClusterWorkspace(s, w, false, open); err != nil {
		t.Fatal(err)
	}
	if open["scopeCwd"] != source || open["worktree"] != true || open["workspace"].(workspaces.Workspace).Path != target {
		t.Fatal("a new worktree must start in the bound repository and run in the approved worktree")
	}
	s.Cwd = target
	reopen := map[string]any{"cwd": target, "worktree": true, "restoreArchive": true, "archiveWorktreeSource": source}
	if err := applyClusterWorkspace(s, w, false, reopen); err != nil {
		t.Fatal(err)
	}
	if reopen["scopeCwd"] != target || reopen["workspace"].(workspaces.Workspace).Path != target || reopen["worktree"] != nil || reopen["archiveWorktreeSource"] != nil {
		t.Fatal("resume must not recreate the worktree or authorize its parent directory")
	}
	s.Cwd = "/workspace/another"
	if err := applyClusterWorkspace(s, w, false, reopen); err == nil {
		t.Fatal("unrelated working directory accepted")
	}
	s.Cwd = target
	w.Path = "/workspace/another"
	if err := applyClusterWorkspace(s, w, false, reopen); err == nil {
		t.Fatal("changed repository accepted")
	}
}
