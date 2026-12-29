package controlhttp

import (
	"context"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/api"
	"github.com/yttydcs/forkself/controller/internal/capabilities/resources"
	"github.com/yttydcs/forkself/controller/internal/contract"
	"github.com/yttydcs/forkself/controller/internal/control/sessions"
	"github.com/yttydcs/forkself/controller/internal/pgutil"
)

// A runtime supplies only a filename and bytes. The credential determines the
// source conversation and storage scope, including for personal sessions.
func (h *Handler) deliverFile(w http.ResponseWriter, req *http.Request) {
	status, body, err := h.saveDelivery(w, req)
	respond(w, status, body, err)
}

func (h *Handler) saveDelivery(w http.ResponseWriter, req *http.Request) (int, any, error) {
	store := h.FileAssets
	if store == nil {
		return 0, nil, problem(503, "STORAGE_DISABLED", "Session file storage is unavailable.")
	}
	ctx, secret := req.Context(), bearer(req)
	repo := h.Control.Sessions
	initial, err := repo.Runtime(ctx, secret)
	if err != nil {
		return 0, nil, err
	}
	if !store.AcquireWriteSlot() {
		return 0, nil, problem(429, "RESOURCE_BUSY", "Retry this delivery after the other uploads finish.")
	}
	defer store.ReleaseWriteSlot()
	req.Body = api.AssetUploadBody(w, req.Body)
	raw, err := api.ReadJSON(w, req, api.BodyPolicy{
		Limit: (store.Limits().MaxAssetBytes+2)/3*4 + 8192, RequireJSON: true,
		LimitMessage: "File delivery exceeds the configured size limit.", ReadError: "Unable to read the file delivery.",
	})
	if err != nil {
		return 0, nil, err
	}
	var in struct {
		SourceEventID string  `json:"sourceEventId,omitempty"`
		Name          string  `json:"name"`
		Content       *string `json:"contentBase64"`
	}
	if err := decode(raw, &in); err != nil {
		return 0, nil, err
	}
	if in.Content == nil {
		return 0, nil, invalid("Provide file bytes in contentBase64.")
	}
	data, err := store.DecodeAsset(in.Name, *in.Content)
	if err != nil {
		return 0, nil, err
	}
	var source sessions.Session
	authorize := func(ctx context.Context, tx pgx.Tx) error {
		current, err := repo.DeliverySourceTx(ctx, tx, secret)
		if err != nil {
			return err
		}
		if current.ID != initial.ID {
			return problem(401, "UNAUTHORIZED", "The source session changed during delivery.")
		}
		source = current
		return nil
	}
	now := h.now()
	// SaveIncomingAssets installs its cache entry after commit. Avoid holding
	// the store lock while the client uploads or reads the response.
	store.Lock()
	defer store.Unlock()
	out, err := h.mutation.Execute(ctx, req, "runtime:"+initial.ID, raw, now, authorize, func(ctx context.Context) (int, any, error) {
		tx := pgutil.CurrentTransaction(ctx, h.mutation.Pool)
		if in.SourceEventID != "" {
			files, err := repo.ReplyDeliveriesTx(ctx, tx, source, in.SourceEventID, in.Name)
			if err != nil {
				return 0, nil, err
			}
			if len(files) > 0 {
				hash := digest(data)
				for _, file := range files {
					record, ok := store.Current().Records[file.AssetID]
					if ok && record.SessionID == source.ID && record.ProjectID == source.ProjectID && record.Name == in.Name && record.Hash == hash {
						if file.SourceEventID != in.SourceEventID {
							changes, err := repo.LinkDeliveryTx(ctx, tx, source, record.ID, in.SourceEventID, now)
							if err != nil {
								return 0, nil, err
							}
							pgutil.AfterCommit(ctx, func() { h.Control.Publish(changes) })
						}
						return http.StatusOK, map[string]any{"attachment": deliveryAttachment(record)}, nil
					}
				}
			}
		}
		return h.publishAttachment(ctx, tx, source, in.SourceEventID, in.Name, data, nil, now)
	})
	return out.Status, out.Body, err
}

func (h *Handler) publishAttachment(ctx context.Context, tx pgx.Tx, source sessions.Session, sourceID, name string, data []byte, retrieved *sessions.AttachmentFetch, now time.Time) (int, any, error) {
	file := resources.IncomingAsset{ID: newID("asset_"), SessionID: source.ID, Name: name, Content: data}
	records, err := h.FileAssets.SaveIncomingAssets(ctx, tx, source.OwnerID, source.ProjectID, []resources.IncomingAsset{file}, now)
	if err != nil {
		return 0, nil, err
	}
	att := deliveryAttachment(records[0])
	var changes contract.CommittedChanges
	if retrieved != nil {
		changes, err = h.Control.Sessions.RecordRetrievedFileTx(ctx, tx, source, att, *retrieved, now)
	} else {
		changes, err = h.Control.Sessions.RecordDeliveryTx(ctx, tx, source, att, sourceID, now)
	}
	if err != nil {
		return 0, nil, err
	}
	pgutil.AfterCommit(ctx, func() { h.Control.Publish(changes) })
	return http.StatusCreated, map[string]any{"attachment": att}, nil
}

func deliveryAttachment(record resources.Record) sessions.Attachment {
	return sessions.Attachment{AssetID: record.ID, Name: record.Name, Size: record.Size, MediaType: record.MediaType, Previewable: resources.Previewable(record.MediaType)}
}
