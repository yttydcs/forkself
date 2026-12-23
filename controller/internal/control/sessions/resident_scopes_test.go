package sessions

import (
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
)

func TestProjectResidentConfigurationScopes(t *testing.T) {
	grant, denied := &[]string{"automation_config"}, &[]string{}
	a := Resident{Scope: "project", Details: ResidentDetails{AutomationScopes: grant}}
	if a.sessionScopes("", 0, nil) != nil || a.sessionScopes("", 0, grant) != nil {
		t.Fatal("the role grant restricted an ordinary project conversation")
	}
	if a.sessionScopes("", 0, denied) != denied || a.sessionScopes("parent", 1, nil) != grant {
		t.Fatal("an explicit restriction or delegation boundary was lost")
	}
	a.RuntimeWorkspaceID = "workspace"
	if a.sessionScopes("", 0, nil) != grant {
		t.Fatal("widened a managed specialist")
	}
	a.RuntimeWorkspaceID, a.Scope = "", "personal"
	if a.sessionScopes("", 0, nil) != grant {
		t.Fatal("changed personal scope semantics")
	}
	a.Scope, a.Details.AutomationScopes = "project", denied
	if a.sessionScopes("", 0, nil) != denied {
		t.Fatal("removed an explicit deny list")
	}
	a.Details.AutomationScopes = nil
	if a.sessionScopes("", 0, denied) != denied || sameSessionScopes(nil, denied) {
		t.Fatal("treated an explicit deny list as missing")
	}
}

func TestProjectResidentConfigurationPG(t *testing.T) {
	r, ctx := budgetFixture(t), t.Context()
	a := Resident{ID: "agt_worker", OwnerID: "u", ProjectID: "p", Scope: "project", MachineID: "m",
		Details: ResidentDetails{Name: "Worker", Enabled: true, HarnessID: "codex", AutomationScopes: &[]string{"automation_config"}}}
	if err := pgx.BeginFunc(ctx, r.pool, func(tx pgx.Tx) error {
		_, _, err := r.CreateResidentTx(ctx, tx, a, time.Now())
		return err
	}); err != nil {
		t.Fatal(err)
	}
	roll := func(epoch int64) Session {
		t.Helper()
		out, err := r.Rollover(ctx, Rollover{AgentID: a.ID, OwnerID: a.OwnerID, ExpectedEpoch: epoch,
			Target: Instance{"m", "i"}}, time.Now())
		if err != nil || !configOnly(out.Resident.Details.AutomationScopes) {
			t.Fatal("lost project role grant", err)
		}
		return out.Session
	}
	s := roll(0)
	if s.AutomationScopes != nil || s.ResidentManagementRestricted {
		t.Fatal("project role grant restricted a new session")
	}
	setRestriction := func(session, scopes string) {
		t.Helper()
		if _, err := r.pool.Exec(ctx, `UPDATE aib_cp_sessions SET meta=jsonb_set(meta,'{automationScopes}',$2::jsonb) WHERE id=$1`, session, scopes); err != nil {
			t.Fatal(err)
		}
	}
	edit := func(grants *[]string) *[]string {
		t.Helper()
		a.Details.AutomationScopes = grants
		current, _, err := r.ChangeResident(ctx, a.OwnerID, a.ID, &a.Details, time.Now())
		if err != nil {
			t.Fatal(err)
		}
		active, err := readSession(ctx, r.pool, current.ActiveSessionID, false)
		if err != nil {
			t.Fatal(err)
		}
		return active.AutomationScopes
	}
	setRestriction(s.ID, `["automation_config"]`)
	if edit(nil) != nil || edit(&[]string{"automation_config"}) != nil {
		t.Fatal("the old project scope copy survived removal or was reintroduced")
	}
	setRestriction(s.ID, `[]`)
	s = roll(1)
	if s.AutomationScopes == nil || len(*s.AutomationScopes) != 0 || edit(nil) == nil {
		t.Fatal("handoff or revoking a project grant removed an independent deny list")
	}
}
