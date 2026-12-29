package controlhttp

import (
	"testing"

	"github.com/yttydcs/forkself/controller/internal/control/sessions"
)

func TestReviewDocumentType(t *testing.T) {
	for _, tc := range []struct {
		name, mediaType, kind string
		allowed               bool
	}{
		{"report", "application/pdf", "pdf", true},
		{"report.pdf", "application/zip", "pdf", false},
		{"draft.DOCX", "application/zip", "docx", true},
		{"draft.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "docx", true},
		{"slides.pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation", "pptx", true},
		{"book.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "xlsx", true},
		{"book.xlsx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "xlsx", false},
		{"book.xlsx", "application/octet-stream", "xlsx", false},
		{"book.xlsx", "application/zip", "pptx", false},
		{"other.zip", "application/zip", "docx", false},
		{"report.pdf", "application/pdf", "docx", false},
		{"unknown.xml", "application/zip", "xml", false},
		{"image.png", "image/png", "xlsx", false},
		{"index.HTML", "text/plain", "web", true},
		{"index.html", "application/octet-stream", "web", true},
		{"index.html", "text/html", "source", true},
		{"report.md", "text/plain", "source", true},
		{"data.json", "application/json", "source", true},
		{"index.vue", "text/html", "web", false},
		{"index.html", "image/png", "web", false},
		{"data.json", "application/json", "web", false},
		{"diagram.svg", "image/svg+xml", "source", true},
		{"diagram.svg", "application/octet-stream", "source", false},
		{"report.pdf", "application/pdf", "source", false},
	} {
		file := sessions.Attachment{Name: tc.name, MediaType: tc.mediaType, Size: 200, Previewable: tc.mediaType == "image/png"}
		in := sessions.ReviewNoteInput{Region: &sessions.ReviewRegion{Document: &sessions.ReviewDocumentPosition{Kind: tc.kind}}}
		if err := validateReviewAnchor(file, in); (err == nil) != tc.allowed {
			t.Errorf("%s (%s) with %s anchor, expected allowed=%t, got %v", tc.name, tc.mediaType, tc.kind, tc.allowed, err)
		}
	}
}

func TestReviewElementRequiresScreenshot(t *testing.T) {
	const body = `{"text":"Move","region":{"x":0,"y":0,"width":1,"height":1,"element":{"tag":"button"}}}`
	var in sessions.ReviewNoteInput
	if err := decode([]byte(body), &in); err != nil {
		t.Fatal(err)
	}
	image := sessions.Attachment{Name: "screenshot.png", MediaType: "image/png", Previewable: true}
	if err := validateReviewAnchor(image, in); err != nil {
		t.Fatal(err)
	}
	for _, file := range []sessions.Attachment{
		{Name: "asset.svg", MediaType: "image/svg+xml", Size: 123},
		{Name: "page.html", MediaType: "text/html", Size: 123},
		{Name: "image.png", MediaType: "application/pdf", Previewable: true},
	} {
		if err := validateReviewAnchor(file, in); err == nil {
			t.Errorf("accepted element on %s", file.MediaType)
		}
	}
	if err := decode([]byte(`{"region":{"element":{"tag":"a","href":"https://example.test/"}}}`), &in); err == nil {
		t.Fatal("unexpected element attributes should not be stored")
	}
}

func TestReviewDocumentExcludesOtherAnchors(t *testing.T) {
	file := sessions.Attachment{Name: "report.pdf", MediaType: "application/pdf"}
	for _, raw := range []string{
		`{"region":{"document":{"kind":"pdf","page":1}},"quote":"another anchor"}`,
		`{"region":{"document":{"kind":"pdf","page":1},"model":{"point":[0,0,0],"yaw":0,"pitch":0,"zoom":1}}}`,
		`{"region":{"document":{"kind":"pdf","page":1.25}}}`,
		`{"region":{"document":{"kind":"pdf","page":1,"url":"https://example.org"}}}`,
	} {
		var in sessions.ReviewNoteInput
		if err := decode([]byte(raw), &in); err == nil && validateReviewAnchor(file, in) == nil {
			t.Errorf("accepted invalid document anchor %s", raw)
		}
	}
	if err := validateReviewAnchor(file, sessions.ReviewNoteInput{Quote: "plain quotation"}); err != nil {
		t.Fatal(err)
	}
}
