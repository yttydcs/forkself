package app

import (
	"fmt"
	"testing"

	"github.com/yttydcs/forkself/controller/internal/testkit"
)

func TestPreviewSessionsHTTP(t *testing.T) {
	a, owner := serveApp(t, appTestConfig(t, testkit.Postgres(t)))
	const previewURL = "/api/v1/preview-sessions"

	owner.request("GET", previewURL, "", "", "", 401)
	owner.signIn("bootstrap", "preview-owner@example.test", "")

	mutate := func(c *client, method, url, body string, want int) map[string]any {
		t.Helper()
		c.key++
		_, value := c.request(method, url, body, "", fmt.Sprintf("5d47d378-0922-4ad8-a3ea-%012d", c.key), want)
		return value
	}
	list := func(c *client) []any {
		t.Helper()
		_, value := c.request("GET", previewURL, "", "", "", 200)
		return value["previewSessions"].([]any)
	}

	if len(list(owner)) != 0 {
		t.Fatal("expected empty initial preview sessions")
	}

	// 1. Personal URL session + credential rejection.
	mutate(owner, "POST", previewURL, `{"sourceKind":"url","url":"https://user:pass@example.test"}`, 400)
	createdURL := mutate(owner, "POST", previewURL, `{"sourceKind":"url","url":"http://localhost:5173/preview"}`, 201)["previewSession"].(map[string]any)
	urlSessionID := createdURL["id"].(string)
	if createdURL["scope"] != "personal" || createdURL["sourceKind"] != "url" || createdURL["title"] != "localhost:5173" {
		t.Fatalf("unexpected URL preview session: %#v", createdURL)
	}

	// 2. Project asset (Image Session) + RBAC across project members.
	proj := mutate(owner, "POST", "/api/v1/projects", `{"name":"DesignSystem"}`, 201)
	projectID := proj["id"].(string)
	asset := mutate(owner, "POST", "/api/v1/assets", fmt.Sprintf(`{"name":"hero.png","projectId":%q,"contentBase64":"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="}`, projectID), 201)["asset"].(map[string]any)
	assetID := asset["id"].(string)

	imgSession := mutate(owner, "POST", previewURL, fmt.Sprintf(`{"scope":"project","projectId":%q,"sourceKind":"asset","assetId":%q,"title":"首页视觉稿"}`, projectID, assetID), 201)["previewSession"].(map[string]any)
	imgSessionID := imgSession["id"].(string)
	if imgSession["sourceKind"] != "asset" || imgSession["assetId"] != assetID || imgSession["assetName"] != "hero.png" {
		t.Fatalf("unexpected image preview session: %#v", imgSession)
	}

	otherProjectID := mutate(owner, "POST", "/api/v1/projects", `{"name":"StrangerProject"}`, 201)["id"].(string)
	signup := mutate(owner, "POST", "/api/v1/projects/"+otherProjectID+"/invitations", `{"role":"viewer"}`, 201)
	viewer := &client{testing: t, url: owner.url}
	viewer.signIn("register", "preview-viewer@example.test", signup["inviteToken"].(string))
	if len(list(viewer)) != 0 {
		t.Fatal("stranger must not see private or project preview sessions")
	}
	// Stranger cannot forge ResolvedAsset or bypass asset ownership via whitespace-padded sourceKind.
	mutate(viewer, "POST", previewURL, fmt.Sprintf(`{"sourceKind":"asset","assetId":%q,"resolvedAsset":{"AssetID":%q,"Name":"forged.png"}}`, assetID, assetID), 400)
	mutate(viewer, "POST", previewURL, fmt.Sprintf(`{"sourceKind":" asset ","assetId":%q}`, assetID), 404)
	viewer.request("GET", previewURL+"/"+imgSessionID+"/content?preview=1", "", "", "", 404)
	inv := mutate(owner, "POST", "/api/v1/projects/"+projectID+"/invitations", `{"role":"viewer"}`, 201)
	mutate(viewer, "POST", "/api/v1/invitations/accept", fmt.Sprintf(`{"inviteToken":%q}`, inv["inviteToken"].(string)), 200)
	viewerItems := list(viewer)
	if len(viewerItems) != 1 || viewerItems[0].(map[string]any)["id"] != imgSessionID {
		t.Fatalf("viewer expected shared image preview session, got %#v", viewerItems)
	}
	mutate(viewer, "PATCH", previewURL+"/"+imgSessionID, `{"title":"只读不可改"}`, 403)
	mutate(viewer, "POST", previewURL+"/"+imgSessionID+"/sync", `{}`, 403)
	mutate(viewer, "DELETE", previewURL+"/"+imgSessionID, `{}`, 403)

	var viewerID string
	require(t, a.state.QueryRow(t.Context(), `SELECT id FROM aib_cp_users WHERE email='preview-viewer@example.test'`).Scan(&viewerID))
	mutate(owner, "PATCH", "/api/v1/projects/"+projectID+"/members/"+viewerID, `{"role":"editor"}`, 200)
	updatedImg := mutate(viewer, "PATCH", previewURL+"/"+imgSessionID, `{"title":"首页视觉稿 v2","pluginId":"image"}`, 200)["previewSession"].(map[string]any)
	if updatedImg["title"] != "首页视觉稿 v2" || updatedImg["pluginId"] != "image" {
		t.Fatalf("editor update failed: %#v", updatedImg)
	}

	mutate(owner, "DELETE", previewURL+"/"+urlSessionID, `{}`, 200)
	mutate(owner, "POST", "/api/v1/projects/"+projectID+"/delete", `{"confirmName":"DesignSystem"}`, 200)
	if len(list(owner)) != 0 {
		t.Fatal("expected project deletion to remove project preview sessions")
	}
}
