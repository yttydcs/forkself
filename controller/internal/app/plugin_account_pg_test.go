package app

import (
	"fmt"
	"strings"
	"testing"

	"github.com/yttydcs/forkself/controller/internal/testkit"
)

func TestAppPostgresHarnessPluginAccountSync(t *testing.T) {
	a, owner := serveApp(t, appTestConfig(t, testkit.Postgres(t)))
	owner.signIn("bootstrap", "plugin-capture@example.test", "")
	const provider = "plugin-sample-0123456789abcdef0123456789abcdef"
	const replacement = "plugin-sample-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
	src, srcID, srcToken := extensionNode(t, owner)
	dst, dstID, dstToken := extensionNode(t, owner)
	srcPath, dstPath := "/api/v1/machines/"+srcID, "/api/v1/machines/"+dstID
	report := func(n *client, path, token, current string) {
		t.Helper()
		body := fmt.Sprintf(`{"instanceId":"test-instance","controllerUrl":%q,"version":"1.0.0","os":"linux","arch":"amd64","capacity":1,"accountSync":true,"roots":["/workspace"],"harnesses":[{"id":"sample","name":"Codex compatible","protocol":"acp","available":true,"pluginVersion":"1","accountProvider":%q}]}`, owner.url, current)
		n.request("POST", path+"/heartbeat", body, token, "", 200)
	}
	report(src, srcPath, srcToken, provider)
	report(dst, dstPath, dstToken, provider)
	target := func(id string) string {
		return fmt.Sprintf(`{"machineId":%q,"harnessId":"sample","accountProvider":%q}`, id, provider)
	}
	const syncPath = "/api/v1/account-sync/"
	owner.account(syncPath+"pull", fmt.Sprintf(`{"machineId":%q,"harnessId":"sample"}`, srcID), 409)
	owner.account(syncPath+"pull", strings.Replace(target(srcID), provider, replacement, 1), 409)
	owner.account(syncPath+"pull", strings.Replace(target(srcID), "}", `,"selectedProviders":[]}`, 1), 400)
	pull := owner.account(syncPath+"pull", target(srcID), 202)["operation"].(map[string]any)["id"].(string)
	c := waitNodeCommand(t, src, srcPath, srcToken, "account_sync")
	if c["id"] != pull || c["payload"].(map[string]any)["accountProvider"] != provider {
		t.Fatal("pull command lost provider identity")
	}
	state := fmt.Sprintf(`{"vendor":%q,"status":"authenticated","storageMode":"file","authKind":"service_credentials","quotaStatus":"not_applicable","checkedAt":"2026-01-01T00:00:00Z","capabilities":{"vendor":%q,"strategy":"file_replace","canPull":true,"canPush":true,"pushModes":["native_file"]}}`, provider, provider)
	payload := fmt.Sprintf(`{"version":1,"vendor":%q,"format":"plugin_account_json_v1","authKind":"service_credentials","rawJson":{"value":"fixture-only"}}`, provider)
	owner.account("/api/v1/subscription-accounts", fmt.Sprintf(`{"name":"Not captured","provider":%q,"accountPayload":%s}`, provider, payload), 400)
	body := fmt.Sprintf(`{"payload":%s,"state":%s}`, payload, state)
	upload := srcPath + "/account-sync/" + pull + "/payload"
	src.request("POST", upload, strings.Replace(body, provider, replacement, 1), srcToken, "", 400)
	src.request("POST", upload, strings.Replace(body, `"rawJson"`, `"token":"","rawJson"`, 1), srcToken, "", 400)
	report(src, srcPath, srcToken, replacement)
	src.request("POST", upload, body, srcToken, "", 409)
	report(src, srcPath, srcToken, provider)
	src.request("POST", upload, body, srcToken, "", 409)
	pull = owner.account(syncPath+"pull", target(srcID), 202)["operation"].(map[string]any)["id"].(string)
	upload = srcPath + "/account-sync/" + pull + "/payload"
	_, receipt := src.request("POST", upload, body, srcToken, "", 200)
	_, replay := src.request("POST", upload, body, srcToken, "", 200)
	if receipt["accountId"] != replay["accountId"] || receipt["accountVersion"] != replay["accountVersion"] {
		t.Fatal("duplicate upload created a second plugin account")
	}
	src.request("POST", upload, strings.Replace(body, "fixture-only", "changed", 1), srcToken, "", 409)
	src.request("POST", upload, strings.ReplaceAll(body, state, strings.ReplaceAll(state, provider, replacement)), srcToken, "", 400)
	account := receipt["accountId"].(string)
	result := func(action string) string {
		return fmt.Sprintf(`{"ok":true,"accountSyncResult":{"action":%q,"vendor":%q,"supported":true,"accountId":%q,"accountVersion":1,"applied":true,"pushMode":"native_file","state":%s}}`, action, provider, account, state)
	}
	src.request("POST", srcPath+"/commands/"+pull+"/result", result("pull"), srcToken, "", 200)
	queuePush := func() string {
		return owner.account(syncPath+"push", fmt.Sprintf(`{"accountId":%q,"expectedAccountVersion":1,"targets":[%s]}`, account, target(dstID)), 202)["operations"].([]any)[0].(map[string]any)["id"].(string)
	}
	push := queuePush()
	c = waitNodeCommand(t, dst, dstPath, dstToken, "account_sync")
	if c["id"] != push || c["payload"].(map[string]any)["accountProvider"] != provider {
		t.Fatal("push command lost provider identity")
	}
	var leaked bool
	require(t, a.state.QueryRow(t.Context(), `SELECT r.record::text LIKE '%fixture-only%' OR i.record::text LIKE '%fixture-only%' OR position('fixture-only'::bytea in i.secret)>0
		FROM aib_res_records r, aib_cp_fleet_sync_intents i WHERE r.id=$1 AND i.id=$2`, account, push).Scan(&leaked))
	if leaked {
		t.Fatal("credential appeared in resource metadata or unencrypted intent")
	}
	download := dstPath + "/account-sync/" + push + "/payload"
	report(dst, dstPath, dstToken, "")
	dst.request("GET", download, "", dstToken, "", 409)
	report(dst, dstPath, dstToken, replacement)
	dst.request("GET", download, "", dstToken, "", 409)
	report(dst, dstPath, dstToken, provider)
	dst.request("GET", download, "", dstToken, "", 409)
	var retired bool
	require(t, a.state.QueryRow(t.Context(), `SELECT i.status='superseded' AND i.secret IS NULL AND c.retired AND t.pending_command_id IS NULL
		FROM aib_cp_fleet_sync_intents i JOIN aib_cp_fleet_sync_targets t USING(domain,machine_id,harness_id,purpose,resource_id)
		JOIN aib_cp_commands c ON c.id=i.id
		WHERE i.id=$1`, push).Scan(&retired))
	if !retired {
		t.Fatal("plugin replacement did not permanently retire the previous credential delivery")
	}
	push = queuePush()
	download = dstPath + "/account-sync/" + push + "/payload"
	_, wire := dst.request("GET", download, "", dstToken, "", 200)
	if wire["payload"].(map[string]any)["rawJson"].(map[string]any)["value"] != "fixture-only" {
		t.Fatal("credential was not delivered to the matching adapter")
	}
	ack := dstPath + "/commands/" + push + "/result"
	dst.request("POST", ack, strings.Replace(result("push"), provider, replacement, 1), dstToken, "", 400)
	dst.request("POST", ack, result("push"), dstToken, "", 200)
	_, listing := owner.request("GET", syncPath+"bindings", "", "", "", 200)
	bindings := listing["bindings"].([]any)
	if len(bindings) != 2 {
		t.Fatal("expected source and destination bindings")
	}
	for _, item := range bindings {
		b := item.(map[string]any)
		if b["vendor"] != provider || b["cloudAccountId"] != account || b["syncState"] != "synced" {
			t.Fatal("invalid plugin account binding")
		}
	}
}
