package resources

import (
	"errors"
	"strconv"
	"testing"

	"github.com/yttydcs/forkself/controller/internal/contract"
)

func TestConfigureAssetLimit(t *testing.T) {
	for _, tc := range []struct{ limit, want int }{
		{0, DefaultMaxAssets}, {1, 1}, {5000, 5000}, {MaximumResources, MaximumResources},
	} {
		limits, err := ConfigureLimits(0, 0, 0, tc.limit)
		if err != nil || limits.MaxAssets != tc.want {
			t.Errorf("limit %d: got %d, %v; want %d", tc.limit, limits.MaxAssets, err, tc.want)
		}
		if limits.MaxAccountBytes != DefaultMaxAccountBytes {
			t.Errorf("default max account bytes: got %d; want %d", limits.MaxAccountBytes, DefaultMaxAccountBytes)
		}
	}
	for _, limit := range []int{-1, MaximumResources + 1} {
		if _, err := ConfigureLimits(0, 0, 0, limit); err == nil {
			t.Errorf("accepted invalid asset limit %d", limit)
		}
	}
}

func TestDynamicUnlimitedAttachmentQuota(t *testing.T) {
	base, err := ConfigureLimits(0, 0, 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	unlimited, err := ApplyAttachmentQuota(base, 32<<20, 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	if unlimited.MaxAssetBytes != 32<<20 || unlimited.MaxAccountBytes != 0 || unlimited.MaxAssets != 0 {
		t.Fatalf("unexpected unlimited quota %+v", unlimited)
	}
	store := Store{}
	store.SetLimits(unlimited)
	state := State{Records: map[string]Record{
		"a1": {ID: "a1", OwnerID: "alice", Kind: "asset", Size: 500 << 20},
	}}
	if err := store.CheckQuota(state, Record{ID: "a2", OwnerID: "alice", Kind: "asset", Size: 32 << 20}); err != nil {
		t.Fatalf("expected unlimited account bytes/assets to allow upload, got %v", err)
	}
	tight, err := ApplyAttachmentQuota(base, 16<<20, 64<<20, 1)
	if err != nil {
		t.Fatal(err)
	}
	store.SetLimits(tight)
	if err := store.CheckQuota(state, Record{ID: "a2", OwnerID: "alice", Kind: "asset", Size: 1}); err == nil {
		t.Fatal("expected quota error after tightening dynamic limits")
	}
	if _, err := ApplyAttachmentQuota(base, 32<<20, 16<<20, 100); err == nil {
		t.Fatal("expected error when account bytes < single asset bytes")
	}
}

func TestConfiguredAccountAssetQuota(t *testing.T) {
	limits, err := ConfigureLimits(0, 0, 0, 5000)
	if err != nil {
		t.Fatal(err)
	}
	store := Store{limits: limits}
	state := State{Records: map[string]Record{
		"other": {ID: "other", OwnerID: "bob", Kind: "asset", Size: 1},
		"skill": {ID: "skill", OwnerID: "alice", Kind: "skill", Size: 1},
	}}
	check := func(candidate Record, allowed bool) {
		t.Helper()
		err := store.CheckQuota(state, candidate)
		if allowed {
			if err != nil {
				t.Fatalf("unexpected quota error for %s: %v", candidate.ID, err)
			}
			return
		}
		var p *contract.Problem
		if !errors.As(err, &p) || p.Status != 507 || p.Code != "RESOURCE_QUOTA" {
			t.Fatalf("expected resource quota error for %s, got %v", candidate.ID, err)
		}
	}
	next := Record{ID: "next", OwnerID: "alice", Kind: "asset", Size: 1}
	for i := range limits.MaxAssets {
		if i == 1000 || i == limits.MaxAssets-1 {
			check(next, true)
		}
		id := "asset_" + strconv.Itoa(i)
		state.Records[id] = Record{ID: id, OwnerID: "alice", Kind: "asset", Size: 1}
	}
	check(next, false)
	check(state.Records["asset_0"], true)
	check(Record{ID: "other_new", OwnerID: "bob", Kind: "asset", Size: 1}, true)

	store.limits.MaxAssets = 1000
	check(next, false)
	replacement := state.Records["asset_0"]
	replacement.Size = 2
	check(replacement, true)
	check(Record{ID: "config", OwnerID: "alice", Kind: "text", Size: 1}, true)

	delete(state.Records, "asset_0")
	store.limits.MaxAssets = limits.MaxAssets
	check(next, true)
	store.limits.MaxAccountBytes = int64(limits.MaxAssets)
	check(next, false)
}
