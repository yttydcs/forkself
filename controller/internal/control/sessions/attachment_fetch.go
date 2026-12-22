package sessions

import (
	"context"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/contract"
	"github.com/yttydcs/forkself/controller/internal/pgutil"
)

type AttachmentFetch struct {
	Instance
	OwnerID, ProjectID, OperationID string
	InlinePreview                   bool   `json:"inlinePreview,omitempty"`
	SessionID                       string `json:"sessionId"`
	SourceEventID                   string `json:"sourceEventId"`
	Name                            string `json:"name"`
	Destination                     string `json:"destination"`
	Cwd                             string `json:"cwd"`
	HarnessID                       string `json:"harnessId"`
	NativeSessionID                 string `json:"nativeSessionId"`
	MarkdownAssetID                 string `json:"markdownAssetId"`
	MarkdownDestination             string `json:"markdownDestination"`
	MarkdownHash                    string `json:"markdownHash"`
	MaxBytes                        int64  `json:"maxBytes"`
}

type AttachmentFetchOptions struct {
	SourceEventID, Name, InstanceID string
	MarkdownAssetID, MarkdownHash   string
	InlinePreview                   bool
	MaxBytes                        int64
	ExpiresAt                       time.Time
}

// The source session is locked by AttachmentReferenceTx. Concurrent requests
// for the same link share a device read, including requests from other tabs.
func (r *Repository) QueueAttachmentFetchTx(ctx context.Context, tx pgx.Tx, ref AttachmentReference, in AttachmentFetchOptions, now time.Time) (string, contract.CommittedChanges, error) {
	s := ref.Session
	var pending string
	err := tx.QueryRow(ctx, `SELECT coalesce((SELECT o.id FROM aib_cp_operations o
		JOIN aib_cp_commands c ON c.id=o.command_id
		WHERE o.machine_id=$1 AND o.instance_id=$2 AND o.owner_id=$3 AND o.kind='fetch_attachment'
		AND o.status='pending' AND o.expires_at>$4 AND NOT c.retired AND c.result IS NULL
		AND c.record#>>'{command,payload,sessionId}'=$5 AND c.record#>>'{command,payload,sourceEventId}'=$6
		AND c.record#>>'{command,payload,name}'=$7 AND coalesce(c.record#>>'{command,payload,markdownAssetId}','')=$8
		AND coalesce(c.record#>>'{command,payload,inlinePreview}','false')=$9::boolean::text LIMIT 1),'')`,
		s.MachineID, in.InstanceID, s.OwnerID, now, s.ID, in.SourceEventID, in.Name, in.MarkdownAssetID, in.InlinePreview).Scan(&pending)
	if err != nil || pending != "" {
		return pending, nil, err
	}
	target := Instance{MachineID: s.MachineID, InstanceID: in.InstanceID}
	// Use a machine command so reading a file cannot resume or modify the harness.
	payload := map[string]any{
		"sessionId": s.ID, "sourceEventId": in.SourceEventID, "cwd": s.Cwd, "harnessId": s.HarnessID, "nativeSessionId": s.NativeSessionID,
		"name": in.Name, "destination": ref.Destination, "maxBytes": in.MaxBytes,
	}
	if in.InlinePreview {
		payload["inlinePreview"] = true
		payload["maxBytes"] = min(in.MaxBytes, 16<<20)
	}
	if in.MarkdownAssetID != "" {
		payload["markdownAssetId"] = in.MarkdownAssetID
		payload["markdownDestination"] = ref.MarkdownDestination
		payload["markdownHash"] = in.MarkdownHash
	}
	cmd, changes, err := r.QueueTx(ctx, tx, target, Command{Type: "fetch_attachment", Payload: payload}, now)
	if err != nil {
		return "", nil, err
	}
	op, extra, err := r.BindOperationTx(ctx, tx, target, cmd, Operation{
		OwnerID: s.OwnerID, ProjectID: s.ProjectID, HarnessID: s.HarnessID, Kind: cmd.Type, ExpiresAt: in.ExpiresAt,
	}, now)
	if err != nil {
		return "", nil, err
	}
	return op.ID, append(changes, extra...), nil
}

// Lock the live command and operation again after receiving the bytes. An
// expired command or a receipt from an earlier device instance cannot publish.
func (r *Repository) PendingAttachmentFetch(ctx context.Context, id string, now time.Time) (AttachmentFetch, error) {
	var f AttachmentFetch
	q := `SELECT c.record#>'{command,payload}',c.machine_id,c.instance_id,o.owner_id,o.project_id,o.id
	FROM aib_cp_commands c JOIN aib_cp_operations o ON o.command_id=c.id
	WHERE c.id=$1 AND c.kind='fetch_attachment' AND NOT c.retired AND c.result IS NULL
	AND o.status='pending' AND o.expires_at>$2`
	if pgutil.CurrentTransaction(ctx, r.pool) != nil {
		q += " FOR SHARE OF c,o"
	}
	err := pgutil.Executor(ctx, r.pool).QueryRow(ctx, q, id, now).Scan(&f, &f.MachineID, &f.InstanceID, &f.OwnerID, &f.ProjectID, &f.OperationID)
	return f, missingRow(err)
}

type MarkdownImages struct {
	SourceEventID string       `json:"sourceEventId,omitempty"`
	Images        []Attachment `json:"images"`
}

// An image is visible only if the viewer can see its own delivery event.
// Snapshot links must not pick up files fetched later by the document owner.
func (r *Repository) MarkdownImages(ctx context.Context, sessionID, assetID string, through int64) (MarkdownImages, error) {
	var result MarkdownImages
	err := pgutil.Executor(ctx, r.pool).QueryRow(ctx, `WITH receipts AS (
	SELECT sequence,event_json->'data' AS data FROM aib_cp_session_events
	WHERE session_id=$1 AND sequence<=$3 AND event_json->>'type' IN ('file_delivery','file_delivery_link')
	)
	SELECT coalesce((SELECT data->>'sourceEventId' FROM receipts WHERE data->>'sourceEventId' IS NOT NULL
	AND (data->>'assetId'=$2 OR data#>>'{attachments,0,assetId}'=$2) ORDER BY sequence DESC LIMIT 1),''),
	coalesce((SELECT jsonb_agg(data#>'{attachments,0}' ORDER BY sequence) FROM receipts
	WHERE data->>'markdownAssetId'=$2),'[]')`, sessionID, assetID, through).Scan(&result.SourceEventID, &result.Images)
	return result, err
}
