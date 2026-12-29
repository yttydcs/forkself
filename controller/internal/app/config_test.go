package app

import (
	"os"
	"testing"
)

func TestConfigCapabilities(t *testing.T) {
	env := map[string]string{"FORKSELF_ADMIN_TOKEN": appAdmin}
	get := func(key string) string { return env[key] }
	if _, err := readEnvironment(get); err == nil {
		t.Fatal("accepted empty DSN")
	}
	env["FORKSELF_POSTGRES_DSN"] = "postgres://test@localhost/db"
	c, err := readEnvironment(get)
	require(t, err)
	if !c.DisableTables || c.DisableMessaging || c.DisableKnowledge || c.DisableStorage {
		t.Fatalf("unexpected defaults %+v", c)
	}
	env["FORKSELF_TABLE_OUTBOX_CONCURRENCY"] = "invalid"
	if _, err := readEnvironment(get); err == nil {
		t.Fatal("accepted invalid outbox concurrency")
	}
	env["FORKSELF_TABLE_OUTBOX_CONCURRENCY"] = "4"
	env["FORKSELF_CAP_TABLES"] = "true"
	if _, err := readEnvironment(get); err == nil {
		t.Fatal("enabled Tables without Elasticsearch")
	}
	env["FORKSELF_ELASTICSEARCH_URL"] = "http://localhost:9200"
	env["FORKSELF_CAP_KNOWLEDGE"] = "false"
	env["FORKSELF_ALLOW_PRIVATE_STORAGE_ENDPOINTS"] = "true"
	c, err = readEnvironment(get)
	require(t, err)
	if c.TableOutboxConcurrency != 3 || c.DisableTables || !c.DisableKnowledge || !c.AllowPrivateStorageEndpoints {
		t.Fatalf("unexpected flags %+v", c)
	}
}

func TestAccountAssetLimitEnvironment(t *testing.T) {
	env := map[string]string{"FORKSELF_ADMIN_TOKEN": appAdmin, "FORKSELF_POSTGRES_DSN": "postgres://test@localhost/db"}
	get := func(key string) string { return env[key] }
	for _, tc := range []struct {
		raw  string
		want int
	}{{"", 0}, {"1", 1}, {"5000", 5000}, {"500000", 500000}} {
		env["FORKSELF_MAX_ACCOUNT_ASSETS"] = tc.raw
		c, err := readEnvironment(get)
		require(t, err)
		if c.MaxAccountAssets != tc.want {
			t.Fatalf("asset limit %q produced %d", tc.raw, c.MaxAccountAssets)
		}
	}
	for _, raw := range []string{"0", "-1", "1.5", "none", "500001", "99999999999999999999"} {
		env["FORKSELF_MAX_ACCOUNT_ASSETS"] = raw
		if _, err := readEnvironment(get); err == nil {
			t.Fatalf("accepted invalid account asset count %q", raw)
		}
	}
}

func TestControllerConfigurationRejectsRemovedLegacyVariables(t *testing.T) {
	for _, key := range []string{"FORKSELF_POSTGRES_DSN", "FORKSELF_ADMIN_TOKEN", "FORKSELF_STORAGE_DIR"} {
		t.Setenv(key, "")
		if err := os.Unsetenv(key); err != nil {
			t.Fatal(err)
		}
	}
	t.Setenv("AI_BUILDER_POSTGRES_DSN", "postgres://fixture/legacy")
	t.Setenv("AI_BUILDER_ADMIN_TOKEN", appAdmin)
	t.Setenv("AI_BUILDER_STORAGE_DIR", "/legacy")
	t.Setenv("FORKSELF_CAP_TABLES", "false")
	if _, err := ConfigureEnvironment(); err == nil {
		t.Fatal("removed AI_BUILDER_* variables must no longer satisfy ForkSelf configuration")
	}
	t.Setenv("FORKSELF_POSTGRES_DSN", "postgres://fixture/current")
	t.Setenv("FORKSELF_ADMIN_TOKEN", appAdmin)
	t.Setenv("FORKSELF_STORAGE_DIR", "/new")
	c, err := ConfigureEnvironment()
	require(t, err)
	if c.PostgresDSN != "postgres://fixture/current" || c.AdminToken != appAdmin || c.StorageDirectory != "/new" {
		t.Fatal("current FORKSELF_* configuration did not load")
	}
	t.Setenv("FORKSELF_ADMIN_TOKEN", "")
	if _, err := ConfigureEnvironment(); err == nil {
		t.Fatal("accepted an empty admin token")
	}
}
