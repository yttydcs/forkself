package app

import (
	"bytes"
	"crypto/sha256"
	"encoding/base64"
	"fmt"
	"math/rand/v2"
	"strings"
	"testing"

	"github.com/yttydcs/forkself/controller/internal/capabilities/resources"
	"github.com/yttydcs/forkself/controller/internal/testkit"
)

const skillTargetResult = `{"ok":true,"syncResult":{"action":"targets","supported":true,"targets":[{"id":"codex-user-skills","label":"Skills","scopes":["user"],"kinds":["skill","skill_bundle"],"maxBytes":9437184}]}}`

func TestNativeBundleRoundTrip(t *testing.T) {
	_, owner := serveApp(t, appTestConfig(t, testkit.Postgres(t)))
	owner.signIn("bootstrap", "bundle-sync@example.test", "")
	n, machine, token := extensionNode(t, owner)
	base := "/api/v1/machines/" + machine
	host := fmt.Sprintf(`{"machineId":%q,"harnessId":"codex"}`, machine)
	ack := func(id, body string) {
		t.Helper()
		n.request("POST", base+"/commands/"+id+"/result", body, token, "", 200)
	}
	next := func(action string) (string, map[string]any) {
		t.Helper()
		cmd := waitNodeCommand(t, n, base, token, "harness_sync")
		p := cmd["payload"].(map[string]any)
		if p["action"] != action || p["operationId"] != cmd["id"] || p["content"] != nil || action != "apply" && p["expectedResultHash"] != nil {
			t.Fatalf("unexpected %s metadata %v", action, p)
		}
		return cmd["id"].(string), p
	}
	discover := func(receipt string) {
		t.Helper()
		res := owner.account("/api/v1/resource-sync/targets", host, 202)["operation"].(map[string]any)
		for _, key := range []string{"targetId", "scope", "result", "resourceVersion", "sourceOperationId", "resourceId"} {
			if _, ok := res[key]; ok {
				t.Fatalf("unexpected pending field %s", key)
			}
		}
		id, _ := next("targets")
		ack(id, receipt)
	}
	// The compressed package must be larger than the entire command polling limit.
	asset := make([]byte, (1<<20)+1024)
	rng := rand.New(rand.NewPCG(41, 83))
	for i := range asset {
		asset[i] = byte(rng.Uint32())
	}
	upload := fmt.Sprintf(`{"slug":"demo","name":"Demo","files":[{"path":"SKILL.md","content":"# Demo\n{{platform.origin}}"},{"path":"scripts/go.sh","content":"exit 0","executable":true},{"path":"assets/raw.bin","contentBase64":%q}]}`, base64.StdEncoding.EncodeToString(asset))
	resource := owner.account("/api/v1/cloud-skills", upload, 201)["skill"].(map[string]any)["id"].(string)
	preview := func(resource string, expected int) {
		t.Helper()
		owner.account("/api/v1/resource-sync/preview", fmt.Sprintf(`{"resourceId":%q,"expectedVersion":1,"machineId":%q,"harnessId":"codex","targetId":"codex-user-skills","scope":"user"}`, resource, machine), expected)
	}
	discover(strings.Replace(skillTargetResult, `,"skill_bundle"`, "", 1))
	preview(resource, 422)
	discover(skillTargetResult)
	project := owner.account("/api/v1/projects", `{"name":"Private"}`, 201)["id"].(string)
	private := owner.account("/api/v1/cloud-skills", fmt.Sprintf(`{"projectId":%q,"name":"private","files":[{"path":"SKILL.md","content":"# Private"}]}`, project), 201)["skill"].(map[string]any)["id"].(string)
	preview(private, 404)
	preview(resource, 202)
	first, meta := next("preview")
	archiveURL := func(id string) string { return owner.url + base + "/resource-sync/" + id + "/archive" }
	if meta["resourceKind"] != "skill_bundle" || meta["filename"] != "skill.tar.gz" {
		t.Fatal(meta)
	}
	pkg := binaryNodeRequest(t, "GET", archiveURL(first), token, nil, 200)
	if len(pkg) <= 1<<20 || meta["contentHash"] != fmt.Sprintf("%x", sha256.Sum256(pkg)) {
		t.Fatal("package hash/size")
	}
	files, err := resources.UnpackSkillTarGz(pkg)
	require(t, err)
	if len(files) != 3 || !strings.Contains(files[0].Content, owner.url) || !bytes.Equal(files[1].Raw, asset) || !files[2].Executable {
		t.Fatal("unexpected archive contents")
	}
	_, other, otherToken := extensionNode(t, owner)
	binaryNodeRequest(t, "GET", strings.Replace(archiveURL(first), machine, other, 1), otherToken, nil, 409)
	after := strings.Repeat("b", 64)
	ack(first, fmt.Sprintf(`{"ok":true,"syncResult":{"action":"preview","targetId":"codex-user-skills","scope":"user","supported":true,"currentHash":"absent","contentHash":%q,"resultHash":%q,"canApply":true}}`, meta["contentHash"], after))
	binaryNodeRequest(t, "GET", archiveURL(first), token, nil, 409)
	owner.account("/api/v1/resource-sync/apply", fmt.Sprintf(`{"previewId":%q}`, first), 202)
	apply, ap := next("apply")
	if ap["expectedTargetHash"] != "absent" || ap["expectedResultHash"] != after || ap["sourceOperationId"] != first || !bytes.Equal(binaryNodeRequest(t, "GET", archiveURL(apply), token, nil, 200), pkg) {
		t.Fatal("apply must use the previewed package")
	}
	ack(apply, fmt.Sprintf(`{"ok":true,"syncResult":{"action":"apply","targetId":"codex-user-skills","scope":"user","supported":true,"appliedHash":%q,"backupId":"backup_two"}}`, after))
	owner.account("/api/v1/resource-sync/rollback", fmt.Sprintf(`{"operationId":%q}`, apply), 202)
	rollback, rp := next("rollback")
	if rp["backupId"] != "backup_two" || rp["sourceOperationId"] != apply || rp["resourceKind"] != nil || rp["filename"] != nil || rp["contentHash"] != nil || rp["resourceName"] != nil {
		t.Fatal("rollback leaked content metadata")
	}
	binaryNodeRequest(t, "GET", archiveURL(rollback), token, nil, 404)
	ack(rollback, `{"ok":true,"syncResult":{"action":"rollback","targetId":"codex-user-skills","scope":"user","supported":true,"rolledBack":true,"appliedHash":"absent"}}`)
	preview(resource, 202)
	stale, _ := next("preview")
	owner.account("/api/v1/cloud-skills/"+resource, `{"expectedVersion":1,"slug":"demo","name":"Demo","files":[{"path":"SKILL.md","content":"Updated"},{"path":"todo.txt","content":"Changed"}]}`, 200)
	binaryNodeRequest(t, "GET", archiveURL(stale), token, nil, 409)
}

func TestAutomaticBundleCapability(t *testing.T) {
	_, owner := serveApp(t, appTestConfig(t, testkit.Postgres(t)))
	owner.signIn("bootstrap", "auto-package@example.test", "")
	n, machine, token := extensionNode(t, owner)
	base := "/api/v1/machines/" + machine
	res := owner.account("/api/v1/cloud-skills", `{"slug":"bundle-auto","name":"Auto","files":[{"path":"SKILL.md","content":"# Demo"},{"path":"helpers/tool.txt","content":"check"}]}`, 201)
	id := res["skill"].(map[string]any)["id"].(string)
	route := "/api/v1/configurations/" + id + "/sync-policy"
	policy := func(v int, enabled bool) {
		t.Helper()
		owner.account(route, fmt.Sprintf(`{"expectedVersion":%d,"autoSync":%t,"scope":"all"}`, v, enabled), 200)
	}
	policy(0, true)
	confirm := func(kind, receipt string) {
		t.Helper()
		cmd := waitNodeCommand(t, n, base, token, "harness_sync")
		payload := cmd["payload"].(map[string]any)
		if payload["action"] != kind || payload["content"] != nil || kind == "apply" && payload["expectedResultHash"] != strings.Repeat("d", 64) {
			t.Fatal("unexpected command", payload)
		}
		id := cmd["id"].(string)
		if kind != "targets" {
			archive := binaryNodeRequest(t, "GET", owner.url+base+"/resource-sync/"+id+"/archive", token, nil, 200)
			if payload["resourceKind"] != "skill_bundle" || payload["contentHash"] != fmt.Sprintf("%x", sha256.Sum256(archive)) {
				t.Fatal("bad auto package")
			}
		}
		n.request("POST", base+"/commands/"+id+"/result", receipt, token, "", 200)
	}
	status := func(want string) {
		t.Helper()
		_, read := owner.request("GET", route, "", "", "", 200)
		if v := read["deployments"].([]any)[0].(map[string]any); v["status"] != want {
			t.Fatalf("expected %s got %v", want, v)
		}
	}
	confirm("targets", strings.Replace(skillTargetResult, `,"skill_bundle"`, "", 1))
	status("unsupported")
	policy(1, true)
	confirm("targets", skillTargetResult)
	after := strings.Repeat("d", 64)
	confirm("preview", fmt.Sprintf(`{"ok":true,"syncResult":{"action":"preview","targetId":"codex-user-skills","scope":"user","supported":true,"currentHash":"absent","resultHash":%q,"canApply":true}}`, after))
	confirm("apply", fmt.Sprintf(`{"ok":true,"syncResult":{"action":"apply","targetId":"codex-user-skills","scope":"user","supported":true,"appliedHash":%q,"backupId":"backup"}}`, after))
	status("synced")
	policy(2, false)
	status("disabled")
}
