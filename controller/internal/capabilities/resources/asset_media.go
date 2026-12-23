package resources

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"math"
	"net/http"
	"path"
	"strings"
	"unicode/utf8"
)

const maxModelBytes = 16 << 20

func ModelPreview(mediaType string, size int64) bool {
	return size > 0 && size <= maxModelBytes && (mediaType == "model/gltf-binary" || mediaType == "model/stl")
}

// Text STL and glTF files with separate assets need a different renderer.
// Only promote verified single-file models, never an extension on its own.
func AssetMediaType(name string, data []byte) string {
	if len(data) <= maxModelBytes {
		switch strings.ToLower(path.Ext(name)) {
		case ".glb":
			if embeddedGLB(data) {
				return "model/gltf-binary"
			}
		case ".stl":
			if binarySTL(data) {
				return "model/stl"
			}
		}
	}
	return http.DetectContentType(data)
}

func binarySTL(data []byte) bool {
	const header, facet = 84, 50
	if len(data) < header+facet || (len(data)-header)%facet != 0 ||
		binary.LittleEndian.Uint32(data[80:]) != uint32((len(data)-header)/facet) {
		return false
	}
	for face := data[header:]; len(face) > 0; face = face[facet:] {
		// A normal followed by three vertices and a two-byte attribute.
		for i := 0; i < 48; i += 4 {
			v := float64(math.Float32frombits(binary.LittleEndian.Uint32(face[i:])))
			if math.IsNaN(v) || math.IsInf(v, 0) {
				return false
			}
		}
	}
	return true
}

func embeddedGLB(data []byte) bool {
	u32 := binary.LittleEndian.Uint32
	// Version 2 single-file models contain a JSON chunk then a padded BIN chunk.
	if len(data) < 32 || len(data)%4 != 0 || string(data[:4]) != "glTF" || u32(data[4:]) != 2 ||
		u32(data[8:]) != uint32(len(data)) || string(data[16:20]) != "JSON" {
		return false
	}
	n := u32(data[12:])
	// Match the dashboard's metadata budget before allocating JSON values.
	if n%4 != 0 || n > 2<<20 || n > uint32(len(data)-28) || !utf8.Valid(data[20:20+n]) {
		return false
	}
	bin := data[20+n:]
	if string(bin[4:8]) != "BIN\x00" || u32(bin) != uint32(len(bin)-8) {
		return false
	}
	var doc struct {
		Asset struct {
			Version string `json:"version"`
		} `json:"asset"`
		Buffers     json.RawMessage `json:"buffers"`
		Images      json.RawMessage `json:"images"`
		Meshes      []struct{}      `json:"meshes"`
		BufferViews []struct{}      `json:"bufferViews"`
	}
	if json.Unmarshal(data[20:20+n], &doc) != nil || doc.Asset.Version != "2.0" ||
		len(doc.Meshes) == 0 || len(doc.BufferViews) == 0 {
		return false
	}
	// Stream URI-bearing arrays so a large number of tiny objects cannot
	// inflate the metadata into an unbounded slice of structs.
	var buffer struct {
		ByteLength int             `json:"byteLength"`
		URI        json.RawMessage `json:"uri"`
	}
	buffers := json.NewDecoder(bytes.NewReader(doc.Buffers))
	if token, err := buffers.Token(); err != nil || token != json.Delim('[') ||
		buffers.Decode(&buffer) != nil || buffers.More() || buffer.URI != nil ||
		buffer.ByteLength < 1 || buffer.ByteLength > len(bin)-8 || len(bin)-8-buffer.ByteLength > 3 {
		return false
	}
	if doc.Images == nil {
		return true
	}
	images := json.NewDecoder(bytes.NewReader(doc.Images))
	if token, err := images.Token(); err != nil || token != json.Delim('[') {
		return false
	}
	for images.More() {
		var image struct {
			BufferView *int            `json:"bufferView"`
			URI        json.RawMessage `json:"uri"`
		}
		if images.Decode(&image) != nil || image.URI != nil || image.BufferView == nil ||
			*image.BufferView < 0 || *image.BufferView >= len(doc.BufferViews) {
			return false
		}
	}
	return true
}
