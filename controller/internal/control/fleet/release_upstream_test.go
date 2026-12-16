package fleet

import (
	"net/url"
	"strings"
	"testing"
)

func TestNodeAssetNamesAndChecksums(t *testing.T) {
	base, err := url.Parse("https://mirror.example/releases/v1/")
	if err != nil {
		t.Fatal(err)
	}
	mirror := nodeMirrorAssets(base)
	for _, name := range binaryNames {
		for _, prefix := range []string{"forkself-node-", "ai-builder-node-", ""} {
			filename := prefix + name
			sums := map[string]string{filename: strings.Repeat("a", 64)}
			if got := nodeAssetName(name, sums, mirror); got != filename || mirror[got] != base.JoinPath(filename).String() {
				t.Fatalf("cannot resolve %s", filename)
			}
		}
		sums := map[string]string{"forkself-node-" + name: "new", "ai-builder-node-" + name: "old"}
		if got := nodeAssetName(name, sums, mirror); got != "forkself-node-"+name {
			t.Fatalf("wrong preferred name %q", got)
		}
		if got := nodeAssetName(name, sums, map[string]string{name: mirror[name]}); got != "" {
			t.Fatal("mismatched asset and checksum names")
		}
	}
}
