package controlhttp

import (
	"testing"

	"github.com/yttydcs/forkself/controller/internal/control/sessions"
)

func TestDelegationApprovalScope(t *testing.T) {
	parent := sessions.Session{ID: "s", OwnerID: "owner", ProjectID: "p", MachineID: "m", InstanceID: "i", WorkspaceID: "w", Details: sessions.Details{Cwd: "/workspace", AutoApprove: true}}
	child := sessions.Start{ParentSessionID: "s", OwnerID: "owner", ProjectID: "p", MachineID: "m", Target: sessions.Instance{MachineID: "m", InstanceID: "i"}, WorkspaceID: "w", Details: sessions.Details{Cwd: "/workspace"}}
	if !inheritDelegatedApproval(parent, child) {
		t.Fatal("matching child must inherit")
	}
	for name, mutate := range map[string]func(*sessions.Session, *sessions.Start){
		"approval disabled": func(p *sessions.Session, _ *sessions.Start) { p.AutoApprove = false },
		"user":              func(_ *sessions.Session, c *sessions.Start) { c.OwnerID = "other" },
		"project":           func(_ *sessions.Session, c *sessions.Start) { c.ProjectID = "other" },
		"machine":           func(_ *sessions.Session, c *sessions.Start) { c.MachineID = "other" },
		"workspace":         func(_ *sessions.Session, c *sessions.Start) { c.WorkspaceID = "other" },
		"directory":         func(_ *sessions.Session, c *sessions.Start) { c.Details.Cwd = "/elsewhere" },
		"cluster":           func(_ *sessions.Session, c *sessions.Start) { c.DeferredCluster = true },
		"instance":          func(_ *sessions.Session, c *sessions.Start) { c.Target.InstanceID = "new" },
		"worktree":          func(_ *sessions.Session, c *sessions.Start) { c.Details.Worktree = true },
		"separate parent":   func(p *sessions.Session, _ *sessions.Start) { p.Worktree = true },
		"resident":          func(_ *sessions.Session, c *sessions.Start) { c.ResidentID = "resident" },
		"scheduled":         func(_ *sessions.Session, c *sessions.Start) { c.Scheduled = true },
		"restricted":        func(p *sessions.Session, _ *sessions.Start) { p.AutomationScopes = &[]string{"project_delegate"} },
		"unbound":           func(p *sessions.Session, c *sessions.Start) { p.WorkspaceID = ""; c.WorkspaceID = "" },
	} {
		t.Run(name, func(t *testing.T) {
			p, c := parent, child
			mutate(&p, &c)
			if inheritDelegatedApproval(p, c) {
				t.Fatal("unexpected approval inheritance")
			}
		})
	}
}
