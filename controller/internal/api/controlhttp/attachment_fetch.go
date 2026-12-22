package controlhttp

import (
	"context"
	"encoding/json"
	"net/http"
	"path"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/api"
	"github.com/yttydcs/forkself/controller/internal/capabilities/resources"
	"github.com/yttydcs/forkself/controller/internal/contract"
	"github.com/yttydcs/forkself/controller/internal/control/sessions"
	"github.com/yttydcs/forkself/controller/internal/pgutil"
)

const fetchWindow = 45 * time.Second

type fetchReceipt struct {
	OperationID string               `json:"operationId,omitempty"`
	Attachment  *sessions.Attachment `json:"attachment,omitempty"`
}

type attachmentRequest struct {
	InlinePreview   bool   `json:"inlinePreview,omitempty"`
	SourceEventID   string `json:"sourceEventId"`
	Name            string `json:"name"`
	MarkdownAssetID string `json:"markdownAssetId,omitempty"`
}

// Read only the stored source document, never a destination from the browser.
func (h *Handler) attachmentReference(ctx context.Context, tx pgx.Tx, owner, id string, in attachmentRequest) (sessions.AttachmentReference, string, error) {
	repo := h.Control.Sessions
	if in.MarkdownAssetID == "" {
		if in.InlinePreview {
			ref, err := repo.InlineImageReferenceTx(ctx, tx, owner, id, in.SourceEventID, in.Name)
			return ref, "", err
		}
		ref, err := repo.AttachmentReferenceTx(ctx, tx, owner, id, in.SourceEventID, in.Name)
		return ref, "", err
	}
	entry, _, err := h.Assets(ctx, in.MarkdownAssetID, false)
	if err != nil {
		return sessions.AttachmentReference{}, "", err
	}
	if entry.OwnerID != owner || entry.SessionID != id || entry.Size > 1<<20 || !markdownName(entry.Name) {
		return sessions.AttachmentReference{}, "", missing()
	}
	_, data, err := h.Assets(ctx, in.MarkdownAssetID, true)
	if err != nil {
		return sessions.AttachmentReference{}, "", err
	}
	ref, err := repo.AttachmentImageReferenceTx(ctx, tx, owner, id, in.SourceEventID, in.MarkdownAssetID, in.Name, data)
	return ref, digest(data), err
}

func markdownName(name string) bool {
	switch strings.ToLower(path.Ext(name)) {
	case ".md", ".markdown", ".mdx":
		return true
	}
	return false
}

func (h *Handler) fetchAttachment(w http.ResponseWriter, req *http.Request, raw []byte) {
	a, err := h.Actor(req, "")
	if err != nil {
		api.WriteError(w, err)
		return
	}
	if req.Header.Get("X-Share-View-Token") != "" || req.URL.Query().Has("viewToken") {
		api.WriteError(w, problem(403, "SHARE_READ_ONLY", "分享视图无法从设备获取文件。"))
		return
	}
	var in attachmentRequest
	if err := decode(raw, &in); err != nil {
		api.WriteError(w, err)
		return
	}
	if !contract.EntityID(in.SourceEventID).Valid() || !resources.ValidFilename(in.Name) || in.MarkdownAssetID != "" && !contract.EntityID(in.MarkdownAssetID).Valid() {
		api.WriteError(w, invalid("请提供原消息和文件名。"))
		return
	}
	if h.FileAssets == nil {
		api.WriteError(w, problem(503, "STORAGE_DISABLED", "会话文件存储不可用。"))
		return
	}
	_ = http.NewResponseController(w).SetWriteDeadline(time.Now().Add(fetchWindow + 5*time.Second))
	owner, id := a.Principal.UserID, req.PathValue("id")
	authorize := func(ctx context.Context, tx pgx.Tx) error { return h.requireScope(ctx, tx, req, a, SessionOwner, raw) }
	repo := h.Control.Sessions
	var unsubscribe func()
	defer func() {
		if unsubscribe != nil {
			unsubscribe()
		}
	}()
	now := h.now()
	out, err := h.mutation.Execute(req.Context(), req, owner, raw, now, authorize, func(ctx context.Context) (int, any, error) {
		tx := pgutil.CurrentTransaction(ctx, h.mutation.Pool)
		ref, mdHash, err := h.attachmentReference(ctx, tx, owner, id, in)
		if err != nil {
			return 0, nil, err
		}
		if ref.Existing != nil {
			return http.StatusOK, fetchReceipt{Attachment: ref.Existing}, nil
		}
		m, err := h.Control.Fleet.Machine(ctx, owner, ref.Session.MachineID, now)
		if err != nil {
			return 0, nil, err
		}
		if m.OwnerID != owner || m.Revoked || m.ClusterID != "" || m.ClusterConfig != nil || ref.Session.Target().MachineID != m.ID {
			return 0, nil, problem(403, "DEVICE_UNAVAILABLE", "只能从本人原来的执行设备获取文件。")
		}
		if !m.Online || m.InstanceID == "" {
			return 0, nil, problem(409, "MACHINE_OFFLINE", "执行设备离线，请在设备上线后重试。")
		}
		if !m.AttachmentFetch {
			return 0, nil, problem(422, "NODE_UPDATE_REQUIRED", "请先更新执行设备上的 Node，再获取文件。")
		}
		op, changes, err := repo.QueueAttachmentFetchTx(ctx, tx, ref, sessions.AttachmentFetchOptions{
			SourceEventID: in.SourceEventID, Name: in.Name, InstanceID: m.InstanceID,
			MarkdownAssetID: in.MarkdownAssetID, MarkdownHash: mdHash, InlinePreview: in.InlinePreview,
			MaxBytes: min(h.FileAssets.Limits().MaxAssetBytes, 64<<20), ExpiresAt: now.Add(fetchWindow),
		}, now)
		if err != nil {
			return 0, nil, err
		}
		// Register before the Node can poll the committed command.
		if in.InlinePreview {
			unsubscribe = h.inlineImages.subscribe(op)
		}
		pgutil.AfterCommit(ctx, func() { h.Control.Publish(changes) })
		return http.StatusAccepted, fetchReceipt{OperationID: op}, nil
	})
	if err != nil {
		api.WriteError(w, err)
		return
	}
	var receipt fetchReceipt
	if err := json.Unmarshal(out.Body, &receipt); err != nil {
		api.WriteError(w, err)
		return
	}
	if receipt.Attachment != nil {
		api.WriteJSON(w, http.StatusOK, receipt)
		return
	}
	op, err := h.Control.WaitOperation(req.Context(), owner, receipt.OperationID)
	if err != nil {
		api.WriteError(w, err)
		return
	}
	if op.Status == "expired" {
		api.WriteError(w, problem(504, "ATTACHMENT_FETCH_TIMEOUT", "设备未及时响应，请稍后重试。"))
		return
	}
	if op.Status != "succeeded" {
		msg := op.Error
		if msg == "" {
			msg = "设备未能提供文件，请检查文件是否仍在原位置。"
		}
		api.WriteError(w, problem(409, "ATTACHMENT_FETCH_FAILED", msg))
		return
	}
	var result struct {
		AssetID string `json:"assetId"`
	}
	if err := json.Unmarshal(op.Result, &result); err != nil {
		api.WriteError(w, err)
		return
	}
	// A device ACK alone never grants access to a file.
	var file *sessions.Attachment
	err = pgutil.WithTransaction(req.Context(), h.mutation.Pool, func(ctx context.Context, tx pgx.Tx) error {
		if err := authorize(req.Context(), tx); err != nil {
			return err
		}
		ref, _, err := h.attachmentReference(ctx, tx, owner, id, in)
		if err != nil {
			return err
		}
		if in.InlinePreview {
			return nil
		}
		if ref.Existing == nil || ref.Existing.AssetID != result.AssetID {
			return problem(409, "ATTACHMENT_NOT_DELIVERED", "设备返回的文件与原消息不符。")
		}
		file = ref.Existing
		return nil
	})
	if err == nil && in.InlinePreview {
		image, err := h.inlineImages.receive(op.ID, result.AssetID)
		respond(w, http.StatusOK, map[string]any{"image": image}, err)
		return
	}
	respond(w, http.StatusOK, fetchReceipt{Attachment: file}, err)
}

func (h *Handler) uploadFetchedAttachment(w http.ResponseWriter, req *http.Request) {
	status, body, err := h.saveFetchedAttachment(w, req)
	respond(w, status, body, err)
}

func (h *Handler) saveFetchedAttachment(w http.ResponseWriter, req *http.Request) (int, any, error) {
	ctx, id := req.Context(), req.PathValue("commandId")
	store, repo := h.FileAssets, h.Control.Sessions
	if store == nil {
		return 0, nil, problem(503, "STORAGE_DISABLED", "会话文件存储不可用。")
	}
	f, err := repo.PendingAttachmentFetch(ctx, id, h.now())
	if err != nil {
		return 0, nil, err
	}
	req.SetPathValue("id", f.MachineID)
	node, err := h.Node(req)
	if err != nil {
		return 0, nil, err
	}
	if node.InstanceID != f.InstanceID {
		return 0, nil, problem(409, "INSTANCE_CHANGED", "执行设备已重新连接，请重试。")
	}
	if !store.AcquireWriteSlot() {
		return 0, nil, problem(429, "RESOURCE_BUSY", "请等待其他文件上传完成后重试。")
	}
	defer store.ReleaseWriteSlot()
	rc := http.NewResponseController(w)
	_ = rc.SetReadDeadline(time.Now().Add(fetchWindow))
	_ = rc.SetWriteDeadline(time.Now().Add(fetchWindow + 5*time.Second))
	raw, err := api.ReadJSON(w, req, api.BodyPolicy{Limit: (f.MaxBytes+2)/3*4 + 8192, RequireJSON: true,
		LimitMessage: "文件超出大小限制。", ReadError: "无法读取设备返回的文件。"})
	if err != nil {
		return 0, nil, err
	}
	var in struct {
		Name    string  `json:"name"`
		Content *string `json:"contentBase64"`
	}
	if err := decode(raw, &in); err != nil {
		return 0, nil, err
	}
	if in.Name != f.Name || in.Content == nil {
		return 0, nil, invalid("文件名或内容与请求不符。")
	}
	data, err := store.DecodeAsset(in.Name, *in.Content)
	if err != nil {
		return 0, nil, err
	}
	if int64(len(data)) > f.MaxBytes {
		return 0, nil, problem(413, "ATTACHMENT_TOO_LARGE", "文件超出大小限制。")
	}
	if (f.InlinePreview || f.MarkdownAssetID != "") && !resources.Previewable(http.DetectContentType(data)) {
		return 0, nil, invalid("设备返回的内容不是支持的图片。")
	}
	if !f.InlinePreview {
		store.Lock()
		defer store.Unlock()
	}
	var status int
	var body any
	err = pgutil.WithTransaction(ctx, h.mutation.Pool, func(ctx context.Context, tx pgx.Tx) error {
		if _, err := h.Control.Fleet.CommandTarget(ctx, node, id, h.now()); err != nil {
			return err
		}
		ref, mdHash, err := h.attachmentReference(ctx, tx, f.OwnerID, f.SessionID, attachmentRequest{SourceEventID: f.SourceEventID, Name: f.Name, MarkdownAssetID: f.MarkdownAssetID, InlinePreview: f.InlinePreview})
		if err != nil {
			return err
		}
		now := h.now()
		current, err := repo.PendingAttachmentFetch(ctx, id, now)
		if err != nil {
			return err
		}
		s := ref.Session
		if current != f || s.Target().MachineID != f.MachineID || s.ProjectID != f.ProjectID || s.Cwd != f.Cwd || s.HarnessID != f.HarnessID || s.NativeSessionID != f.NativeSessionID || ref.Destination != f.Destination || ref.MarkdownDestination != f.MarkdownDestination || mdHash != f.MarkdownHash {
			return problem(409, "DELIVERY_SOURCE_STALE", "原消息或执行位置已变更，请刷新后重试。")
		}
		if f.InlinePreview {
			att, err := h.inlineImages.send(f.OperationID, f.Name, http.DetectContentType(data), data)
			status, body = http.StatusOK, fetchReceipt{Attachment: &att}
			return err
		}
		if ref.Existing != nil {
			status, body = http.StatusOK, fetchReceipt{Attachment: ref.Existing}
			return nil
		}
		status, body, err = h.publishAttachment(ctx, tx, s, f.SourceEventID, f.Name, data, &f, now)
		return err
	})
	return status, body, err
}
