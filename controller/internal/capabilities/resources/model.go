package resources

import (
	"encoding/json"
	"errors"
	"fmt"
	"github.com/yttydcs/forkself/controller/internal/contract"
	"net/http"
	"slices"
	"strings"
	"time"
	"unicode/utf8"
)

const DefaultMaxAssetBytes = 16 << 20

const DefaultMaxConfigurationBytes = 256 << 10

const DefaultMaxAccountBytes = 10 << 30

const DefaultMaxAssets = 50000

const MaximumConfigurations = 1000

const MaximumResources = 500000

const MaximumReplays = 20000

type Limits struct {
	MaxAssetBytes         int64 `json:"maxAssetBytes"`
	MaxConfigurationBytes int64 `json:"maxConfigurationBytes"`
	MaxAccountBytes       int64 `json:"maxAccountBytes"`
	MaxAssets             int   `json:"maxAssets"`
	MaxConfigurations     int   `json:"maxConfigurations"`
}

type Record struct {
	ID             string                    `json:"id"`
	OwnerID        string                    `json:"ownerId"`
	ProjectID      string                    `json:"projectId,omitempty"`
	Name           string                    `json:"name"`
	Kind           string                    `json:"kind"`
	Category       string                    `json:"category,omitempty"`
	IntegrationKey string                    `json:"integrationKey,omitempty"`
	Connection     *DeviceConnection         `json:"connection,omitempty"`
	CredentialType string                    `json:"credentialType,omitempty"`
	Username       string                    `json:"username,omitempty"`
	Subscription   *SubscriptionAccount      `json:"subscription,omitempty"`
	Filename       string                    `json:"filename,omitempty"`
	SkillSlug      string                    `json:"skillSlug,omitempty"`
	Description    string                    `json:"description,omitempty"`
	SkillBundle    bool                      `json:"skillBundle,omitempty"`
	SkillFiles     []SkillFileSummary        `json:"skillFiles,omitempty"`
	StorageBinding *CloudSkillStorageBinding `json:"storageBinding,omitempty"`
	OfficialSkill  *OfficialSkillMeta        `json:"officialSkill,omitempty"`
	MediaType      string                    `json:"mediaType,omitempty"`
	Size           int64                     `json:"size"`
	SessionID      string                    `json:"sessionId,omitempty"`
	CreatedAt      time.Time                 `json:"createdAt"`
	UpdatedAt      time.Time                 `json:"updatedAt"`
	Version        int                       `json:"version"`
	BlobID         string                    `json:"blobId"`
	Hash           string                    `json:"hash"`
}

type Receipt struct {
	ProjectID    string    `json:"projectId,omitempty"`
	AssetOwnerID string    `json:"assetOwnerId,omitempty"`
	OwnerID      string    `json:"ownerId"`
	Hash         string    `json:"hash"`
	Status       int       `json:"status"`
	Body         []byte    `json:"body"`
	Expires      time.Time `json:"expires"`
}

type State struct {
	AccountPools    map[string]AccountPool        `json:"accountPools,omitempty"`
	AccountHealth   map[string]AccountHealthState `json:"accountHealth,omitempty"`
	ConfigVariables map[string]VariableSet        `json:"configurationVariables,omitempty"`
	Version         int                           `json:"version"`
	Records         map[string]Record             `json:"records"`

	ModelPins          map[string]ModelPinPreferences `json:"modelPins,omitempty"`
	SeededIntegrations map[string][]string            `json:"seededIntegrations,omitempty"`
}

func CloneSeededIntegrations(seeded map[string][]string) map[string][]string {
	result := make(map[string][]string, len(seeded))
	for owner, keys := range seeded {
		result[owner] = slices.Clone(keys)
	}
	return result
}

func (st *State) MarkIntegrationSeeded(owner, key string) {
	if st.SeededIntegrations == nil {
		st.SeededIntegrations = map[string][]string{}
	}
	if !slices.Contains(st.SeededIntegrations[owner], key) {
		st.SeededIntegrations[owner] = append(st.SeededIntegrations[owner], key)
	}
}

type ModelPinPreferences struct {
	Version   int                 `json:"version"`
	ModelPins map[string][]string `json:"modelPins"`
	UpdatedAt *time.Time          `json:"updatedAt,omitempty"`
}

func ValidateModelPins(preferences ModelPinPreferences) error {
	if preferences.Version < 0 || preferences.Version > 1<<53-1 || len(preferences.ModelPins) > 32 {
		return invalid("Model pins require a safe version and at most 32 native Harness identities.")
	}
	for harnessKey, models := range preferences.ModelPins {
		if len(harnessKey) == 0 || len(harnessKey) > 128 || !label(harnessKey, 128) || strings.ContainsAny(harnessKey, " \t\r\n") || len(models) > 64 {
			return invalid("Use a native harnessKey and at most 64 pinned models per Harness.")
		}
		seen := map[string]bool{}
		for _, model := range models {
			if len(model) == 0 || len(model) > 256 || !label(model, 256) || seen[model] {
				return invalid("Pinned model IDs must be unique bounded native IDs.")
			}
			seen[model] = true
		}
	}
	return nil
}

func ConfigureLimits(maxAsset, maxConfig, maxAccount int64, maxAssets int) (Limits, error) {
	limits := Limits{DefaultMaxAssetBytes, DefaultMaxConfigurationBytes, DefaultMaxAccountBytes, DefaultMaxAssets, MaximumConfigurations}
	if maxAssets < 0 || maxAssets > MaximumResources {
		return limits, errors.New("account asset count must be positive and within the global resource limit")
	}
	if maxAssets != 0 {
		limits.MaxAssets = maxAssets
	}
	if maxAsset != 0 {
		limits.MaxAssetBytes = maxAsset
	}
	if maxConfig != 0 {
		limits.MaxConfigurationBytes = maxConfig
	}
	if maxAccount != 0 {
		limits.MaxAccountBytes = maxAccount
	}
	if limits.MaxAssetBytes < 1 || limits.MaxAssetBytes > 64<<20 || limits.MaxConfigurationBytes < 1 || limits.MaxConfigurationBytes > 1<<20 || limits.MaxAccountBytes < 1 || limits.MaxAccountBytes > 1<<40 {
		return limits, errors.New("resource limits require asset bytes 1..64MiB, configuration bytes 1..1MiB and account bytes 1..1TiB")
	}
	return limits, nil
}

// ApplyAttachmentQuota updates attachment limits dynamically; 0 for maxAccountBytes or maxAssets means unlimited.
func ApplyAttachmentQuota(base Limits, maxAssetBytes, maxAccountBytes int64, maxAssets int) (Limits, error) {
	next := base
	if maxAssetBytes < 1 || maxAssetBytes > 64<<20 {
		return base, invalid("单个附件大小上限须在 1 B 到 64 MiB 之间。")
	}
	if maxAccountBytes < 0 || maxAccountBytes > 1<<40 {
		return base, invalid("每账号附件总容量须在 0（不限）到 1 TiB 之间。")
	}
	if maxAccountBytes > 0 && maxAccountBytes < maxAssetBytes {
		return base, invalid("每账号附件总容量不能小于单个附件大小上限（设为 0 表示不限制）。")
	}
	if maxAssets < 0 || maxAssets > MaximumResources {
		return base, invalid("每账号附件数量上限须在 0（不限）到 500,000 个之间。")
	}
	next.MaxAssetBytes = maxAssetBytes
	next.MaxAccountBytes = maxAccountBytes
	next.MaxAssets = maxAssets
	return next, nil
}

func FormatQuotaBytes(b int64) string {
	switch {
	case b >= 1<<30 && b%(1<<30) == 0:
		return fmt.Sprintf("%d GiB", b/(1<<30))
	case b >= 1<<30:
		return fmt.Sprintf("%.1f GiB", float64(b)/float64(1<<30))
	case b >= 1<<20 && b%(1<<20) == 0:
		return fmt.Sprintf("%d MiB", b/(1<<20))
	case b >= 1<<20:
		return fmt.Sprintf("%.1f MiB", float64(b)/float64(1<<20))
	case b >= 1<<10:
		return fmt.Sprintf("%.1f KiB", float64(b)/float64(1<<10))
	default:
		return fmt.Sprintf("%d B", b)
	}
}

func ValidFilename(name string) bool { return contract.ValidFilename(name) }

func Previewable(mediaType string) bool {
	return mediaType == "image/png" || mediaType == "image/jpeg" || mediaType == "image/gif" || mediaType == "image/webp"
}

func DTO(record Record, content *string) map[string]any {
	result := map[string]any{"id": record.ID, "name": record.Name, "size": record.Size, "createdAt": record.CreatedAt, "updatedAt": record.UpdatedAt, "version": record.Version}
	if record.Kind == "asset" {
		result["mediaType"], result["previewable"] = record.MediaType, Previewable(record.MediaType)
		result["ownerId"] = record.OwnerID
		if record.ProjectID != "" {
			result["projectId"] = record.ProjectID
		}
		if record.SessionID != "" {
			result["sessionId"] = record.SessionID
		}
	} else {
		result["kind"], result["filename"] = record.Kind, record.Filename
		result["category"] = Category(record)
		if record.Kind == "skill" {
			if record.SkillSlug != "" {
				result["skillSlug"] = record.SkillSlug
			}
			if record.Description != "" {
				result["description"] = record.Description
			}
			if record.SkillBundle {
				result["skillBundle"] = true
			}
			if len(record.SkillFiles) > 0 {
				result["fileCount"] = len(record.SkillFiles)
			}
		}
		if record.IntegrationKey != "" {
			result["integrationKey"] = record.IntegrationKey
		}
		if official := OfficialSkillDTO(record); official != nil {
			result["official"] = official
		}
		if content != nil {
			result["content"] = *content
		}
	}
	return result
}

func ValidConfigurationIntegration(record Record) bool {
	switch record.IntegrationKey {
	case "":
		return true
	case "ai-builder-memory-skill", "ai-builder-skill":
		return record.Kind == "skill" && Category(record) == "skill"
	case "ai-builder-memory-mcp":
		return record.Kind == "json" && Category(record) == "mcp"
	default:
		return false
	}
}

func VersionMatches(record Record, version int) error {
	if version < 1 {
		return invalid("expectedVersion must be a positive integer from the current resource.")
	}
	if record.Version != version {
		return problem(http.StatusConflict, "RESOURCE_CHANGED", "This resource changed in another client; reload it before editing or deleting.")
	}
	return nil
}

type CloudSkillStorageBinding struct {
	VolumeID string `json:"volumeId"`
	Path     string `json:"path"`
}

func IsCloudSkill(record Record) bool {
	return record.Kind == "skill" || record.Kind == BoundCloudSkillKind && record.StorageBinding != nil
}

func ValidConfigurationKind(kind string) bool {
	return kind == "skill" || kind == "text" || kind == "json"
}

func MatchesResourceClass(kind string, assets bool) bool {
	if assets {
		return kind == "asset"
	}
	return ValidConfigurationKind(kind)
}

func ValidateConfiguration(record Record, content string, max int64) error {
	if !label(record.Name, 128) || !ValidFilename(record.Filename) || !ValidConfigurationKind(record.Kind) || !ValidCategory(Category(record), record.Kind) || !ValidConfigurationIntegration(record) {
		return invalid("Use a configuration name, supported kind and a filename without paths or control characters.")
	}
	if !utf8.ValidString(content) || strings.ContainsRune(content, 0) {
		return invalid("Configuration content must be UTF-8 text without NUL characters.")
	}
	if int64(len(content)) > max {
		return problem(413, "RESOURCE_TOO_LARGE", "Configuration content exceeds the configured byte limit.")
	}
	if record.Kind == "skill" && (!strings.HasSuffix(strings.ToLower(record.Filename), ".md") || strings.TrimSpace(content) == "") {
		return invalid("Skills require a nonempty Markdown file ending in .md.")
	}
	if record.Kind == "json" && (!strings.HasSuffix(strings.ToLower(record.Filename), ".json") || !json.Valid([]byte(content))) {
		return invalid("JSON configurations require a .json filename and valid JSON content.")
	}
	return nil
}

func CloneState(original State) State {
	next := original
	next.AccountPools = make(map[string]AccountPool, len(original.AccountPools))
	for id, pool := range original.AccountPools {
		pool.AccountIDs = append([]string{}, pool.AccountIDs...)
		next.AccountPools[id] = pool
	}
	next.AccountHealth = make(map[string]AccountHealthState, len(original.AccountHealth))
	for id, health := range original.AccountHealth {
		if health.CooldownUntil != nil {
			t := *health.CooldownUntil
			health.CooldownUntil = &t
		}
		if health.LastFailedAt != nil {
			t := *health.LastFailedAt
			health.LastFailedAt = &t
		}
		next.AccountHealth[id] = health
	}
	next.Records = make(map[string]Record, len(original.Records)+1)
	for id, r := range original.Records {
		r.SkillFiles = slices.Clone(r.SkillFiles)
		r.OfficialSkill = CloneOfficialSkillMeta(r.OfficialSkill)
		next.Records[id] = r
	}
	return next
}

const BoundCloudSkillKind = "storage_skill"
