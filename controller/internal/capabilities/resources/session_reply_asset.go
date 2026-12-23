package resources

import (
	"context"
	"errors"

	"github.com/jackc/pgx/v5"
)

// ReadSessionReplyAsset locks the asset through the caller's authorization
// and send reservation without checking out a second database connection.
func (s *Store) ReadSessionReplyAsset(ctx context.Context, tx pgx.Tx, owner, project, session, id string, remaining int64) (string, []byte, error) {
	var rec Record
	err := tx.QueryRow(ctx, `SELECT record FROM aib_res_records WHERE id=$1 AND record->>'kind'='asset'
 AND record->>'ownerId'=$2 AND coalesce(record->>'projectId','')=$3
 AND record->>'sessionId'=$4 AND $4<>'' FOR SHARE`, id, owner, project, session).Scan(&rec)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", nil, problem(403, "SESSION_ASSET_REQUIRED", "Use an asset belonging to this session.")
	}
	if err != nil {
		return "", nil, err
	}
	if rec.Size > remaining || rec.Size > s.Limits().MaxAssetBytes {
		return "", nil, problem(413, "RESOURCE_TOO_LARGE", "The attachment exceeds the remaining reply media budget.")
	}
	var raw []byte
	if err = tx.QueryRow(ctx, "SELECT ciphertext FROM aib_res_blobs WHERE id=$1", rec.BlobID).Scan(&raw); err != nil {
		return "", nil, err
	}
	data, err := s.openRecord(rec, raw)
	return rec.Name, data, err
}
