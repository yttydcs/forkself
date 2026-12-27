package sessions

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"
)

func TestReviewDocumentPosition(t *testing.T) {
	const point = `"x":0.25,"y":0.75,"width":0,"height":0`
	const box = `"x":0.25,"y":0.75,"width":0.5,"height":0.25`
	check := func(position, document string, want bool) {
		t.Helper()
		raw := `{` + position + `,"document":` + document + `}`
		var region ReviewRegion
		if err := json.Unmarshal([]byte(raw), &region); err != nil {
			t.Fatal(err)
		}
		if region.valid() != want {
			t.Fatalf("expected valid=%t for %s", want, raw)
		}
	}
	const pdf = `{"kind":"pdf","page":1}`
	const slide = `{"kind":"pptx","page":1000000}`
	const word = `{"kind":"docx","block":1,"excerpt":"第一段"}`
	const sheet = `{"kind":"xlsx","sheet":"Monthly","cell":"XFD1048576"}`
	const source = `{"kind":"source","line":7,"excerpt":"let ready = true"}`
	const web = `{"kind":"web","viewport":{"width":1024,"height":800,"scrollX":0,"scrollY":1200}}`
	for _, doc := range []string{pdf, slide, word, sheet, source, web} {
		check(point, doc, true)
		check(box, doc, doc == pdf || doc == slide || doc == web)
		check(strings.Replace(box, `"height":0.25`, `"height":0.3`, 1), doc, false)
		check(point+`,"model":{"point":[0,0,0],"yaw":0,"pitch":0,"zoom":1}`, doc, false)
	}
	for _, doc := range []string{
		`{"kind":"source","line":0}`, `{"kind":"source","line":1048578}`, `{"kind":"source","line":1,"page":1}`,
		`{"kind":"web"}`, `{"kind":"web","viewport":{"width":1,"height":1,"scrollY":-1}}`,
		`{"kind":"web","viewport":{"width":16385,"height":1}}`, `{"kind":"web","viewport":{"height":1}}`,
		`{"kind":"pdf","page":1,"line":4}`, `{"kind":"docx","block":1,"viewport":{}}`,
		`{}`, `{"kind":"pdf"}`, `{"kind":"pdf","page":0}`, `{"kind":"pptx","page":-1}`,
		`{"kind":"pptx","page":1000001}`, `{"kind":"pdf","page":1,"excerpt":"x"}`,
		`{"kind":"pdf","page":1,"cell":"A1"}`, `{"kind":"docx","block":0}`,
		`{"kind":"docx","block":1000001}`, `{"kind":"docx","block":1,"page":0}`,
		`{"kind":"docx","block":1,"excerpt":"a\nb"}`, `{"kind":"xls","sheet":"X","cell":"A1"}`,
		`{"kind":"xlsx","sheet":"","cell":"A1"}`, `{"kind":"xlsx","sheet":"X\t","cell":"A1"}`,
		`{"kind":"xlsx","sheet":"X","cell":"A1","block":1}`, `{"kind":"xlsx","cell":"A1"}`,
	} {
		check(point, doc, false)
	}
	for _, ref := range []string{"", "A", "AA0", "A001", "1", "$A$1", "a1", "XFE1", "AAAA1", "B1048577", "A1:B1", "A+1", "A1 "} {
		check(point, strings.Replace(sheet, "XFD1048576", ref, 1), false)
	}
	for _, n := range []int{0, 1} {
		check(point, fmt.Sprintf(`{"kind":"xlsx","sheet":%q,"cell":"AA1"}`, strings.Repeat("月", 64+n)), n == 0)
		check(point, fmt.Sprintf(`{"kind":"docx","block":1000000,"excerpt":%q}`, strings.Repeat("📖", 240+n)), n == 0)
	}
}

func TestReviewModelPosition(t *testing.T) {
	const input = `{"x":0.75,"y":0.2,"width":0,"height":0,"model":{"point":[-1.001,0,0.2],"yaw":0,"pitch":0,"zoom":0.25}}`
	check := func(raw string, want bool) {
		t.Helper()
		var p ReviewRegion
		if err := json.Unmarshal([]byte(raw), &p); err != nil {
			t.Fatal(err)
		}
		if p.valid() != want {
			t.Fatalf("expected valid=%t for %s", want, raw)
		}
	}
	check(input, true)
	for _, c := range [][2]string{
		{`"width":0,"height":0`, `"width":0.1,"height":0.1`},
		{"[-1.001,0,0.2]", "[]"}, {"[-1.001,0,0.2]", "[0,0,0,0]"},
		{"-1.001", "null"}, {"-1.001", "-1.002"},
		{`"yaw":0,`, ""}, {`"pitch":0,`, ""}, {`,"zoom":0.25`, ""},
		{`"yaw":0`, `"yaw":3.142`}, {`"pitch":0`, `"pitch":-1.571`},
		{"0.25", "0.249"}, {"0.25", "8.01"},
	} {
		check(strings.Replace(input, c[0], c[1], 1), false)
	}
}
