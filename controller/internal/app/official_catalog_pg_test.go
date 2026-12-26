package app

import (
	"encoding/json"
	"testing"

	"github.com/yttydcs/forkself/controller/internal/capabilities/resources"
	"github.com/yttydcs/forkself/controller/internal/testkit"
)

func TestOfficialCatalogOffline(t *testing.T) {
	_, owner, node, _, _, _, open := setupWorkProject(t)
	_, secret := open("Catalog")
	const slug = "case-drive"
	find := func() string {
		t.Helper()
		_, res := node.request("GET", "/api/v1/runtime/skills", "", secret, "", 200)
		found := ""
		for _, raw := range res["skills"].([]any) {
			sk := raw.(map[string]any)
			if sk["slug"] == slug {
				if found != "" {
					t.Fatal("duplicate official skill")
				}
				found = sk["id"].(string)
			}
		}
		return found
	}
	id := find()
	if id == "" {
		t.Fatal("missing offline case-drive")
	}
	owner.account("/api/v1/cloud-skills/"+id+"/official", `{"syncToNode":false}`, 200)
	check := owner.account("/api/v1/cloud-skills/official/check", `{}`, 200)
	if check["error"] != nil || find() != "" {
		t.Fatal("offline update failed or re-enabled a disabled skill", check["error"])
	}
	node.request("GET", "/api/v1/runtime/skills/"+id+"/archive", "", secret, "", 404)
	owner.account("/api/v1/cloud-skills/"+id+"/official", `{"syncToNode":true}`, 200)
	if find() != id {
		t.Fatal("enable should restore the original skill")
	}
}

func TestOfficialCatalogDisabled(t *testing.T) {
	c := appTestConfig(t, testkit.Postgres(t))
	c.OfficialSkillsRepo = "off"
	_, owner := serveApp(t, c)
	owner.signIn("bootstrap", "disabled@example.test", "")
	_, out := owner.request("GET", "/api/v1/cloud-skills", "", "", "", 200)
	if len(out["skills"].([]any)) != 0 {
		t.Fatal("disabled catalog should not provision official skills")
	}
}

func TestOfficialCatalogRespectsPrivateSkill(t *testing.T) {
	_, owner := serveApp(t, appTestConfig(t, testkit.Postgres(t)))
	owner.signIn("bootstrap", "custom@example.test", "")
	id := owner.account("/api/v1/cloud-skills", `{"slug":"case-drive","name":"personal workflow","files":[{"path":"SKILL.md","content":"# my own instructions"}]}`, 201)["skill"].(map[string]any)["id"]
	_, out := owner.request("GET", "/api/v1/cloud-skills", "", "", "", 200)
	count := 0
	for _, item := range out["skills"].([]any) {
		sk := item.(map[string]any)
		if sk["slug"] == "case-drive" {
			count++
			if sk["id"] != id || sk["official"] != nil {
				t.Fatal("user-owned skill unexpectedly changed")
			}
		}
	}
	if count != 1 {
		t.Fatal("slug collision", count)
	}
	owner.account("/api/v1/cloud-skills/"+id.(string)+"/official", `{"action":"follow","expectedVersion":1}`, 409)
}

func TestOfficialCatalogFollowMatchingPackage(t *testing.T) {
	_, owner := serveApp(t, appTestConfig(t, testkit.Postgres(t)))
	owner.signIn("bootstrap", "follow@example.test", "")
	snaps, err := resources.LoadEmbeddedOfficialSkills()
	require(t, err)
	var snap resources.OfficialSkillSnapshot
	for _, candidate := range snaps {
		if candidate.Slug == "case-drive" {
			snap = candidate
			break
		}
	}
	entries, err := resources.UnpackSkillTarGz(snap.BlobBytes)
	require(t, err)
	if len(entries) < 2 {
		t.Fatal("expected a multi-file bundle")
	}
	write := func(name string, version int, changeExtra bool) string {
		files := make([]map[string]string, 0, len(entries))
		for _, e := range entries {
			content := string(e.Raw)
			if changeExtra && e.Path != "SKILL.md" {
				content += "\n# custom"
			}
			files = append(files, map[string]string{"path": e.Path, "content": content})
		}
		body, marshalErr := json.Marshal(map[string]any{
			"name": name, "description": snap.Description, "slug": snap.Slug,
			"expectedVersion": version, "files": files,
		})
		require(t, marshalErr)
		return string(body)
	}
	const base = "/api/v1/cloud-skills"
	custom := owner.account(base, write(snap.Name, 0, true), 201)["skill"].(map[string]any)
	path := base + "/" + custom["id"].(string)
	if custom["canFollowOfficial"] == true {
		t.Fatal("modified auxiliary file must block adoption")
	}
	owner.account(path+"/official", `{"action":"follow","expectedVersion":1}`, 409)
	owner.account(path, write("personal name", 1, false), 200)
	owner.account(path+"/official", `{"action":"follow","expectedVersion":2}`, 409)
	owner.account(path, write(snap.Name, 2, false), 200)
	owner.account(base+"/official/check", `{}`, 200)
	_, detail := owner.request("GET", path, "", "", "", 200)
	copy := detail["skill"].(map[string]any)
	if copy["canFollowOfficial"] != true || copy["official"] != nil || copy["version"] != float64(3) {
		t.Fatal("matching private copy must remain personal until an explicit request")
	}
	owner.account(path+"/official", `{"action":"follow"}`, 400)
	owner.account(path+"/official", `{"action":"follow","expectedVersion":2}`, 409)
	owner.account(path+"/official", `{"action":"follow","expectedVersion":3,"autoUpdate":false}`, 400)
	adopted := owner.account(path+"/official", `{"action":"follow","expectedVersion":3}`, 200)["skill"].(map[string]any)
	meta := adopted["official"].(map[string]any)
	if adopted["id"] != copy["id"] || adopted["version"] != float64(4) || adopted["canFollowOfficial"] == true ||
		meta["key"] != snap.Key || meta["autoUpdate"] != true || meta["protected"] != true || meta["locallyModified"] != false {
		t.Fatal("follow must preserve identity and set the official baseline")
	}
	owner.account(path+"/official", `{"action":"follow","expectedVersion":4}`, 409)
	owner.account(path+"/delete", `{"expectedVersion":4}`, 403)
	renamed := owner.account(path, write("custom display name", 4, false), 200)["skill"].(map[string]any)
	if renamed["official"].(map[string]any)["autoUpdate"] != false {
		t.Fatal("renaming a skill must pause automatic replacements")
	}
}
