package sessions

import (
	"encoding/json"
	"strings"
	"testing"
)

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
