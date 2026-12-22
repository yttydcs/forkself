package controlhttp

import "testing"

func TestInlineImageRelay(t *testing.T) {
	var r inlineImageRelay
	closeA, closeB := r.subscribe("one"), r.subscribe("one")
	att, err := r.send("one", "chart.png", "image/png", []byte("abc"))
	if err != nil {
		t.Fatal(err)
	}
	closeA()
	if _, err := r.receive("one", "foreign"); err == nil {
		t.Fatal("accepted a different ACK")
	}
	if _, err := r.receive("two", att.AssetID); err == nil {
		t.Fatal("accepted another operation")
	}
	if img, err := r.receive("one", att.AssetID); err != nil || string(img.Content) != "abc" {
		t.Fatal("joined reader did not receive the image")
	}
	closeB()
	if len(r.entries) != 0 || r.bytes != 0 {
		t.Fatal("retained bytes with no viewer")
	}
	if _, err := r.send("one", "chart.png", "image/png", []byte("abc")); err == nil {
		t.Fatal("accepted a late image")
	}
}
