package messaging

import "encoding/json"

// ContentBlock is the portable part of a message. Inline bytes are accepted
// only on outbound requests, never as persistent event content.
type ContentBlock struct {
	automatic     bool
	Type          string          `json:"type"`
	Text          string          `json:"text,omitempty"`
	AssetID       string          `json:"assetId,omitempty"`
	Name          string          `json:"name,omitempty"`
	MediaType     string          `json:"mediaType,omitempty"`
	InteractionID string          `json:"interactionId,omitempty"`
	Provider      string          `json:"provider,omitempty"`
	Size          int64           `json:"size,omitempty"`
	Payload       json.RawMessage `json:"payload,omitempty"`
	ContentBase64 string          `json:"contentBase64,omitempty"`
}

// AutomaticReply marks a model's final answer for channel formatting. Explicit
// sends keep the caller's requested format and cannot set this flag over JSON.
func AutomaticReply(text string) []ContentBlock {
	return []ContentBlock{{Type: "text", Text: text, automatic: true}}
}
