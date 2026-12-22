package platform

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
	"unicode"
)

const (
	maxFetchedAttachmentBytes = 64 << 20
	maxInlinePreviewBytes     = 16 << 20
)

var (
	errAttachmentRequest = errors.New("附件请求无效，请重新打开原会话中的文件链接。")
	errAttachmentPrivate = errors.New("附件路径不在允许范围内，或文件可能包含敏感信息，已拒绝读取。")
	errAttachmentFormat  = errors.New("不支持此附件格式，或文件内容与扩展名不符。")
	errAttachmentUpload  = errors.New("附件上传失败，请检查设备连接和文件大小后重试。")
)

func fetchedAttachmentType(ext string) string {
	switch ext {
	case ".json", ".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx", ".py", ".go", ".rs", ".java",
		".c", ".cpp", ".h", ".hpp", ".css", ".html", ".htm", ".xml", ".sql", ".yaml", ".yml",
		".toml", ".log", ".sh", ".ps1", ".vue", ".mdx", ".ini", ".jsonl", ".ndjson", ".markdown",
		".bash", ".rb", ".php", ".kt", ".swift", ".scss", ".less":
		return "text/plain"
	case ".mp3":
		return "audio/mpeg"
	case ".wav":
		return "audio/wave"
	case ".ogg":
		return "application/ogg"
	case ".mp4":
		return "video/mp4"
	case ".webm":
		return "video/webm"
	default:
		return autoDeliveryType(ext)
	}
}

var (
	unixSystemPath           = regexp.MustCompile(`(?i)^/(?:bin|boot|dev|etc|lib(?:32|64)?|proc|run|sbin|sys|usr/(?:bin|sbin|lib|lib64)|(?:private/)?var/(?:db|log|run)|private/etc|system|library)(?:/|$)`)
	windowsSystemPath        = regexp.MustCompile(`(?i)^/(?:windows|program files(?: \(x86\))?|programdata|system volume information|\$recycle\.bin)(?:/|$)`)
	privateAttachmentPath    = regexp.MustCompile(`(?i)(?:^|[./_-])(?:auth|oauth|env|passwd|shadow|netrc|ssh|kubeconfig|id_rsa|id_ed25519|privatekey|accesskey|accesstoken|refreshtoken|clientsecret|serviceaccount|keystore)(?:[./_-]|$)`)
	attachmentURLCredentials = regexp.MustCompile(`://[^\s/:]+:[^\s/]+@`)
	attachmentToken          = regexp.MustCompile(`^(?:bearer\s+[a-z0-9._~+/-]{8,}|(?:sk-|gh[pousr]_|github_pat_)[a-z0-9_-]{16,})`)
)

// Logs, source files and config exports can carry credentials even if renamed.
// Search for literal prefixes before applying a pattern on large text files.
func containsAttachmentCredentials(data []byte) bool {
	lower := bytes.ToLower(data)
	if bytes.Contains(lower, []byte("private key-----")) || attachmentURLCredentials.Match(lower) {
		return true
	}
	for _, marker := range []string{"password", "passwd", "secret", "secretkey", "secret_key", "apikey", "api_key", "api-key",
		"accesskey", "access_key", "access-key", "access_key_id", "privatekey", "private_key", "private-key",
		"token", "auth", "authorization", "credentials", "cookie"} {
		for rest := lower; ; {
			_, tail, found := bytes.Cut(rest, []byte(marker))
			if !found {
				break
			}
			rest = bytes.TrimLeft(tail, "\"' \t\r\n")
			if len(rest) > 0 && (rest[0] == ':' || rest[0] == '=') {
				return true
			}
		}
	}
	for _, marker := range []string{"bearer", "sk-", "gh", "github_pat_"} {
		for rest := lower; ; {
			i := bytes.Index(rest, []byte(marker))
			if i < 0 {
				break
			}
			if attachmentToken.Match(rest[i:]) {
				return true
			}
			rest = rest[i+len(marker):]
		}
	}
	return false
}

func systemAttachmentLocation(path string) bool {
	if volume := filepath.VolumeName(path); volume != "" {
		return windowsSystemPath.MatchString(filepath.ToSlash(path[len(volume):]))
	}
	return unixSystemPath.MatchString(path)
}

func validFetchDirectory(cwd string) bool {
	volume := filepath.VolumeName(cwd)
	if !filepath.IsAbs(cwd) || !autoDeliveryLocalVolume(volume+string(filepath.Separator)) {
		return false
	}
	dir := filepath.ToSlash(cwd[len(volume):])
	if strings.ContainsFunc(dir, unicode.IsControl) ||
		strings.Contains(dir, ":") || filepath.Separator == '\\' && strings.Contains(dir, "~") {
		return false
	}
	for part := range strings.SplitSeq(dir, "/") {
		if strings.HasSuffix(part, " ") || part != "." && strings.HasSuffix(part, ".") {
			return false
		}
	}
	cwd = filepath.Clean(cwd)
	return !systemAttachmentLocation(cwd) && !privateAttachmentPath.MatchString(dir) &&
		!sensitiveDeliveryName(dir) && autoDeliveryWorkspace(cwd)
}

// A history command has no live session. Pin its original cwd against the
// same configured Harness roots as workspace reads before opening any file.
func (r *Runtime) fetchedAttachmentParent(cwd, base, rel string) (*os.Root, error) {
	parent, err := r.workspaceRoot(cwd)
	if err != nil {
		return nil, err
	}
	if info, err := parent.Stat("."); err != nil || autoDeliveryHidden(info) {
		parent.Close()
		return nil, errAttachmentPrivate
	}
	if base == cwd {
		return deliverySubdirectory(parent, filepath.Dir(rel))
	}
	// autoDeliveryRoot allows only the matching Antigravity native output
	// directory as an exception to the workspace boundary.
	parent.Close()
	return autoDeliveryParent(base, filepath.Dir(rel))
}

func (r *Runtime) readFetchedAttachment(p map[string]any) (string, []byte, error) {
	if payloadKeys(p, "sessionId", "sourceEventId", "cwd", "harnessId", "nativeSessionId", "destination", "name", "maxBytes", "markdownDestination", "markdownHash", "markdownAssetId", "inlinePreview") != nil {
		return "", nil, errAttachmentRequest
	}
	for _, key := range []string{"sessionId", "sourceEventId", "nativeSessionId"} {
		if raw, present := p[key]; present {
			if id, ok := raw.(string); !ok || len(id) > 4096 || strings.ContainsFunc(id, unicode.IsControl) {
				return "", nil, errAttachmentRequest
			}
		}
	}
	var limit int64
	raw, err := json.Marshal(p["maxBytes"])
	if err != nil || json.Unmarshal(raw, &limit) != nil || limit <= 0 || limit > maxFetchedAttachmentBytes {
		return "", nil, errAttachmentRequest
	}
	inline, isBool := p["inlinePreview"].(bool)
	if _, present := p["inlinePreview"]; present && !isBool {
		return "", nil, errAttachmentRequest
	}
	if inline {
		limit = min(limit, maxInlinePreviewBytes)
	}
	cwd := filepath.FromSlash(stringValue(p, "cwd"))
	harness := stringValue(p, "harnessId")
	name := stringValue(p, "name")
	destination := stringValue(p, "destination")
	if !safeID.MatchString(harness) || !validDeliveryName(name) || strings.Contains(destination, "#") || len(destination) > 4096 {
		return "", nil, errAttachmentRequest
	}
	path, ok := autoDeliveryPath(destination)
	if !ok || !validFetchDirectory(cwd) {
		return "", nil, errAttachmentPrivate
	}
	cwd = filepath.Clean(cwd)
	var markdownBase string
	_, hasMarkdown := p["markdownDestination"]
	_, hasHash := p["markdownHash"]
	_, hasAsset := p["markdownAssetId"]
	markdownImage := hasMarkdown || hasHash || hasAsset
	if inline || markdownImage {
		// readDeliveryFile also checks the signature against this extension.
		switch strings.ToLower(filepath.Ext(path)) {
		case ".png", ".jpg", ".jpeg", ".gif", ".webp":
		default:
			return "", nil, errAttachmentFormat
		}
	}
	if markdownImage {
		markdownBase, path, err = r.resolveMarkdownImage(p, cwd, path)
		if err != nil {
			return "", nil, err
		}
	}
	base, rel, ok := autoDeliveryRoot(cwd, harness, stringValue(p, "nativeSessionId"), path)
	if !ok || markdownBase != "" && base != markdownBase {
		return "", nil, errAttachmentPrivate
	}
	if name != filepath.Base(rel) {
		return "", nil, errAttachmentRequest
	}
	return r.readFetchedFile(cwd, base, rel, limit)
}

func (r *Runtime) readFetchedFile(cwd, base, rel string, limit int64) (string, []byte, error) {
	name := filepath.Base(rel)
	if !validDeliveryName(name) || systemAttachmentLocation(filepath.Join(base, rel)) || privateAttachmentPath.MatchString(filepath.ToSlash(rel)) {
		return "", nil, errAttachmentPrivate
	}
	mediaType := fetchedAttachmentType(strings.ToLower(filepath.Ext(name)))
	if mediaType == "" {
		return "", nil, errAttachmentFormat
	}

	parent, err := r.fetchedAttachmentParent(cwd, base, rel)
	if err != nil {
		return "", nil, errAttachmentPrivate
	}
	defer parent.Close()
	_, data, err := readDeliveryFile(parent, name, mediaType, limit, nil)
	switch err {
	case nil:
	case errAutoDeliveryPath:
		return "", nil, errAttachmentPrivate
	case errAutoDeliveryType:
		return "", nil, errAttachmentFormat
	case errAutoDeliverySize:
		return "", nil, errors.New("附件超过设备或平台允许的文件大小。")
	default:
		return "", nil, errors.New("附件不存在、不可读取或读取时已变化，请在原设备确认文件后重试。")
	}
	if mediaType == "text/plain" {
		if !strings.HasPrefix(http.DetectContentType(data), "text/") || bytes.IndexFunc(data, func(r rune) bool {
			return unicode.IsControl(r) && r != '\n' && r != '\r' && r != '\t' && r != '\f'
		}) >= 0 {
			return "", nil, errAttachmentFormat
		}
		if containsAttachmentCredentials(data) {
			return "", nil, errAttachmentPrivate
		}
	}
	return name, data, nil
}

func (r *Runtime) fetchAttachment(c Command) (map[string]any, error) {
	name, data, err := r.readFetchedAttachment(c.Payload)
	if err != nil {
		return nil, err
	}
	assetID, err := r.client.uploadFetchedAttachment(r.ctx, c.ID, name, data)
	if err != nil {
		return nil, err
	}
	return map[string]any{"assetId": assetID}, nil
}

// The file bypasses the 1 MiB command transport and never enters the outbox.
func (c *Client) uploadFetchedAttachment(ctx context.Context, commandID, name string, data []byte) (string, error) {
	if !safeID.MatchString(commandID) || !validDeliveryName(name) || len(data) > maxFetchedAttachmentBytes {
		return "", errAttachmentRequest
	}
	body, err := json.Marshal(struct {
		Name    string `json:"name"`
		Content []byte `json:"contentBase64"`
	}{name, data})
	if err != nil {
		return "", errAttachmentUpload
	}
	var response struct {
		Attachment struct {
			AssetID string `json:"assetId"`
		} `json:"attachment"`
	}
	_, token := c.store.Credentials()
	scoped, transport := *c, *c.http
	transport.Timeout = 45 * time.Second
	scoped.http = &transport
	if err := scoped.requestJSON(ctx, http.MethodPost, "/node/commands/"+commandID+"/attachment", token, body, &response); err != nil || !safeID.MatchString(response.Attachment.AssetID) {
		return "", errAttachmentUpload
	}
	return response.Attachment.AssetID, nil
}
