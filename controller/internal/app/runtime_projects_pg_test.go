package app

import (
	"fmt"
	"strings"
	"testing"
)

func TestProjectsManageCapabilityCatalog(t *testing.T) {
	cap, ok := findCapability("projects.manage")
	if !ok {
		t.Fatal("projects.manage missing from capabilityCatalog")
	}
	if cap.Platform {
		t.Fatal("projects.manage must be grantable by any account owner (Platform=false)")
	}
}

func TestRuntimeProjectsManageAndBootstrapPG(t *testing.T) {
	_, owner, node, base, nodeToken, _, _ := setupWorkProject(t)
	machineID := strings.TrimPrefix(base, "/api/v1/machines/")

	// Open an ordinary personal session (no projectId) on the machine.
	sid := owner.account("/api/v1/sessions", fmt.Sprintf(`{"machineId":%q,"harnessId":"codex","cwd":"/workspace","title":"Project Bootstrap"}`, machineID), 201)["id"].(string)
	openCmd := waitNodeCommand(t, node, base, nodeToken, "open")
	node.request("POST", base+"/commands/"+openCmd["id"].(string)+"/result", `{"ok":true}`, nodeToken, "", 200)
	sessionToken := openCmd["payload"].(map[string]any)["sessionToken"].(string)

	key := 0
	nextKey := func() string { key++; return fmt.Sprintf("6fed0405-1349-4744-b999-%012d", key) }

	// Without approval, runtime project management routes must reject with 403.
	node.request("GET", "/api/v1/runtime/projects/machines", "", sessionToken, "", 403)
	node.request("POST", "/api/v1/runtime/projects", `{"name":"Unauthorized"}`, sessionToken, nextKey(), 403)

	// Request projects.manage capability through the native session approval flow.
	_, ask := node.request("POST", "/api/v1/runtime/automation/request-access",
		`{"capability":"projects.manage","duration":"hour","reason":"创建项目并绑定本机目录"}`,
		sessionToken, nextKey(), 200)
	if ask["status"] != "pending" {
		t.Fatalf("expected pending approval, got %v", ask)
	}
	interactionID := ask["interactionId"].(string)
	res := owner.account("/api/v1/messages/interactions/"+interactionID+"/respond", `{"via":"web","optionId":"allow"}`, 200)
	if res["outcome"] != "won" {
		t.Fatalf("unexpected approval outcome: %v", res)
	}

	// List owned machines via runtime endpoint.
	_, machinesResp := node.request("GET", "/api/v1/runtime/projects/machines", "", sessionToken, "", 200)
	machinesList := machinesResp["machines"].([]any)
	if len(machinesList) == 0 {
		t.Fatalf("expected at least 1 machine, got %v", machinesResp)
	}
	machineName := machinesList[0].(map[string]any)["name"].(string)

	// Reject directory outside allowed machine roots (/workspace).
	node.request("POST", "/api/v1/runtime/projects",
		fmt.Sprintf(`{"name":"Escaped","initialLocations":[{"machineId":%q,"cwd":"/etc","mode":"attached"}]}`, machineName),
		sessionToken, nextKey(), 403)
	// Reject sensitive credential fields on runtime project creation.
	node.request("POST", "/api/v1/runtime/projects",
		`{"name":"Creds","gitCredentialId":"gitcred_123"}`,
		sessionToken, nextKey(), 400)

	// Create project with machine name resolution, attached directory inside root, and repoManifest.
	_, created := node.request("POST", "/api/v1/runtime/projects",
		fmt.Sprintf(`{"name":"ForkSelf SelfHost","description":"自举主仓","repoManifest":{"primaryRemoteUrl":"https://github.com/yttydcs/forkself.git","defaultBranch":"main"},"initialLocations":[{"machineId":%q,"cwd":"/workspace/forkself","mode":"attached","name":"主力开发机"}]}`, machineName),
		sessionToken, nextKey(), 201)
	projObj := created["project"].(map[string]any)
	newProjectID := projObj["id"].(string)
	if projObj["name"] != "ForkSelf SelfHost" || len(created["locations"].([]any)) != 1 {
		t.Fatalf("unexpected created project payload: %v", created)
	}

	// Bind an additional location and update repository metadata.
	_, locResp := node.request("POST", "/api/v1/runtime/projects/"+newProjectID+"/locations",
		fmt.Sprintf(`{"machineId":%q,"cwd":"/workspace/forkself-sub","mode":"attached","name":"子目录"}`, machineID),
		sessionToken, nextKey(), 201)
	if locResp["created"] != true {
		t.Fatalf("expected created=true, got %v", locResp)
	}
	_, repoResp := node.request("PATCH", "/api/v1/runtime/projects/"+newProjectID+"/repo",
		`{"description":"自举主仓（已初始化）","repoManifest":{"primaryRemoteUrl":"https://github.com/yttydcs/forkself.git","defaultBranch":"main"}}`,
		sessionToken, nextKey(), 200)
	if repoResp["project"].(map[string]any)["description"] != "自举主仓（已初始化）" {
		t.Fatalf("unexpected updated repo description: %v", repoResp)
	}

	// Personal onboarding session holding projects.manage can write initial project KB overview!
	_, kbItem := node.request("POST", "/api/v1/memory/items",
		fmt.Sprintf(`{"scope":"project","projectId":%q,"title":"项目总览","summary":"自举项目架构与模块导航","content":"# ForkSelf\n\n包含 controller、node 与 dashboard。"}`, newProjectID),
		sessionToken, nextKey(), 201)
	memID := kbItem["item"].(map[string]any)["id"].(string)
	if !strings.HasPrefix(memID, "mem_") {
		t.Fatalf("expected memory item ID, got %v", kbItem)
	}

	// Revoking projects.manage immediately revokes both project management and cross-scope project KB bootstrap!
	owner.request("PUT", "/api/v1/session-grants",
		fmt.Sprintf(`{"kind":"session","id":%q,"capability":"projects.manage","mode":"revoke"}`, sid),
		"", "", 200)
	node.request("GET", "/api/v1/runtime/projects/machines", "", sessionToken, "", 403)
	node.request("POST", "/api/v1/memory/items",
		fmt.Sprintf(`{"scope":"project","projectId":%q,"title":"越权","summary":"已撤销后禁止写入","content":"denied"}`, newProjectID),
		sessionToken, nextKey(), 403)
}
