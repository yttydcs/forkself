package scripts

import "testing"

func TestScriptReservedEnvironment(t *testing.T) {
	s := new(Store)
	check := func(key string) error {
		_, err := s.scriptEnvironment("owner", nil, []scriptEnvInput{{Name: key}})
		return err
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
