package sessions

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/contract"
	"github.com/yttydcs/forkself/controller/internal/pgutil"
)

type Attachment struct {
	AssetID     string `json:"assetId"`
	Name        string `json:"name"`
	MediaType   string `json:"mediaType"`
	Size        int64  `json:"size"`
	Previewable bool   `json:"previewable"`
}

func (r *Repository) AttachmentVisible(ctx context.Context, id, asset string, through int64) (bool, error) {
	var found bool
	err := pgutil.Executor(ctx, r.pool).QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM aib_cp_session_events
 WHERE session_id=$1 AND sequence<=$3 AND event_json->>'type' IN ('user_message','file_delivery')
 AND (event_json#>'{data,attachments}') @> jsonb_build_array(jsonb_build_object('assetId',$2::text)))`, id, asset, through).Scan(&found)
	return found, err
}

// Legacy Nodes can echo user attachments. They may only repeat a set already
// authorized by the Controller for this session, never grant new access.
func checkAttachmentEcho(ctx context.Context, tx pgx.Tx, session string, value any) error {
	raw, err := json.Marshal(value)
	if err != nil {
		return err
	}
	var attachments []json.RawMessage
	if json.Unmarshal(raw, &attachments) != nil || len(attachments) > 16 {
		return invalid("Invalid echoed message attachments.")
	}
	if len(attachments) == 0 {
		return nil
	}
	var ok bool
	if err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM aib_cp_session_events
		WHERE session_id=$1 AND event_json->>'type'='user_message'
		AND event_json#>'{data,attachments}' @> $2::jsonb)`, session, raw).Scan(&ok); err != nil {
		return err
	}
	if !ok {
		return invalid("Attachments must be assigned by the Controller.")
	}
	return nil
}

// Lock the authenticated session through commit so the event sequence, storage
// scope and permissions cannot change between authorization and delivery.
func (r *Repository) DeliverySourceTx(ctx context.Context, tx pgx.Tx, secret string) (Session, error) {
	s, err := runtimeSource(ctx, tx, secret, true, true)
	if err != nil {
		return Session{}, err
	}
	if s.ResidentScope == "system" || s.AutomationScopes != nil || s.CaseExecution != nil || s.CaseRole == "reviewer" {
		return Session{}, contract.NewProblem(403, "RUNTIME_SCOPE_DENIED", "This runtime does not have permission to publish files.")
	}
	return s, nil
}

type ReplyDelivery struct {
	AssetID       string `json:"assetId"`
	SourceEventID string `json:"sourceEventId"`
}

// ReplyDeliveriesTx checks the reply against the current conversation before
// linking it to an asset. A manual delivery earlier in this turn may already
// have published the same file. DeliverySourceTx holds the session row lock.
func (r *Repository) ReplyDeliveriesTx(ctx context.Context, tx pgx.Tx, s Session, sourceEventID, name string) ([]ReplyDelivery, error) {
	if !contract.EntityID(sourceEventID).Valid() {
		return nil, invalid("Invalid delivery source event.")
	}
	if s.Status != "running" && s.Status != "waiting_permission" {
		return nil, conflict("DELIVERY_SOURCE_STALE", "The reply is no longer active.")
	}
	var files []ReplyDelivery
	err := tx.QueryRow(ctx, `WITH boundary AS (
 SELECT coalesce((SELECT sequence FROM aib_cp_session_events
   WHERE session_id=$1 AND (event_json->>'type'='user_message'
     OR (event_json->>'type'='status' AND event_json#>>'{data,status}' IN ('idle','closed','interrupted','error')))
   ORDER BY sequence DESC LIMIT 1),0) AS n
)
SELECT (SELECT coalesce(jsonb_agg(candidate), '[]') FROM (
 SELECT event_json#>>'{data,attachments,0,assetId}' AS "assetId",
        event_json#>>'{data,sourceEventId}' AS "sourceEventId"
 FROM aib_cp_session_events
 WHERE session_id=$1 AND sequence>boundary.n AND event_json->>'type'='file_delivery'
 AND event_json#>>'{data,retrieved}' IS DISTINCT FROM 'true'
 AND event_json#>>'{data,attachments,0,name}'=$3 ORDER BY sequence DESC LIMIT 16
) candidate)
FROM boundary WHERE EXISTS (
 SELECT 1 FROM aib_cp_session_events WHERE session_id=$1 AND event_id=$2 AND sequence>boundary.n
 AND event_json->>'type' IN ('assistant_delta','assistant_message'))`, s.ID, sourceEventID, name).Scan(&files)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, conflict("DELIVERY_SOURCE_STALE", "Choose an assistant message from the active turn.")
	}
	return files, err
}

// A CLI delivery may precede the reply. Record the verified association
// without creating another attachment or changing an earlier snapshot.
func (r *Repository) LinkDeliveryTx(ctx context.Context, tx pgx.Tx, s Session, assetID, sourceEventID string, now time.Time) (contract.CommittedChanges, error) {
	id := "file_link_" + digest([]byte(sourceEventID+"\x00"+assetID))
	batch, err := prepareEvents(Ingest{Events: []contract.IncomingEvent{{
		EventID: id, Type: "file_delivery_link", Data: map[string]any{"assetId": assetID, "sourceEventId": sourceEventID},
	}}})
	if err != nil {
		return nil, err
	}
	out, err := appendTx(ctx, tx, &s, batch, nil, now)
	return out.Changes, err
}

// RecordDeliveryTx appends the attachment to the session locked by DeliverySourceTx.
func (r *Repository) RecordDeliveryTx(ctx context.Context, tx pgx.Tx, s Session, attachment Attachment, sourceEventID string, now time.Time) (contract.CommittedChanges, error) {
	return r.recordDeliveryTx(ctx, tx, s, attachment, sourceEventID, nil, now)
}

// RecordRetrievedFileTx links the requested copy to the original reply without
// splitting the live turn or changing the assistant result cursor.
func (r *Repository) RecordRetrievedFileTx(ctx context.Context, tx pgx.Tx, s Session, attachment Attachment, request AttachmentFetch, now time.Time) (contract.CommittedChanges, error) {
	return r.recordDeliveryTx(ctx, tx, s, attachment, request.SourceEventID, &request, now)
}

func (r *Repository) recordDeliveryTx(ctx context.Context, tx pgx.Tx, s Session, attachment Attachment, sourceEventID string, retrieved *AttachmentFetch, now time.Time) (contract.CommittedChanges, error) {
	data := map[string]any{"attachments": []Attachment{attachment}}
	if retrieved != nil {
		data["retrieved"] = true
		if retrieved.MarkdownAssetID != "" {
			data["markdownAssetId"] = retrieved.MarkdownAssetID
		}
	}
	if sourceEventID != "" {
		data["sourceEventId"] = sourceEventID
	}
	batch, err := prepareEvents(Ingest{Events: []contract.IncomingEvent{{
		EventID: newID("event_"), Type: "file_delivery", Data: data,
	}}})
	if err != nil {
		return nil, err
	}
	out, err := appendTx(ctx, tx, &s, batch, nil, now)
	return out.Changes, err
}

func (r *Repository) AttachmentMachine(ctx context.Context, command, asset string) (string, error) {
	var machine string
	err := r.pool.QueryRow(ctx, `SELECT machine_id FROM aib_cp_commands WHERE id=$1 AND kind IN ('message','steer')
 AND result IS NULL AND NOT retired AND record#>'{command,payload,attachments}' @> jsonb_build_array(jsonb_build_object('assetId',$2::text))`, command, asset).Scan(&machine)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", missing()
	}
	return machine, err
}
