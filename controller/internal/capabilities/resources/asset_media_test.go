package resources

import (
	"bytes"
	"encoding/binary"
	"strings"
	"testing"
)

func triangleGLB(json string) []byte {
	for len(json)%4 != 0 {
		json += " "
	}
	raw := make([]byte, 20+len(json)+8+36)
	put := binary.LittleEndian.PutUint32
	copy(raw, "glTF")
	put(raw[4:], 2)
	put(raw[8:], uint32(len(raw)))
	put(raw[12:], uint32(len(json)))
	copy(raw[16:], "JSON"+json)
	bin := raw[20+len(json):]
	put(bin, 36)
	copy(bin[4:], "BIN\x00")
	put(bin[8+12:], 0x3f800000)
	put(bin[8+28:], 0x3f800000)
	return raw
}

func TestModelAssetType(t *testing.T) {
	const doc = `{"asset":{"version":"2.0"},"buffers":[{"byteLength":36}],"bufferViews":[{"buffer":0,"byteLength":36}],"accessors":[{"bufferView":0,"componentType":5126,"count":3,"type":"VEC3","min":[0,0,0],"max":[1,1,0]}],"meshes":[{"primitives":[{"attributes":{"POSITION":0}}]}],"nodes":[{"mesh":0}],"scenes":[{"nodes":[0]}]}`
	glb := triangleGLB(doc)
	glbWithImage := triangleGLB(strings.Replace(doc, `"buffers"`, `"images":[{"bufferView":0,"mimeType":"image/png"}],"buffers"`, 1))
	if !embeddedGLB(glbWithImage) {
		t.Fatal("GLB using an internal image view rejected")
	}
	stl := make([]byte, 84+50)
	stl[80] = 1
	binary.LittleEndian.PutUint32(stl[84+24:], 0x3f800000)
	binary.LittleEndian.PutUint32(stl[84+40:], 0x3f800000)
	for name, file := range map[string][]byte{"样本.GLB": glb, "part.stl": stl} {
		kind := AssetMediaType(name, file)
		if !ModelPreview(kind, int64(len(file))) || Previewable(kind) || ModelPreview(kind, maxModelBytes+1) {
			t.Fatalf("%q incorrectly classified as %q", name, kind)
		}
		for n := range len(file) {
			if ModelPreview(AssetMediaType(name, file[:n]), int64(len(file))) {
				t.Fatalf("truncated %q with %d bytes was accepted", name, n)
			}
		}
	}
	modified := func(offset int, value uint32) []byte {
		file := bytes.Clone(glb)
		binary.LittleEndian.PutUint32(file[offset:], value)
		return file
	}
	for _, bad := range [][]byte{
		stl, []byte("glTF"), modified(4, 1), modified(12, 0xfffffffc), modified(16, 0), modified(len(glb)-44, 0),
		triangleGLB(strings.Replace(doc, `"byteLength":36`, `"byteLength":36,"uri":"external.bin"`, 1)),
		triangleGLB(strings.Replace(doc, `"byteLength":36`, `"byteLength":32`, 1)),
		triangleGLB(strings.Replace(doc, `"buffers"`, `"images":[{"uri":"external.png"}],"buffers"`, 1)),
		triangleGLB(strings.Replace(doc, `"buffers"`, `"images":[{"bufferView":1}],"buffers"`, 1)),
		triangleGLB(strings.Replace(doc, `"buffers"`, "\"name\":\"\xff\",\"buffers\"", 1)),
		triangleGLB(doc + strings.Repeat(" ", 2<<20)),
	} {
		if embeddedGLB(bad) {
			t.Fatal("invalid or external glTF accepted")
		}
	}
	nonfinite := bytes.Clone(stl)
	binary.LittleEndian.PutUint32(nonfinite[84+16:], 0x7fc00000)
	for _, bad := range [][]byte{glb, []byte("solid ascii"), nonfinite, append(bytes.Clone(stl), 0), make([]byte, 134)} {
		if binarySTL(bad) {
			t.Fatal("invalid binary STL accepted")
		}
	}
	if got := AssetMediaType("other.txt", stl); got != "application/octet-stream" {
		t.Fatalf("unrelated upload misclassified: %s", got)
	}
}
