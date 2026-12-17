package control

import (
	"bytes"
	"context"
	"crypto/cipher"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"path"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/capabilities/resources"
	"github.com/yttydcs/forkself/controller/internal/capabilities/storage"
	"github.com/yttydcs/forkself/controller/internal/contract"
)

type FileDelivery struct {
	ID        string     `json:"id"`
	Name      string     `json:"name"`
	Count     int        `json:"count"`
	Bytes     int64      `json:"bytes"`
	Excluded  int        `json:"excluded"`
	From      string     `json:"from"`
	To        string     `json:"to,omitempty"`
	CreatedAt time.Time  `json:"createdAt"`
	ExpiresAt *time.Time `json:"expiresAt,omitempty"`
}

func (s *Service) PruneFileDeliveries(ctx context.Context, now time.Time) error {
	_, err := s.pool.Exec(ctx, `WITH expired AS (
		DELETE FROM aib_cp_file_deliveries WHERE expires_at<=$1 RETURNING project_id,id
	) DELETE FROM aib_cp_file_baselines b USING expired e
	WHERE b.project_id=e.project_id AND 'delivery:'||e.id IN (b.replica_a,b.replica_b)`, now)
	return err
}

const visibleDelivery = `project_id=$1 AND (recipient_id='' OR (recipient_id=$2 AND owner_id=$3)) AND (expires_at IS NULL OR expires_at>$4)`

func (x FileExchange) Inbox(ctx context.Context, in FileRequest, now time.Time) (any, error) {
	var total int
	if err := x.Tx.QueryRow(ctx, `SELECT count(*) FROM aib_cp_file_deliveries WHERE `+visibleDelivery, x.Source.ProjectID, x.Source.ID, x.Source.OwnerID, now).Scan(&total); err != nil {
		return nil, err
	}
	rows, err := x.Tx.Query(ctx, `SELECT id,name,file_count,total_bytes,source_session_id,recipient_id,created_at,expires_at
        FROM aib_cp_file_deliveries WHERE `+visibleDelivery+` ORDER BY created_at DESC,id LIMIT $5 OFFSET $6`, x.Source.ProjectID, x.Source.ID, x.Source.OwnerID, now, in.Limit, in.Offset)
	if err != nil {
		return nil, err
	}
	items, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (FileDelivery, error) {
		var d FileDelivery
		err := row.Scan(&d.ID, &d.Name, &d.Count, &d.Bytes, &d.From, &d.To, &d.CreatedAt, &d.ExpiresAt)
		return d, err
	})
	return map[string]any{"items": items, "total": total, "offset": in.Offset}, err
}

func (x FileExchange) Delivery(ctx context.Context, id string, now time.Time) (FileReplica, error) {
	var source string
	err := x.Tx.QueryRow(ctx, `SELECT source_replica FROM aib_cp_file_deliveries WHERE `+visibleDelivery+` AND id=$5 FOR SHARE`, x.Source.ProjectID, x.Source.ID, x.Source.OwnerID, now, id).Scan(&source)
	if errors.Is(err, pgx.ErrNoRows) {
		return FileReplica{}, contract.NewProblem(404, "NOT_FOUND", "The delivery is unavailable or expired.")
	}
	// Never use a historical snapshot to advance the baseline between two live replicas.
	return FileReplica{ID: "delivery:" + id, Delivery: id}, err
}

func (x FileExchange) deliveryManifest(ctx context.Context, id, selection string) ([]storage.WorkspaceFile, error) {
	rows, err := x.Tx.Query(ctx, `SELECT path,size_bytes,sha256 FROM aib_cp_delivery_files WHERE delivery_id=$1 AND ($2='.' OR path=$2 OR starts_with(path,$2||'/'))`, id, selection)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowToStructByPos[storage.WorkspaceFile])
}

func digestMatches(content []byte, f storage.WorkspaceFile) bool {
	sum := sha256.Sum256(content)
	return int64(len(content)) == f.Size && hex.EncodeToString(sum[:]) == f.SHA256
}

func (x FileExchange) readDelivery(ctx context.Context, id string, f storage.WorkspaceFile) (io.ReadCloser, error) {
	var asset string
	var content []byte
	err := x.Tx.QueryRow(ctx, `SELECT coalesce(asset_id,''),sealed FROM aib_cp_delivery_files WHERE delivery_id=$1 AND path=$2`, id, f.Path).Scan(&asset, &content)
	if err != nil {
		return nil, err
	}
	if asset != "" {
		content, err = x.ReadAsset(ctx, asset)
	} else {
		n := x.Cipher.NonceSize()
		if len(content) < n+x.Cipher.Overhead() {
			return nil, invalidFiles("Damaged delivery.")
		}
		content, err = x.Cipher.Open(nil, content[:n], content[n:], []byte(id+"\n"+f.Path))
	}
	if err != nil {
		return nil, err
	}
	if !digestMatches(content, f) {
		return nil, contract.NewProblem(409, "DELIVERY_CHANGED", "The referenced asset no longer matches the published file.")
	}
	return io.NopCloser(bytes.NewReader(content)), nil
}

func sealDelivery(c cipher.AEAD, id, p string, data []byte) []byte {
	nonce := make([]byte, c.NonceSize())
	rand.Read(nonce)
	return c.Seal(nonce, nonce, data, []byte(id+"\n"+p))
}

func (x FileExchange) Deliver(ctx context.Context, from FileReplica, in FileRequest, now time.Time, assets *resources.Store, acquire func()) (FileDelivery, error) {
	var token [16]byte
	rand.Read(token[:])
	d := FileDelivery{ID: "delivery_" + hex.EncodeToString(token[:]), Name: in.Name, From: x.Source.ID, To: in.SessionID, CreatedAt: now}
	if d.Name == "" {
		d.Name = in.Path
	}
	files, excluded, err := x.manifest(ctx, from, in.Path)
	if err != nil {
		return d, err
	}
	d.Count, d.Excluded = len(files), excluded
	if len(files) == 0 || len(files) > 256 {
		return d, invalidFiles("Deliver 1 to 256 regular files at a time.")
	}
	for _, f := range files {
		if d.To == "" && (!resources.ValidFilename(path.Base(f.Path)) || f.Size > assets.Limits().MaxAssetBytes) {
			return d, invalidFiles("A file exceeds the configured asset size limit or has an unsupported asset name.")
		}
		d.Bytes += f.Size
	}
	if d.Bytes > 64<<20 {
		return d, invalidFiles("A delivery may contain at most 64 MiB. Use a live push or pull for larger transfers.")
	}
	if d.To != "" {
		expires := now.Add(7 * 24 * time.Hour)
		d.ExpiresAt = &expires
		if _, err = x.Tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtextextended('file-delivery:'||$1,0))`, x.Source.OwnerID); err != nil {
			return d, err
		}
		var size, count int64
		if err = x.Tx.QueryRow(ctx, `SELECT coalesce(sum(total_bytes),0),count(*) FROM aib_cp_file_deliveries WHERE owner_id=$1 AND expires_at>$2`, x.Source.OwnerID, now).Scan(&size, &count); err != nil {
			return d, err
		}
		if size+d.Bytes > assets.Limits().MaxAccountBytes || count >= 256 {
			return d, contract.NewProblem(507, "RESOURCE_QUOTA", "The temporary delivery quota is full.")
		}
	}
	_, err = x.Tx.Exec(ctx, `INSERT INTO aib_cp_file_deliveries(id,project_id,owner_id,source_session_id,source_replica,recipient_id,name,file_count,total_bytes,created_at,expires_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`, d.ID, x.Source.ProjectID, x.Source.OwnerID, d.From, from.ID, d.To, d.Name, d.Count, d.Bytes, now, d.ExpiresAt)
	if err != nil {
		return d, err
	}
	var incoming []resources.IncomingAsset
	for _, f := range files {
		body, err := x.read(ctx, from, f)
		if err != nil {
			return d, err
		}
		data, err := io.ReadAll(io.LimitReader(body, f.Size+1))
		closeErr := body.Close()
		if err != nil || closeErr != nil || !digestMatches(data, f) {
			return d, contract.NewProblem(409, "FILE_CHANGED", "File content changed during delivery. Compare again.")
		}
		var sealed []byte
		assetID := ""
		if d.To == "" {
			rand.Read(token[:])
			assetID = "asset_" + hex.EncodeToString(token[:])
			incoming = append(incoming, resources.IncomingAsset{ID: assetID, Name: path.Base(f.Path), Content: data})
		} else {
			sealed = sealDelivery(x.Cipher, d.ID, f.Path, data)
		}
		_, err = x.Tx.Exec(ctx, `INSERT INTO aib_cp_delivery_files(delivery_id,path,size_bytes,sha256,asset_id,sealed) VALUES($1,$2,$3,$4,nullif($5,''),$6)`, d.ID, f.Path, f.Size, f.SHA256, assetID, sealed)
		if err != nil {
			return d, err
		}
	}
	if len(incoming) > 0 {
		acquire()
		_, err = assets.SaveIncomingAssets(ctx, x.Tx, x.Source.OwnerID, x.Source.ProjectID, incoming, now)
	}
	return d, err
}
