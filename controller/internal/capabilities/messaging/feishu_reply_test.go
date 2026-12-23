package messaging

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"

	"github.com/yttydcs/forkself/controller/internal/testkit"
)

func TestFeishuReplyMedia(t *testing.T) {
	image := []byte("\x89PNG\r\n\x1a\n...")
	video := []byte("\x00\x00\x00\x10ftypmp42\x00\x00\x00\x00")
	audio := []byte("OggS\x00...OpusHead...")
	for _, tc := range []struct {
		name, form, field, uploadType, msgType, key string
		raw                                         []byte
	}{
		{"image", "images", "image", "message", "image", "image_key", image},
		{"video", "files", "file", "mp4", "media", "file_key", video},
		{"audio", "files", "file", "opus", "audio", "file_key", audio},
		{"file", "files", "file", "stream", "file", "file_key", []byte("test")},
	} {
		t.Run(tc.name, func(t *testing.T) {
			parts, err := prepareReply([]ContentBlock{{Type: tc.name, AssetID: "asset_demo"}}, func(block ContentBlock, remaining int64) (string, []byte, error) {
				if remaining != ReplyMaxMediaBytes || block.AssetID != "asset_demo" {
					t.Fatal("wrong asset budget")
				}
				return "demo.bin", tc.raw, nil
			})
			if err != nil {
				t.Fatal(err)
			}
			calls := 0
			s := feishuTestServer(func(r *http.Request) (*http.Response, error) {
				calls++
				if r.Method != "POST" || r.URL.Scheme != "https" || r.URL.Host != "open.feishu.cn" {
					t.Fatal("invalid endpoint")
				}
				if calls == 1 && r.URL.Path == "/open-apis/auth/v3/tenant_access_token/internal" {
					return testkit.HTTPResponse(200, `{"code":0,"tenant_access_token":"token"}`)
				}
				if r.Header.Get("Authorization") != "Bearer token" {
					t.Fatal("wrong provider credential")
				}
				if calls == 2 && r.URL.Path == "/open-apis/im/v1/"+tc.form {
					if err := r.ParseMultipartForm(1 << 20); err != nil {
						t.Fatal(err)
					}
					defer r.MultipartForm.RemoveAll()
					file, head, err := r.FormFile(tc.field)
					if err != nil {
						t.Fatal(err)
					}
					defer file.Close()
					data, err := io.ReadAll(file)
					if err != nil || !bytes.Equal(data, tc.raw) || head.Filename != "demo.bin" || r.FormValue(tc.field+"_type") != tc.uploadType {
						t.Fatal("unexpected upload")
					}
					return testkit.HTTPResponse(200, `{"code":0,"data":{"`+tc.key+`":"uploaded_id"}}`)
				}
				if calls != 3 || r.URL.RequestURI() != "/open-apis/im/v1/messages/om_original/reply" {
					t.Fatal("unexpected send", r.URL)
				}
				var body map[string]string
				if json.NewDecoder(r.Body).Decode(&body) != nil || body["msg_type"] != tc.msgType || body["content"] != `{"`+tc.key+`":"uploaded_id"}` || len(body) != 3 {
					t.Fatal("unexpected reply payload", body)
				}
				return testkit.HTTPResponse(200, `{"code":0,"data":{"message_id":"om_sent"}}`)
			})
			id, err := s.sendFeishuReply(t.Context(), ChannelConfig{AppID: "app", AppSecret: "secret"}, ChannelMessage{To: "reply:om_original"}, "send_demo", parts)
			if err != nil || id != "om_sent" || calls != 3 {
				t.Fatal("unexpected result", err, id, calls)
			}
		})
	}
}

func TestFeishuReplyFormats(t *testing.T) {
	blocks := []ContentBlock{{Type: "text", Text: "intro"}, {Type: "markdown", Text: "**hello**"}, {Type: "image", AssetID: "asset_demo"}}
	parts, err := prepareReply(blocks, func(ContentBlock, int64) (string, []byte, error) {
		return "test.png", []byte("\x89PNG\r\n\x1a\n..."), nil
	})
	if err != nil {
		t.Fatal(err)
	}
	got, err := feishuReplyPayload(parts, []string{"", "", "img_demo"})
	if err != nil || string(got) != `{"content":{"zh_cn":{"content":[[{"tag":"text","text":"intro"}],[{"tag":"md","text":"**hello**"}],[{"image_key":"img_demo","tag":"img"}]]}},"msg_type":"post"}` {
		t.Fatal("bad post", string(got), err)
	}
	raw := json.RawMessage(`{"msg_type":"interactive","card":{"elements":[{"tag":"markdown","content":"**result**"},{"tag":"hr"}]}}`)
	parts, err = prepareReply([]ContentBlock{{Type: "native", Provider: "feishu", Payload: raw}}, nil)
	if err != nil || len(parts) != 1 || parts[0].value != string(raw) {
		t.Fatal("bad card", err)
	}
	for _, bad := range [][]ContentBlock{
		nil, make([]ContentBlock, 17),
		{{Type: "text", Text: strings.Repeat("a", ReplyMaxTextBytes+1)}},
		{{Type: "markdown", Text: "![x](https://example.test/img)"}},
		{{Type: "markdown", Text: "<at user_id=all>hi</at>"}},
		{{Type: "interaction", InteractionID: "intr_demo"}},
		{{Type: "native", Provider: "other", Payload: raw}},
		{{Type: "native", Provider: "feishu", Payload: json.RawMessage(`{"msg_type":"interactive","card":{"elements":[{"tag":"button","content":"allow"}]}}`)}},
		{{Type: "native", Provider: "feishu", Payload: json.RawMessage(`{"msg_type":"interactive","card":{"elements":[{"tag":"markdown","content":"[press](https://example.test)"}]}}`)}},
		{{Type: "native", Provider: "feishu", Payload: json.RawMessage(`{"msg_type":"interactive","card":{"elements":[{"tag":"markdown","content":"bad","value":{"interactionId":"intr_demo"}}]}}`)}},
		{{Type: "native", Provider: "feishu", Payload: json.RawMessage(`{"msg_type":"interactive","receive_id":"other","card":{"elements":[{"tag":"hr"}]}}`)}},
		{{Type: "text", Text: "Bearer private-token"}},
		{{Type: "image", AssetID: "asset_id", ContentBase64: "YWJj"}},
		{{Type: "file", AssetID: "asset_id"}, {Type: "text", Text: "extra"}},
		{{Type: "audio", AssetID: "asset_id"}},
	} {
		if _, err := prepareReply(bad, func(ContentBlock, int64) (string, []byte, error) { return "fake.bin", []byte("not media"), nil }); err == nil {
			t.Fatal("accepted invalid reply")
		}
	}
}

func TestFeishuReplyUploadRedactsFailure(t *testing.T) {
	s := feishuTestServer(func(r *http.Request) (*http.Response, error) {
		if strings.HasSuffix(r.URL.Path, "/internal") {
			return testkit.HTTPResponse(200, `{"code":0,"tenant_access_token":"fixture-token"}`)
		}
		if r.URL.Path != "/open-apis/im/v1/files" {
			t.Fatal("sent after failed upload")
		}
		return testkit.HTTPResponse(403, `{"msg":"private-error"}`)
	})
	_, err := s.sendFeishuReply(t.Context(), ChannelConfig{}, ChannelMessage{To: "om_original"}, "send_demo", []replyPart{{kind: "file", value: "a.txt", data: []byte("data")}})
	if err == nil || strings.Contains(err.Error(), "private") || strings.Contains(err.Error(), "fixture-token") {
		t.Fatal(err)
	}
}

func TestFeishuSessionOutboundPayload(t *testing.T) {
	for _, v := range []string{
		`{"msg_type":"text","content":{"text":"hello"}}`,
		`{"msg_type":"post","content":{"zh_cn":{"title":"sample","content":[[{"tag":"md","text":"**summary**"}],[{"tag":"text","text":"done"}]]}}}`,
		`{"msg_type":"interactive","card":{"elements":[{"tag":"markdown","content":"Result"}]}}`,
	} {
		raw, err := staticFeishuSessionPayload([]byte(v))
		if err != nil || !json.Valid(raw) {
			t.Error("valid payload rejected", err)
		}
	}
	for _, v := range []string{
		`{"msg_type":"text","content":{"text":"x"},"receive_id":"untrusted"}`,
		`{"msg_type":"text","content":{"text":"<at user_id=all>hi</at>"}}`,
		`{"msg_type":"post","content":{"zh_cn":{"content":[[{"tag":"img","image_key":"private"}]]}}}`,
		`{"msg_type":"post","content":{"zh_cn":{"content":[[{"tag":"text","text":"hello","url":"https://example.test/"}]]}}}`,
		`{"msg_type":"interactive","card":{"elements":[{"tag":"action","actions":[{"tag":"button","value":{"interactionId":"fake"}}]}]}}`,
		`{"msg_type":"interactive","content":{"elements":[{"tag":"button"}]}}`,
		`{"msg_type":"file","content":{"file_key":"foreign"}}`,
	} {
		if _, err := staticFeishuSessionPayload([]byte(v)); err == nil {
			t.Error("unsafe outbound payload accepted")
		}
	}
}
