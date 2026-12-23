package sessions

import (
	"encoding/json"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/contract"
)

func TestDelegatedModelPG(t *testing.T) {
	ctx := t.Context()
	now := time.Now().UTC()
	r := New(casePool(t), nil)
	n := Node{Instance: Instance{MachineID: "machine", InstanceID: "instance"}, Token: "token"}
	if _, err := r.pool.Exec(ctx, `INSERT INTO aib_cp_machines(id,instance_id,token_hash,record,last_seen)
		VALUES('machine','instance',$1,'{"machine":{"capacity":10}}',now())`, digest([]byte(n.Token))); err != nil {
		t.Fatal(err)
	}
	if err := pgx.BeginFunc(ctx, r.pool, func(tx pgx.Tx) error {
		for _, tc := range []struct{ id, parent, model string }{
			{"parent", "", "requested"},
			{"selected", "parent", "requested"},
			{"automatic", "parent", ""},
		} {
			_, _, err := r.StartTx(ctx, tx, Start{ID: tc.id, OwnerID: "owner", MachineID: n.MachineID, Target: n.Instance, HarnessID: "acp",
				ParentSessionID: tc.parent, Details: Details{ModelID: tc.model}, OpenPayload: map[string]any{"modelId": tc.model}}, now)
			if err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	commands, err := r.Pending(ctx, n, 10, now)
	if err != nil || len(commands) != 3 {
		t.Fatal(commands, err)
	}
	for _, c := range commands {
		raw, err := json.Marshal(c)
		if err != nil {
			t.Fatal(err)
		}
		var wire map[string]any
		if err := json.Unmarshal(raw, &wire); err != nil {
			t.Fatal(err)
		}
		want := c.SessionID == "selected"
		if value, present := wire["requireModel"]; present != want || present && value != true {
			t.Errorf("unexpected model policy in %s", raw)
		}
		if _, found := c.Payload["requireModel"]; found {
			t.Fatal("legacy Nodes reject unknown payload keys")
		}
	}

	// An older authenticated Node can report a substitution even if the open
	// command requested an exact model. Only a matching, structured notice counts.
	notice := func(key string, data map[string]any, want string) {
		t.Helper()
		_, err := r.Append(ctx, n, "selected", Ingest{Events: []contract.IncomingEvent{
			{Type: "notice", EventID: key, Text: "untrusted text", Data: data},
		}}, now)
		if err != nil {
			t.Fatal(err)
		}
		s, err := readSession(ctx, r.pool, "selected", false)
		if err != nil || s.ModelID != want || s.AutoApprove {
			t.Fatal(s.ModelID, s.AutoApprove, err)
		}
	}
	notice("options", map[string]any{"kind": "config_options_fallback", "modelId": "other", "requestedModelId": "requested"}, "requested")
	notice("malformed", map[string]any{"kind": "model_fallback", "modelId": "bad\nmodel", "requestedModelId": "requested"}, "requested")
	notice("changed", map[string]any{"kind": "model_fallback", "modelId": "actual", "requestedModelId": "requested", "autoApprove": true}, "actual")
	notice("late", map[string]any{"kind": "model_fallback", "modelId": "obsolete", "requestedModelId": "requested"}, "actual")
}
