package messaging

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/yttydcs/forkself/controller/internal/testkit"
)

func TestFeishuInboundContent(t *testing.T) {
	post := feishuMessage{Type: "post", Content: `{"en_us":{"title":"A"},"zh_cn":{"title":"进展","content":[[{"tag":"a","text":"链接","href":"https://example.test/info"},{"tag":"img","image_key":"img_private"},{"tag":"text","text":"看完这张图"}],[{"tag":"media","file_key":"file_private","file_name":"../unsafe.mp4"},{"tag":"a","href":"file:///private"}]]}}`}
	blocks, keys := feishuMessageContent(post, "", "")
	if len(blocks) != 4 || blocks[0].Text != "进展\n链接 https://example.test/info" || blocks[1].Type != "image" || keys[1] != "img_private" ||
		blocks[2].Text != "看完这张图\n" || blocks[3].Type != "video" || keys[3] != "file_private" || blocks[3].Name != "" {
		t.Fatalf("misordered content: %+v", blocks)
	}
	raw, err := json.Marshal(blocks)
	if err != nil || strings.Contains(string(raw), "private") {
		t.Fatalf("unsafe public content %s", raw)
	}
	for typ, want := range map[string]string{"image": "image", "file": "file", "audio": "audio", "media": "video"} {
		blocks, keys = feishuMessageContent(feishuMessage{Type: typ, Content: `{"file_key":"file_1","image_key":"img_1","file_name":"note.mp4"}`}, "", "")
		key := "file_1"
		if typ == "image" {
			key = "img_1"
		}
		if len(blocks) != 1 || blocks[0].Type != want || keys[0] != key {
			t.Fatal(typ, blocks, keys)
		}
	}
}

func TestFeishuInboundDownload(t *testing.T) {
	ctx := t.Context()
	media := &FeishuInbound{messageID: "om_origin", keys: map[int]string{0: "img_private", 1: "file_private"}, Blocks: []ContentBlock{{Type: "image"}, {Type: "file"}}}
	var auth, downloads int
	const image = "\x89PNG\r\n\x1a\npreview"
	body := image
	status := 200
	s := feishuTestServer(func(r *http.Request) (*http.Response, error) {
		if r.URL.Host != "open.feishu.cn" || r.URL.Scheme != "https" {
			t.Fatalf("unexpected destination %s", r.URL.Host)
		}
		if r.Method == "POST" {
			auth++
			return testkit.HTTPResponse(200, `{"code":0,"tenant_access_token":"private-token"}`)
		}
		downloads++
		if r.Method != "GET" || r.Header.Get("Authorization") != "Bearer private-token" ||
			(r.URL.RequestURI() != "/open-apis/im/v1/messages/om_origin/resources/img_private?type=image" &&
				r.URL.RequestURI() != "/open-apis/im/v1/messages/om_origin/resources/file_private?type=file") {
			t.Error("wrong resource request")
		}
		res, err := testkit.HTTPResponse(status, body)
		res.Header = http.Header{"Location": {"https://example.test/private"}}
		return res, err
	})
	for i := range media.Blocks {
		data, err := s.DownloadFeishuAttachment(ctx, media, i, int64(len(image)))
		if err != nil || string(data) != image {
			t.Fatalf("download %d: %v", i, err)
		}
	}
	if auth != 1 || downloads != 2 {
		t.Fatalf("auth=%d downloads=%d", auth, downloads)
	}
	checkFailure := func(limit int64) {
		t.Helper()
		data, err := s.DownloadFeishuAttachment(ctx, media, 0, limit)
		if err == nil || len(data) > 0 || strings.Contains(err.Error(), "private") {
			t.Fatalf("unsafe failure %v %s", err, data)
		}
	}
	checkFailure(int64(len(body) - 1))
	body = "private response"
	for _, status = range []int{200, 302, 403, 429, 500} {
		checkFailure(256)
	}
	media.keys[0] = "../private"
	checkFailure(256)
	if downloads != 8 || auth != 1 {
		t.Fatalf("unexpected calls %d %d", downloads, auth)
	}
}
