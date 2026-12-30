package control

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestCreatePreviewSessionInputIgnoresResolvedAssetJSON(t *testing.T) {
	var in CreatePreviewSessionInput
	raw := []byte(`{"sourceKind":"asset","assetId":"asset_123","resolvedAsset":{"AssetID":"asset_other","Name":"secret.png"}}`)
	if err := json.Unmarshal(raw, &in); err != nil {
		t.Fatal(err)
	}
	if in.ResolvedAsset != nil {
		t.Fatalf("ResolvedAsset must not deserialize from client JSON: %+v", in.ResolvedAsset)
	}
}

func TestPreviewSessionValidation(t *testing.T) {
	url, host, err := NormalizePreviewURL("  HTTPS://app.example.test:8443/dashboard?tab=1#top  ")
	if err != nil || url != "https://app.example.test:8443/dashboard?tab=1#top" || host != "app.example.test:8443" {
		t.Fatalf("NormalizePreviewURL got url=%q host=%q err=%v", url, host, err)
	}
	title, err := NormalizePreviewTitle("", host)
	if err != nil || title != "app.example.test:8443" {
		t.Fatalf("fallback title=%q err=%v", title, err)
	}
	rel, name, err := NormalizeWorkspaceRelativePath(`  .\ui\screens\banner.png  `)
	if err != nil || rel != "ui/screens/banner.png" || name != "banner.png" {
		t.Fatalf("NormalizeWorkspaceRelativePath got rel=%q name=%q err=%v", rel, name, err)
	}
	for _, badPath := range []string{"", "../secret.txt", "a/../b", "/etc/passwd", "dir/\x00file.png"} {
		if _, _, err := NormalizeWorkspaceRelativePath(badPath); err == nil {
			t.Errorf("accepted invalid workspace path %q", badPath)
		}
	}
	for _, badURL := range []string{"", "javascript:alert(1)", "https://user:pass@example.test", "https://example.test/" + strings.Repeat("a", 2100)} {
		if _, _, err := NormalizePreviewURL(badURL); err == nil {
			t.Errorf("accepted invalid URL %.60q", badURL)
		}
	}
}
