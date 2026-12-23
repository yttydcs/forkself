package app

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/yttydcs/forkself/controller/internal/capabilities/messaging"
)

func TestSessionReplyContentLimit(t *testing.T) {
	const text = `{"type":"text","text":"hello"}`
	maximum := "[" + strings.Repeat(text+",", messaging.ReplyMaxBlocks-1) + text + "]"
	var content sessionReplyContent
	if err := json.Unmarshal([]byte(maximum), &content); err != nil || len(content) != messaging.ReplyMaxBlocks {
		t.Fatalf("valid maximum rejected: %d, %v", len(content), err)
	}
	for _, raw := range []string{"null", "[]", "[null]", `[{"type":"text","to":"untrusted"}]`, text, maximum[:len(maximum)-1] + ",{}]"} {
		var invalid sessionReplyContent
		if err := json.Unmarshal([]byte(raw), &invalid); err == nil || invalid != nil {
			t.Fatal("unexpected reply content accepted", raw)
		}
	}
	// Stop before decoding any additional block, including untrusted fields.
	var oversized sessionReplyContent
	if err := json.Unmarshal([]byte("["+strings.Repeat("{},", 1<<16)+`{"unknown":true}]`), &oversized); err == nil || err.Error() != "too many reply blocks" || oversized != nil {
		t.Fatal("decoder did not enforce the block limit", err)
	}
	var in struct {
		Content sessionReplyContent `json:"content"`
	}
	if err := json.Unmarshal([]byte(`{"content":[{}],"content":[{}]}`), &in); err == nil {
		t.Fatal("accepted repeated content")
	}
}
