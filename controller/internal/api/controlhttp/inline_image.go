package controlhttp

import (
	"sync"

	"github.com/yttydcs/forkself/controller/internal/control/sessions"
)

// Device previews are private to the account currently viewing the reply.
// Keep bytes only while a browser is waiting; never store them in a project,
// conversation history, operation receipt or command result.
type inlineImageRelay struct {
	mu      sync.Mutex
	entries map[string]*imageWaiter
	bytes   int
}

type imageWaiter struct {
	readers int
	image   *inlineImage
}

type inlineImage struct {
	sessions.Attachment
	Content []byte `json:"contentBase64"`
}

func (r *inlineImageRelay) subscribe(operation string) func() {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.entries == nil {
		r.entries = make(map[string]*imageWaiter)
	}
	if r.entries[operation] == nil {
		r.entries[operation] = &imageWaiter{}
	}
	w := r.entries[operation]
	w.readers++
	return func() {
		r.mu.Lock()
		defer r.mu.Unlock()
		w.readers--
		if w.readers == 0 {
			if w.image != nil {
				r.bytes -= len(w.image.Content)
			}
			delete(r.entries, operation)
		}
	}
}

func (r *inlineImageRelay) send(operation, name, mediaType string, data []byte) (sessions.Attachment, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	w := r.entries[operation]
	if w == nil {
		return sessions.Attachment{}, problem(409, "PREVIEW_CLOSED", "图片预览已关闭。")
	}
	if w.image != nil {
		return w.image.Attachment, nil
	}
	if r.bytes+len(data) > 64<<20 {
		return sessions.Attachment{}, problem(429, "RESOURCE_BUSY", "正在加载其他图片，请稍后重试。")
	}
	r.bytes += len(data)
	w.image = &inlineImage{Attachment: sessions.Attachment{AssetID: newID("preview_"), Name: name, MediaType: mediaType, Size: int64(len(data)), Previewable: true}, Content: data}
	return w.image.Attachment, nil
}

func (r *inlineImageRelay) receive(operation, assetID string) (*inlineImage, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	w := r.entries[operation]
	if w == nil || w.image == nil || w.image.AssetID != assetID {
		return nil, problem(409, "PREVIEW_EXPIRED", "图片预览已过期，请重试。")
	}
	return w.image, nil
}
