package platform

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"path/filepath"
	"strings"

	"github.com/yuin/goldmark"
	"github.com/yuin/goldmark/ast"
	"github.com/yuin/goldmark/text"
	"github.com/yuin/goldmark/util"
)

const maxFetchedMarkdownBytes = 1 << 20

// An image is authorized by the exact Markdown bytes already shown to the
// user. Resolve it relative to that file, never relative to a new session.
func (r *Runtime) resolveMarkdownImage(p map[string]any, cwd, imagePath string) (string, string, error) {
	source := stringValue(p, "markdownDestination")
	hash := stringValue(p, "markdownHash")
	if len(hash) != sha256.Size*2 || len(source) > 4096 || strings.Contains(source, "#") {
		return "", "", errAttachmentRequest
	}
	if _, present := p["markdownAssetId"]; present && !safeID.MatchString(stringValue(p, "markdownAssetId")) {
		return "", "", errAttachmentRequest
	}
	path, ok := autoDeliveryPath(source)
	if !ok {
		return "", "", errAttachmentPrivate
	}
	switch strings.ToLower(filepath.Ext(path)) {
	case ".md", ".markdown", ".mdx":
	default:
		return "", "", errAttachmentFormat
	}
	base, rel, ok := autoDeliveryRoot(cwd, stringValue(p, "harnessId"), stringValue(p, "nativeSessionId"), path)
	if !ok {
		return "", "", errAttachmentPrivate
	}
	_, body, err := r.readFetchedFile(cwd, base, rel, maxFetchedMarkdownBytes)
	if err != nil {
		return "", "", err
	}
	sum := sha256.Sum256(body)
	if hex.EncodeToString(sum[:]) != hash {
		return "", "", errors.New("原设备上的 Markdown 文件已变更，请重新获取文件后查看图片。")
	}
	if !markdownReferencesImage(body, stringValue(p, "destination")) {
		return "", "", errAttachmentRequest
	}
	if !filepath.IsAbs(imagePath) {
		// autoDeliveryPath rejected traversal before cleaning the image path.
		imagePath = filepath.Join(base, filepath.Dir(rel), imagePath)
	}
	return base, imagePath, nil
}

func markdownReferencesImage(body []byte, destination string) bool {
	tree := goldmark.DefaultParser().Parse(text.NewReader(body))
	found := false
	_ = ast.Walk(tree, func(n ast.Node, entering bool) (ast.WalkStatus, error) {
		if !entering {
			return ast.WalkContinue, nil
		}
		switch node := n.(type) {
		case *ast.Blockquote:
			return ast.WalkSkipChildren, nil
		case *ast.Image:
			ref, _, _ := strings.Cut(string(util.UnescapePunctuations(node.Destination)), "#")
			if ref == destination {
				found = true
				return ast.WalkStop, nil
			}
			// Nested Markdown in an image's alt text is not rendered as an image.
			return ast.WalkSkipChildren, nil
		}
		return ast.WalkContinue, nil
	})
	return found
}
