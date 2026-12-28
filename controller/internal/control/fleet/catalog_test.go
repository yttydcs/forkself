package fleet

import (
	"encoding/json"
	"reflect"
	"strings"
	"testing"
	"time"
)

func TestCachedCatalogModelOptions(t *testing.T) {
	raw := json.RawMessage(`{"kind":"catalog","capabilities":{"models":true},"configOptions":[],
		"models":[{"id":"loaded","configOptions":[]},{"id":"missing"},{"id":"null","configOptions":null}]}`)
	for model, want := range map[string]bool{"": true, "loaded": true, "missing": false, "null": false, "unknown": false} {
		result, err := cachedCatalog(raw, model)
		if err != nil || (result != nil) != want {
			t.Fatalf("model %q: result %s, error %v", model, result, err)
		}
	}
}

const coldCatalogFailure = `{"kind":"catalog","capabilities":{"models":false,"modelSelection":false,"commands":false,"skills":false,"nativeSessions":false,"nativeHistory":false},"models":[],"tokens":[],"nativeSessions":[],"warnings":["Sign in first."],"catalog":{"state":"unloaded","activity":"failed","errorCode":"auth_required","error":"Sign in first."}}`

func TestCatalogForCache(t *testing.T) {
	const ready = `{"kind":"catalog","capabilities":{"models":true},"models":[{"id":"m"}],"catalog":{"state":"ready"}}`
	const unloaded = `{"kind":"catalog","capabilities":{"models":false},"models":[],"warnings":["Refresh first."],"catalog":{"state":"unloaded"}}`
	const modelMiss = `{"kind":"catalog","capabilities":{"models":true},"models":[{"id":"m"}],"warnings":["Refresh first."],"catalog":{"state":"unloaded","modelId":"m"}}`
	const stale = `{"kind":"catalog","capabilities":{"models":true},"models":[{"id":"m"}],"catalog":{"state":"stale","modelId":"m","error":"Resource changed."}}`
	for _, tc := range []struct {
		raw, model string
		publish    bool
	}{
		{ready, "", true},
		{ready, "m", true},
		{strings.Replace(ready, `,"catalog":{"state":"ready"}`, "", 1), "", true},
		{coldCatalogFailure, "", false},
		{unloaded, "", false},
		{strings.Replace(unloaded, `"unloaded"`, `"unloaded","modelId":"m"`, 1), "m", false},
		{modelMiss, "m", false},
		{stale, "", false},
		{stale, "m", false},
	} {
		_, publish, err := catalogForCache(json.RawMessage(tc.raw), tc.model)
		if err != nil || publish != tc.publish {
			t.Errorf("%s model=%q: publish=%v err=%v", tc.raw, tc.model, publish, err)
		}
	}
	for _, tc := range [][2]string{
		{ready, "missing"}, {stale, "other"}, {modelMiss, ""}, {coldCatalogFailure, "m"},
		{strings.Replace(stale, `{"id":"m"}`, `{"id":"m"},{"id":"m"}`, 1), ""},
		{strings.Replace(ready, `"ready"`, `"ready","activity":"failed"`, 1), ""},
		{strings.Replace(unloaded, `"unloaded"`, `"ready"`, 1), ""},
		{strings.Replace(unloaded, `"unloaded"`, `"stale"`, 1), ""},
		{strings.Replace(unloaded, `"models":false`, `"models":true`, 1), ""},
		{strings.Replace(unloaded, `"models":false`, "", 1), ""},
		{strings.Replace(unloaded, `"unloaded"`, `"unloaded","fetchedAt":"2026-12-01T00:00:00Z"`, 1), ""},
		{strings.Replace(modelMiss, `"id":"m"`, `"id":"m","configOptions":[]`, 1), "m"},
		{strings.Replace(unloaded, `"models":[]`, `"models":null`, 1), ""},
		{strings.Replace(unloaded, `"models":[],`, "", 1), ""},
		{strings.Replace(unloaded, `"warnings":["Refresh first."],`, "", 1), ""},
		{strings.Replace(coldCatalogFailure, `"error":"Sign in first."`, `"error":""`, 1), ""},
		{strings.Replace(coldCatalogFailure, `"commands":false`, `"commands":true`, 1), ""},
		{strings.Replace(coldCatalogFailure, `"tokens":[]`, `"tokens":[{}]`, 1), ""},
	} {
		if _, _, err := catalogForCache(json.RawMessage(tc[0]), tc[1]); err == nil {
			t.Errorf("invalid catalog accepted: %s model=%q", tc[0], tc[1])
		}
	}
}

func TestCatalogInspectionStatusPG(t *testing.T) {
	pool := casePool(t)
	r := New(pool, pool, nil)
	ctx, now := t.Context(), time.Now().UTC()
	ticket, err := r.IssueEnrollment(ctx, "owner", "catalog", time.Hour, now)
	if err != nil {
		t.Fatal(err)
	}
	report := NodeReport{InstanceID: "instance_catalog", OS: "windows", Arch: "amd64", Version: "v1", Capacity: 1, Roots: []string{`D:\`},
		Harnesses: []Harness{{ID: "copilot", Name: "Copilot", Protocol: "acp", Available: true, Capabilities: Capabilities{Inspect: true}}}}
	reg, err := r.Register(ctx, ticket.Token, "catalog", report, now)
	if err != nil {
		t.Fatal(err)
	}
	n := Node{Instance{reg.MachineID, report.InstanceID}, reg.NodeToken}
	req := InspectionRequest{MachineID: n.MachineID, HarnessID: "copilot", Cwd: report.Roots[0], Kind: "catalog", RefreshPolicy: "force", ExpiresAt: now.Add(time.Minute)}
	catalog := func() Catalog {
		t.Helper()
		c, err := r.Catalog(ctx, req.MachineID, req.HarnessID)
		if err != nil {
			t.Fatal(err)
		}
		return c
	}
	inspect := func(model, raw string, publish bool) {
		t.Helper()
		req.ModelID = model
		op, _, _, err := r.QueueInspection(ctx, "owner", req, now)
		if err != nil {
			t.Fatal(err)
		}
		before := catalog()
		got, changes, err := r.AcknowledgeInspection(ctx, n, InspectionACK{CommandID: op.ID, Outcome: CommandResult{OK: true}, Result: json.RawMessage(raw)}, now)
		if err != nil || got.Applied != publish {
			t.Fatalf("catalog ACK: applied=%v err=%v", got.Applied, err)
		}
		saved, err := r.Inspection(ctx, "owner", op.ID, now)
		var want, have map[string]any
		if err != nil || saved.Status != "succeeded" || json.Unmarshal([]byte(raw), &want) != nil ||
			json.Unmarshal(saved.Result, &have) != nil || !reflect.DeepEqual(want, have) {
			t.Fatalf("inspection not retained: %s %v", saved.Status, err)
		}
		if !publish && (len(changes) != 1 || !reflect.DeepEqual(before, catalog())) {
			t.Fatal("diagnostic changed the machine catalog or its observation fence")
		}
	}
	const ready = `{"kind":"catalog","capabilities":{"models":true},"models":[{"id":"m","configOptions":[]}],"catalog":{"state":"ready","modelId":"m"}}`
	stale := strings.Replace(ready, `"ready"`, `"stale","activity":"failed","error":"Timeout."`, 1)
	inspect("", coldCatalogFailure, false)
	inspect("", ready, true)
	inspect("", coldCatalogFailure, false)
	inspect("m", ready, true)
	inspect("", stale, false)
	inspect("m", stale, false)
	inspect("m", strings.Replace(coldCatalogFailure, `"unloaded"`, `"unloaded","modelId":"m"`, 1), false)
	inspect("", ready, true)
}
