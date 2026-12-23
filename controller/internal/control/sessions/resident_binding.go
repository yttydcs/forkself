package sessions

import (
	"context"
	"errors"
	"slices"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/contract"
)

func restrictedBinding(s Session) bool {
	return s.CaseExecution != nil || s.CaseID != "" || s.CaseRole != "" || s.CaseAgentID != "" ||
		s.CasePhase != "" || s.CaseProtocol != "" || s.CaseAttempt != 0 || s.CaseBaseCommit != "" || s.ResidentScope == "system" ||
		s.AutomationScopes != nil || s.AutomationTargetScope != ""
}

func residentCwd(s Session) string {
	if s.Worktree && s.WorktreeSourceCwd != "" {
		return s.WorktreeSourceCwd
	}
	return s.Cwd
}

func lockResidentBinding(ctx context.Context, tx pgx.Tx, id, owner, project string) (Session, error) {
	var machine, kind string
	var windows bool
	var roots []string
	err := tx.QueryRow(ctx, `SELECT m.id,m.kind,coalesce(m.record#>>'{machine,os}'='windows',false),
		ARRAY(SELECT jsonb_array_elements_text(nullif(m.record#>'{machine,roots}','null'::jsonb)))
		FROM aib_cp_sessions s JOIN aib_cp_machines m ON m.id=s.machine_id
		WHERE s.id=$1 AND s.owner_id=$2 AND s.project_id=$3 AND m.owner_id=$2 AND NOT m.revoked FOR SHARE OF m`,
		id, owner, project).Scan(&machine, &kind, &windows, &roots)
	if err != nil {
		return Session{}, missingRow(err)
	}
	if kind == "kubernetes_cluster" {
		return Session{}, invalid("Choose a conversation on a standalone Node. A cluster cannot currently reopen a Resident session.")
	}
	s, err := readSession(ctx, tx, id, true)
	if err != nil {
		return Session{}, err
	}
	if s.MachineID != machine || s.OwnerID != owner || s.ProjectID != project {
		return Session{}, missing()
	}
	if s.WorkerMachineID != "" || restrictedBinding(s) ||
		s.ArchivedAt != nil || terminal(s.Status) || s.Status == "closing" {
		return Session{}, conflict("RESIDENT_BIND_UNAVAILABLE", "Choose an unrestricted conversation that has not ended.")
	}
	// The active work Case may be ordinary collaboration. Legacy Case or
	// restricted ancestors, on the other hand, cannot mint an unrestricted role.
	for child := s; ; {
		if child.DelegationDepth < 0 || child.DelegationDepth > 4 || (child.ParentSessionID == "") != (child.DelegationDepth == 0) {
			return Session{}, conflict("RESIDENT_BIND_UNAVAILABLE", "Check the conversation's delegation chain before binding it.")
		}
		if child.ParentSessionID == "" {
			break
		}
		parent, err := readSession(ctx, tx, child.ParentSessionID, false)
		if err != nil {
			return Session{}, err
		}
		if parent.OwnerID != owner || parent.ProjectID != project || parent.DelegationDepth+1 != child.DelegationDepth || restrictedBinding(parent) {
			return Session{}, conflict("RESIDENT_BIND_UNAVAILABLE", "Choose a conversation delegated by an unrestricted session in this scope.")
		}
		child = parent
	}
	cwd := residentCwd(s)
	if !slices.ContainsFunc(roots, func(root string) bool { return contract.MachinePathWithin(cwd, root, windows) }) {
		return Session{}, conflict("RESIDENT_BIND_UNAVAILABLE", "The conversation's directory is outside the Node's current roots.")
	}
	if project != "" {
		var path string
		err := tx.QueryRow(ctx, `SELECT path FROM aib_cp_workspaces WHERE id=$1 AND project_id=$2 AND machine_id=$3
			AND status='ready' AND NOT deleted AND NOT needs_rebuild FOR SHARE`, s.WorkspaceID, project, machine).Scan(&path)
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return Session{}, err
		}
		if err != nil || !contract.MachinePathWithin(cwd, path, windows) {
			return Session{}, conflict("RESIDENT_BIND_UNAVAILABLE", "Choose a conversation in a ready project workspace.")
		}
	}
	return s, nil
}

// BindResidentTx promotes an existing conversation without opening a second
// Harness thread, sending a prompt, or replacing its runtime credential.
func (r *Repository) BindResidentTx(ctx context.Context, tx pgx.Tx, a Resident, id string, now time.Time) (Rolled, error) {
	if !a.Details.Enabled || a.RuntimeWorkspaceID != "" || a.Scope != "personal" && a.Scope != "project" || (a.ProjectID != "") != (a.Scope == "project") {
		return Rolled{}, invalid("Choose an enabled personal or project role.")
	}
	s, err := lockResidentBinding(ctx, tx, id, a.OwnerID, a.ProjectID)
	if err != nil {
		return Rolled{}, err
	}
	if a.MachineID != "" && a.MachineID != s.MachineID {
		return Rolled{}, missing()
	}
	if s.ResidentID != "" {
		return Rolled{}, conflict("RESIDENT_BIND_UNAVAILABLE", "Choose a conversation that is not already bound to a role.")
	}
	if d := a.Details; s.ParentSessionID != "" && (d.RoleKind != "specialist" || d.ParentAgentID != "" ||
		d.AutomationScopes != nil || d.PersonalMemoryWrite || len(d.MemoryLibraryBindings) != 0 || len(d.BoundDevices) != 0) {
		return Rolled{}, invalid("Bind a delegated conversation as a specialist without extra permissions. Review access separately in the role settings.")
	}
	a.boundSession, a.MachineID = true, s.MachineID
	a.Details.HarnessID, a.Details.ModelID, a.Details.ConfigOptions = s.HarnessID, s.ModelID, s.ConfigOptions
	a.Details.Cwd, a.Details.DefaultWorktree = residentCwd(s), s.Worktree
	a, changes, err := r.CreateResidentTx(ctx, tx, a, now)
	if err != nil {
		return Rolled{}, err
	}
	a.ActiveSessionID, a.Epoch = s.ID, 1
	s.ResidentID, s.ResidentEpoch, s.ResidentScope = a.ID, a.Epoch, a.Scope
	s.ResidentManagement = false
	s.AutomationScopes = a.sessionScopes(s.ParentSessionID, s.DelegationDepth, s.AutomationScopes)
	s.ResidentManagementRestricted = restrictedBinding(s)
	if _, err = tx.Exec(ctx, `UPDATE aib_cp_sessions SET resident_id=$2,resident_epoch=$3 WHERE id=$1`, s.ID, a.ID, a.Epoch); err != nil {
		return Rolled{}, err
	}
	if err = saveSession(ctx, tx, s, now); err != nil {
		return Rolled{}, err
	}
	if err = activateResident(ctx, tx, a, "", now); err != nil {
		return Rolled{}, err
	}
	return Rolled{Resident: a, Session: s, Changes: append(changes, sessionChanges(s)...)}, nil
}
