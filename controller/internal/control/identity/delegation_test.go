package identity

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/yttydcs/forkself/controller/internal/testkit"
)

func casePool(t *testing.T) *pgxpool.Pool {
	t.Helper()
	ctx := t.Context()
	pool, err := pgxpool.New(ctx, testkit.Postgres(t))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	files, err := filepath.Glob("../schema/*.sql")
	if err != nil {
		t.Fatal(err)
	}
	for _, name := range files {
		sql, err := os.ReadFile(name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err = pool.Exec(ctx, string(sql)); err != nil {
			t.Fatal(name, err)
		}
	}
	return pool
}

func TestCaseDelegationPG(t *testing.T) {
	pool := casePool(t)
	ctx := t.Context()
	_, err := pool.Exec(ctx, `INSERT INTO aib_cp_projects(id,owner_id,record,created_at) VALUES('p','o','{"name":"Café","aliases":["工具"]}',now()),('q','o','{"name":"CAFÉ"}',now()),('hidden','o','{"name":"Café"}',now());
 INSERT INTO aib_cp_project_members VALUES('p','u','editor',now()),('q','u','viewer',now())`)
	if err != nil {
		t.Fatal(err)
	}
	r := New(pool)
	for q, want := range map[string]int{" cafe\u0301 ": 2, "工具": 1, "caf": 0, "hidden": 0} {
		ps, err := r.ListProjects(ctx, "u", q)
		if err != nil || len(ps) != want {
			t.Fatal(q, ps, err)
		}
	}
	err = pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
		for _, id := range []string{"q", "hidden"} {
			if r.AuthorizeProjectWriteTx(ctx, tx, "u", id) == nil {
				t.Error(id)
			}
		}
		return r.AuthorizeProjectWriteTx(ctx, tx, "u", "p")
	})
	if err != nil {
		t.Fatal(err)
	}
}

func TestValidateRuntimeProjectConfig(t *testing.T) {
	if err := validateRuntimeProjectConfig(ProjectConfig{
		Name:         "ForkSelf",
		Description:  "Self-hosted workspace",
		RepoManifest: &RepoManifest{PrimaryRemoteURL: "https://github.com/yttydcs/forkself.git", DefaultBranch: "main"},
	}); err != nil {
		t.Fatalf("unexpected error on safe runtime project config: %v", err)
	}
	for _, unsafe := range []ProjectConfig{
		{Name: "A", GitCredentialID: "gitcred_1"},
		{Name: "B", GitCredentialIDs: map[string]string{"github.com": "gitcred_1"}},
		{Name: "C", AccountPoolIDs: map[string]string{"codex": "pool_1"}},
		{Name: "D", MemoryLibraryIDs: []string{"memlib_1"}},
		{Name: "E", MemoryLibraryWriteIDs: []string{"memlib_1"}},
		{Name: "F", SuperAgentSessionID: "ses_1"},
	} {
		if err := validateRuntimeProjectConfig(unsafe); err == nil {
			t.Fatalf("expected error for restricted runtime project config field: %+v", unsafe)
		}
	}
}

