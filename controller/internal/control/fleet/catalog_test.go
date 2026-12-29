package fleet

import (
	"encoding/json"
	"errors"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/yttydcs/forkself/controller/internal/contract"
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

// Match Node's InspectionResult, including discovery of commands without any
// models, a missing current model, and the protocol-specific Harness key.
const emptyPiCatalog = `{"kind":"catalog","capabilities":{"models":true,"skills":false,"commands":true,"nativeSessions":false,"nativeHistory":false,"modelSelection":true},"models":[],"tokens":[{"id":"command_2ce708623197c53961ce71cb8a7fee49","kind":"command","prefix":"/","name":"help","insertText":"/help"}],"nativeSessions":[],"warnings":["Pi did not expose model-specific thinking choices through public RPC.","Pi RPC does not enumerate native sessions; only histories already owned by this Node can be reopened."],"catalog":{"state":"ready","fetchedAt":"2026-12-28T04:26:11.000001Z","lastAttemptAt":"2026-12-28T04:26:10Z"},"harnessKey":"pi-rpc:pi"}`

const emptyCodexCatalog = `{"kind":"catalog","capabilities":{"models":true,"skills":true,"commands":false,"nativeSessions":true,"nativeHistory":true,"modelSelection":true},"models":[],"tokens":[],"nativeSessions":[],"warnings":["Native Codex config/read did not specify a default model; select a model explicitly"],"catalog":{"state":"ready","fetchedAt":"2026-12-28T04:26:11Z","lastAttemptAt":"2026-12-28T04:26:10Z"},"harnessKey":"codex-app-server:codex"}`

func TestNormalizeEmptyBuiltinCatalog(t *testing.T) {
	pi := Harness{ID: "pi", Protocol: "pi-rpc"}
	stale := strings.Replace(emptyPiCatalog, `"ready"`, `"stale","activity":"failed","errorCode":"timeout","error":"Refresh timed out."`, 1)
	for _, tc := range []struct {
		h         Harness
		raw, code string
	}{
		{pi, emptyPiCatalog, ""},
		{pi, stale, "timeout"},
		{Harness{ID: "codex", Protocol: "codex-app-server"}, emptyCodexCatalog, ""},
	} {
		got, err := normalizeEmptyBuiltinCatalog(tc.h, "", json.RawMessage(tc.raw))
		if err != nil {
			t.Fatal(err)
		}
		var result struct {
			Catalog struct{ State, Activity, Error, ErrorCode, FetchedAt string }
			Tokens  []json.RawMessage
		}
		if err := json.Unmarshal(got, &result); err != nil {
			t.Fatal(err)
		}
		meta := result.Catalog
		if meta.State != "unloaded" || meta.Activity != "failed" || meta.ErrorCode != tc.code || meta.Error == "" ||
			meta.FetchedAt != "" || len(result.Tokens) != 0 || tc.code != "" && meta.Error != "Refresh timed out." {
			t.Errorf("unexpected diagnostic: %s", got)
		}
		if _, publish, err := catalogForCache(got, ""); err != nil || publish {
			t.Errorf("unusable empty result: publish=%v err=%v", publish, err)
		}
	}
	for _, tc := range []struct {
		h          Harness
		model, raw string
	}{
		{pi, "m", emptyPiCatalog},
		{pi, "", emptyCodexCatalog},
		{Harness{Protocol: "acp"}, "", emptyPiCatalog},
		{Harness{Protocol: "pi-rpc", PluginVersion: "1"}, "", emptyPiCatalog},
		{pi, "", strings.Replace(emptyPiCatalog, `"models":[]`, `"models":null`, 1)},
		{pi, "", strings.Replace(emptyPiCatalog, `"models":[],`, "", 1)},
		{pi, "", strings.Replace(emptyPiCatalog, `"models":[]`, `"models":[{"id":"m"}]`, 1)},
		{pi, "", strings.Replace(emptyPiCatalog, `"modelSelection":true`, `"modelSelection":false`, 1)},
		{pi, "", strings.Replace(emptyPiCatalog, `"ready"`, `"stale"`, 1)},
		{pi, "", strings.Replace(emptyPiCatalog, `"ready"`, `"ready","error":"failed"`, 1)},
		{pi, "", strings.Replace(emptyPiCatalog, `"kind":"catalog"`, `"kind":"catalog","error":"failed"`, 1)},
		{pi, "", strings.Replace(stale, `"timeout"`, `"unknown"`, 1)},
		{pi, "", strings.Replace(emptyPiCatalog, `"2026-12-28T04:26:10Z"`, `"invalid"`, 1)},
	} {
		got, err := normalizeEmptyBuiltinCatalog(tc.h, tc.model, json.RawMessage(tc.raw))
		if err != nil || string(got) != tc.raw {
			t.Errorf("unexpected rewrite: %s err=%v", got, err)
		}
	}
}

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
		Harnesses: []Harness{
			{ID: "copilot", Name: "Copilot", Protocol: "acp", Available: true, Capabilities: Capabilities{Inspect: true}},
			{ID: "pi", Name: "Pi", Protocol: "pi-rpc", Available: true, Capabilities: Capabilities{Inspect: true}},
		}}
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

	req.HarnessID = "pi"
	inspect("", ready, true)
	inspect("m", ready, true)
	before := catalog()
	req.ModelID = ""
	op, _, _, err := r.QueueInspection(ctx, "owner", req, now)
	if err != nil {
		t.Fatal(err)
	}
	hash := hashToken(`{"ok":true,"data":` + emptyPiCatalog + `}`)
	ack := InspectionACK{CommandID: op.ID, Outcome: CommandResult{OK: true, DataHash: hash}, Result: json.RawMessage(emptyPiCatalog)}
	got, changes, err := r.AcknowledgeInspection(ctx, n, ack, now)
	if err != nil || got.Applied || len(changes) != 1 || !reflect.DeepEqual(before, catalog()) {
		t.Fatalf("empty Pi result affected cache: applied=%v err=%v", got.Applied, err)
	}
	saved, err := r.Inspection(ctx, "owner", op.ID, now)
	if err != nil || !strings.Contains(string(saved.Result), `"failed"`) || strings.Contains(string(saved.Result), "/help") {
		t.Fatalf("missing Pi diagnostic: %s %v", saved.Result, err)
	}
	var problem *contract.Problem
	if _, _, err := r.AcknowledgeInspection(ctx, n, ack, now); !errors.As(err, &problem) || problem.Code != "ACK_STALE" || !reflect.DeepEqual(before, catalog()) {
		t.Fatalf("unexpected duplicate ACK outcome: %v", err)
	}
	var digest string
	if err := pool.QueryRow(ctx, "SELECT result->>'dataHash' FROM aib_cp_commands WHERE id=$1", op.ID).Scan(&digest); err != nil || digest != hash {
		t.Fatalf("original ACK digest not preserved: %v", err)
	}
	inspect("", ready, true)
}

func TestPreserveDefaultCurrentValues(t *testing.T) {
	previous := json.RawMessage(`[
		{"id":"thought_level","type":"select","currentValue":"high","options":[{"value":"low"},{"value":"medium"},{"value":"high"},{"value":"xhigh"}]},
		{"id":"mode","type":"select","currentValue":"default","options":[{"value":"default"},{"value":"auto"}]}
	]`)
	blankedFromResume := json.RawMessage(`[
		{"id":"thought_level","type":"select","currentValue":"","options":[{"value":"low"},{"value":"medium"},{"value":"high"},{"value":"xhigh"}]},
		{"id":"mode","type":"select","currentValue":"","options":[{"value":"default"},{"value":"auto"}]}
	]`)
	merged := preserveDefaultCurrentValues(blankedFromResume, previous)
	if !strings.Contains(string(merged), `"currentValue":"high"`) || !strings.Contains(string(merged), `"currentValue":"default"`) {
		t.Fatalf("expected cached defaults to survive blank resumed observation, got %s", merged)
	}

	explicitChange := json.RawMessage(`[
		{"id":"thought_level","type":"select","currentValue":"medium","options":[{"value":"low"},{"value":"medium"},{"value":"high"}]}
	]`)
	updated := preserveDefaultCurrentValues(explicitChange, previous)
	if !strings.Contains(string(updated), `"currentValue":"medium"`) {
		t.Fatalf("expected non-empty incoming default to win, got %s", updated)
	}

	removedChoice := json.RawMessage(`[
		{"id":"thought_level","type":"select","currentValue":"","options":[{"value":"low"},{"value":"medium"}]}
	]`)
	dropped := preserveDefaultCurrentValues(removedChoice, previous)
	if strings.Contains(string(dropped), `"currentValue":"high"`) {
		t.Fatalf("expected unadvertised choice not to be preserved, got %s", dropped)
	}
}
