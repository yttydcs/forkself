package resourceshttp

import (
	"bytes"
	"crypto/aes"
	"crypto/cipher"
	"net/http"
	"net/http/httptest"
	"reflect"
	"testing"
	"time"

	"github.com/yttydcs/forkself/controller/internal/capabilities/resources"
	"github.com/yttydcs/forkself/controller/internal/pgutil"
	"github.com/yttydcs/forkself/controller/internal/testkit"
)

func TestOfficialSnapshotSources(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/manifest.json":
			w.Write([]byte(`{"version":1,"skills":[{"key":"custom","slug":"custom","path":"skills/custom"}]}`))
		case "/skills/custom/SKILL.md":
			w.Write([]byte("# upstream"))
		default:
			http.NotFound(w, r)
		}
	}))
	defer upstream.Close()
	h := &Handler{}
	if err := h.InitOfficialSkills("", "", upstream.URL, 0); err != nil {
		t.Fatal(err)
	}
	defer h.StopOfficialChecker()
	rt := h.officialSkills
	snaps, err := rt.fetchUpstreamSnapshots(t.Context())
	if err != nil || len(snaps) != len(rt.embedded)+1 {
		t.Fatal("expected both remote and embedded snapshots", err)
	}
	for _, snap := range snaps {
		meta := rt.newOfficialMeta(snap, time.Now())
		dto := resources.OfficialSkillDTO(resources.Record{OfficialSkill: meta})
		if dto["externalSource"] != (snap.Key == "custom") || meta.Repo != "" {
			t.Fatalf("wrong source for %s", snap.Key)
		}
	}
}

func TestOfficialEmbeddedStartupPG(t *testing.T) {
	pool, err := pgutil.OpenPool(t.Context(), testkit.Postgres(t), 4, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	key, err := aes.NewCipher(make([]byte, 32))
	if err != nil {
		t.Fatal(err)
	}
	aead, err := cipher.NewGCM(key)
	if err != nil {
		t.Fatal(err)
	}
	store, err := resources.OpenStore(pool, aead, resources.Limits{}, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	var reconciled map[string]bool
	h := NewHandler(store, Control{
		Lock: func() {}, Unlock: func() {},
		ReconcileConfigurationOwners: func(owners map[string]bool) error { reconciled = owners; return nil },
	}, time.Now, "")
	if err := h.InitOfficialSkills("", "", "", 0); err != nil {
		t.Fatal(err)
	}
	defer h.StopOfficialChecker()
	rt := h.officialSkills
	var old, latest resources.OfficialSkillSnapshot
	for _, snap := range rt.embedded {
		if snap.Slug == "case-drive" {
			latest = snap
		} else if !snap.SkillBundle {
			old = snap
		}
	}
	if old.Hash == "" || !latest.SkillBundle {
		t.Fatal("expected a text skill and bundled case-drive")
	}
	old.Key, old.Slug = latest.Key, latest.Slug
	now := time.Now().UTC()
	before := resources.CloneState(store.Current())
	for _, id := range []string{"active", "hidden", "paused", "edited", "unknown", "personal", "raw", "repo"} {
		r := resources.Record{ID: id, OwnerID: id, Kind: "skill", SkillSlug: old.Slug, Version: 2,
			BlobID: "blob_" + id, Hash: old.Hash, Size: int64(len(old.BlobBytes)), CreatedAt: now, UpdatedAt: now,
			OfficialSkill: rt.newOfficialMeta(old, now)}
		switch id {
		case "hidden":
			r.OfficialSkill.SyncToNode = false
		case "paused":
			r.OfficialSkill.AutoUpdate = false
		case "edited":
			r.OfficialSkill.SyncedHash = latest.Hash
		case "unknown":
			r.OfficialSkill.SyncedHash = ""
		case "personal":
			r.OfficialSkill = nil
		case "raw":
			r.OfficialSkill.ExternalSource = true
		case "repo":
			r.OfficialSkill.Repo = "https://example.test/skills"
			if resources.OfficialSkillDTO(r)["externalSource"] != true {
				t.Fatal("legacy remote source was not recognized")
			}
		}
		if err := store.WriteBlob(r.BlobID, old.BlobBytes); err != nil {
			t.Fatal(err)
		}
		before.Records[id] = r
	}
	if err := store.Save(before); err != nil {
		t.Fatal(err)
	}
	// A failed write must not advance the stored baseline or silently succeed.
	if _, err := pool.Exec(t.Context(), "ALTER TABLE aib_res_blobs ADD CONSTRAINT reject_test_write CHECK (false) NOT VALID"); err != nil {
		t.Fatal(err)
	}
	if ids, _, err := h.CheckOfficialSkills(t.Context(), ""); err == nil || len(ids) != 0 || !reflect.DeepEqual(before.Records, store.Current().Records) {
		t.Fatal("write failed without preserving the previous inventory")
	}
	if _, err := pool.Exec(t.Context(), "ALTER TABLE aib_res_blobs DROP CONSTRAINT reject_test_write"); err != nil {
		t.Fatal(err)
	}
	store.Lock()
	h.StartOfficialChecker()
	store.Unlock()
	rt.wg.Wait()
	if !reflect.DeepEqual(reconciled, map[string]bool{"active": true}) {
		t.Fatalf("unexpected owners for Node sync: %v", reconciled)
	}
	after := store.Current().Records
	for id, original := range before.Records {
		got := after[id]
		if id != "active" && id != "hidden" {
			if !reflect.DeepEqual(got, original) {
				t.Errorf("changed protected copy %s", id)
			}
			continue
		}
		data, err := store.ReadBlob(got)
		if err != nil || !bytes.Equal(data, latest.BlobBytes) || !reflect.DeepEqual(got.SkillFiles, latest.SkillFiles) ||
			got.ID != id || got.Version != 3 || got.OfficialSkill.SyncedHash != latest.Hash || got.OfficialSkill.SyncToNode != (id == "active") {
			t.Fatalf("unexpected upgrade of %s: %v", id, err)
		}
	}
	h.StartOfficialChecker()
	rt.wg.Wait()
	if !reflect.DeepEqual(after, store.Current().Records) {
		t.Fatal("repeated startup changed the same records")
	}
}
