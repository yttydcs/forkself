package app

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/yttydcs/forkself/controller/internal/testkit"
)

func TestAppPostgresUpstreamNodeRelease(t *testing.T) {
	const version = "v1.2.3"
	const signature = "abababababababababababababababababababababababababababababababababababababababababababababababababababababababababababababab"
	binaries := map[string][]byte{
		"linux-amd64":                       bytes.Repeat([]byte("controller OTA"), 100000),
		"forkself-node-linux-arm64":         []byte("ARM64 fixture"),
		"ai-builder-node-windows-amd64.exe": []byte("Windows fixture"),
	}
	var checksums strings.Builder
	for name, binary := range binaries {
		fmt.Fprintf(&checksums, "%x  %s\n", sha256.Sum256(binary), name)
	}
	var corrupt atomic.Bool
	corrupt.Store(true)
	mirror := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		name := path.Base(r.URL.Path)
		switch name {
		case "manifest.json":
			_ = json.NewEncoder(w).Encode(map[string]string{"version": version, "channel": "stable", "baseUrl": "/assets/"})
		case "SHA256SUMS":
			fmt.Fprint(w, checksums.String())
		case "linux-amd64.sig":
			fmt.Fprint(w, signature)
		default:
			body, ok := binaries[name]
			if !ok {
				http.NotFound(w, r)
				return
			}
			if name == "forkself-node-linux-arm64" && corrupt.Load() {
				body = []byte("damaged fixture")
			}
			_, _ = w.Write(body)
		}
	}))
	defer mirror.Close()
	cfg := appTestConfig(t, testkit.Postgres(t))
	cfg.Now = time.Now
	a, owner := serveApp(t, cfg)
	owner.signIn("bootstrap", "ota-mirror@example.test", "")
	in := fmt.Sprintf(`{"channel":"stable","sourceUrl":%q}`, mirror.URL+"/manifest.json")
	owner.account("/api/v1/node-releases/sync", in, http.StatusUnprocessableEntity)
	var count int
	require(t, a.data.QueryRow(t.Context(), `SELECT count(*) FROM aib_node_artifacts WHERE version=$1`, version).Scan(&count))
	if count != 0 {
		t.Fatalf("partial release persisted %d artifact chunks", count)
	}
	corrupt.Store(false)
	out := owner.account("/api/v1/node-releases/sync", in, http.StatusOK)["release"].(map[string]any)
	if out["version"] != version || len(out["artifacts"].(map[string]any)) != len(binaries) {
		t.Fatal(out)
	}
	require(t, a.data.QueryRow(t.Context(), `SELECT count(*) FROM aib_node_artifacts WHERE version=$1`, version).Scan(&count))
	if count != 4 {
		t.Fatalf("expected four artifact chunks, got %d", count)
	}
	cfgURL := mirror.URL + "/manifest.json"
	settings := fmt.Sprintf(`{"expectedVersion":1,"nodeUpdate":{"channel":"stable","releaseSourceUrl":%q,"rolloutMode":"manual","requireIdle":true,"autoCheck":true,"autoSetTarget":true,"checkIntervalMinutes":30}}`, cfgURL)
	owner.request("PUT", "/api/v1/system-settings", settings, "", "5a2b8d2f-97ab-4bc7-8c00-000000000001", 200)
	require(t, a.checkNodeReleases(t.Context(), cfg))
	current, err := a.control.Identity.Settings(t.Context())
	require(t, err)
	batch := owner.account("/api/v1/machines/update-batch", `{"machineIds":["missing-machine"]}`, 202)
	if len(batch["failed"].([]any)) != 1 || batch["targetVersion"] != version {
		t.Fatal(batch)
	}
	if current.NodeUpdate.TargetVersion != version || current.NodeUpdate.LatestAvailableVersion != version || current.NodeUpdate.LastCheckedAt == nil {
		t.Fatal(current.NodeUpdate)
	}
}

func TestSystemSettingsAttachmentQuotaPG(t *testing.T) {
	cfg := appTestConfig(t, testkit.Postgres(t))
	cfg.Now = time.Now
	a, owner := serveApp(t, cfg)
	owner.signIn("Quota Admin", "quota-admin@example.test", "")

	_, got := owner.request("GET", "/api/v1/system-settings", "", "", "", 200)
	settingsObj := got["settings"].(map[string]any)
	quotaObj := settingsObj["attachmentQuota"].(map[string]any)
	if quotaObj["maxAccountBytes"] != float64(10<<30) || quotaObj["maxAssets"] != float64(50000) {
		t.Fatalf("unexpected default attachmentQuota: %+v", quotaObj)
	}

	// Tighten quota dynamically to maxAssets=1 and verify immediate enforcement + Chinese hint.
	tightBody := `{"expectedVersion":1,"attachmentQuota":{"maxAssetBytes":1048576,"maxAccountBytes":2097152,"maxAssets":1}}`
	owner.request("PUT", "/api/v1/system-settings", tightBody, "", "5a2b8d2f-97ab-4bc7-8c00-000000000011", 200)

	owner.request("POST", "/api/v1/assets", `{"name":"a.txt","contentBase64":"aGVsbG8="}`, "", "5a2b8d2f-97ab-4bc7-8c00-000000000012", 201)
	_, quotaErr := owner.request("POST", "/api/v1/assets", `{"name":"b.txt","contentBase64":"aGVsbG8="}`, "", "5a2b8d2f-97ab-4bc7-8c00-000000000013", 507)
	errDetail := quotaErr["error"].(map[string]any)
	if errDetail["code"] != "RESOURCE_QUOTA" || !strings.Contains(errDetail["message"].(string), "系统设置") {
		t.Fatalf("expected localized RESOURCE_QUOTA error, got %+v", quotaErr)
	}

	// Set maxAccountBytes=0 and maxAssets=0 (unlimited) and verify immediate recovery & restart persistence.
	unlimitedBody := `{"expectedVersion":2,"attachmentQuota":{"maxAssetBytes":16777216,"maxAccountBytes":0,"maxAssets":0}}`
	owner.request("PUT", "/api/v1/system-settings", unlimitedBody, "", "5a2b8d2f-97ab-4bc7-8c00-000000000014", 200)
	owner.request("POST", "/api/v1/assets", `{"name":"b.txt","contentBase64":"aGVsbG8="}`, "", "5a2b8d2f-97ab-4bc7-8c00-000000000015", 201)

	a.Close()
	restartedApp, restarted := serveApp(t, cfg)
	restarted.cookie = owner.cookie
	_, afterRestart := restarted.request("GET", "/api/v1/system-settings", "", "", "", 200)
	afterQuota := afterRestart["settings"].(map[string]any)["attachmentQuota"].(map[string]any)
	if afterQuota["maxAccountBytes"] != float64(0) || afterQuota["maxAssets"] != float64(0) {
		t.Fatalf("persisted unlimited quota missing from GET /system-settings after restart: %+v", afterQuota)
	}
	if lim := restartedApp.resources.Limits(); lim.MaxAccountBytes != 0 || lim.MaxAssets != 0 || lim.MaxAssetBytes != 16<<20 {
		t.Fatalf("persisted unlimited quota did not survive restart: %+v", lim)
	}
}
