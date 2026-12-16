package fleet

import "testing"

func TestKubernetesReservedEnvironment(t *testing.T) {
	check := func(key string) error {
		return validateKubernetes("device", "forkself-agents", "worker:dev", "Always", "https://controller.example", map[string]string{key: "value"})
	}
	if err := check("MY_APP_URL"); err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{"FORKSELF_ADMIN_TOKEN", "forkself_node_config", "AI_BUILDER_ADMIN_TOKEN", "aib_session_id"} {
		if check(key) == nil {
			t.Fatal("reserved key accepted", key)
		}
	}
}
