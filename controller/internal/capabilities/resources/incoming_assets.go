package resources

import (
	"context"
	"encoding/base64"
	"fmt"
	"maps"
	"time"

	"github.com/jackc/pgx/v5"
)

type IncomingAsset struct {
	ID, Name, SessionID string
	Content             []byte
}

// DecodeAsset applies the same file limits to browser uploads and session deliveries.
func (s *Store) DecodeAsset(name, encoded string) ([]byte, error) {
	if !ValidFilename(name) {
		return nil, invalid("Asset names must be safe filenames without paths or control characters.")
	}
	limit := s.Limits().MaxAssetBytes
	tooLarge := func() error {
		return problem(413, "RESOURCE_TOO_LARGE", fmt.Sprintf("单个附件大小不能超过 %s，可由管理员在「配置 → 系统设置」调高上限。", FormatQuotaBytes(limit)))
	}
	if int64(len(encoded)) > (limit+2)/3*4 {
		return nil, tooLarge()
	}
	content, err := base64.StdEncoding.Strict().DecodeString(encoded)
	if err != nil {
		return nil, invalid("contentBase64 must contain valid standard Base64 file data.")
	}
	if int64(len(content)) > limit {
		return nil, tooLarge()
	}
	return content, nil
}

// SaveIncomingAssets stores a batch while the caller holds the store lock through commit.
func (s *Store) SaveIncomingAssets(ctx context.Context, tx pgx.Tx, owner, project string, assets []IncomingAsset, now time.Time) ([]Record, error) {
	result := make([]Record, 0, len(assets))
	next := s.state
	next.Records = maps.Clone(s.state.Records)
	for _, asset := range assets {
		record, exists := next.Records[asset.ID]
		if !exists {
			blob, err := newID("blob_")
			if err != nil {
				return nil, err
			}
			record = Record{ID: asset.ID, Kind: "asset", OwnerID: owner, ProjectID: project, SessionID: asset.SessionID, Name: asset.Name,
				BlobID: blob, Size: int64(len(asset.Content)), Hash: digest(asset.Content), MediaType: AssetMediaType(asset.Name, asset.Content),
				Version: 1, CreatedAt: now, UpdatedAt: now}
			if err := s.CheckQuota(next, record); err != nil {
				return nil, err
			}
			if err := s.writeBlobTx(ctx, tx, blob, asset.Content, now); err != nil {
				return nil, err
			}
			if err := s.saveResourceRecord(ctx, tx, record, now); err != nil {
				return nil, err
			}
			next.Records[asset.ID] = record
		}
		result = append(result, record)
	}
	return result, nil
}
