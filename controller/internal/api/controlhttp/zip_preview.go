package controlhttp

import (
	"archive/zip"
	"bytes"
	"errors"
	"strings"
	"unicode"
)

const zipIndexMediaType = "application/vnd.forkself.zip-index+json"

type zipIndex struct {
	Entries   []zipEntry `json:"entries"`
	Total     int        `json:"total"`
	Truncated bool       `json:"truncated"`
}

type zipEntry struct {
	Name string `json:"name"`
	Size uint64 `json:"size"`
}

// The ZIP reader seeks to the central directory. Bound metadata reads even
// for archives with misleading entry counts. Never open or inflate entries.
type zipDirectoryReader struct {
	reader *bytes.Reader
	left   int
}

var errDirectoryLimit = errors.New("ZIP directory exceeds the preview budget")

func (r *zipDirectoryReader) ReadAt(p []byte, off int64) (int, error) {
	if len(p) > r.left {
		return 0, errDirectoryLimit
	}
	n, err := r.reader.ReadAt(p, off)
	r.left -= n
	return n, err
}

func previewZip(raw []byte) (zipIndex, error) {
	directory := &zipDirectoryReader{reader: bytes.NewReader(raw), left: 512 << 10}
	zr, err := zip.NewReader(directory, int64(len(raw)))
	if errors.Is(err, errDirectoryLimit) {
		return zipIndex{}, problem(413, "ZIP_INDEX_TOO_LARGE", "Download the archive to view the full directory.")
	}
	if err != nil {
		return zipIndex{}, invalid("The ZIP directory could not be read.")
	}
	const maxEntries = 100
	total := len(zr.File)
	index := zipIndex{Entries: make([]zipEntry, 0, min(total, maxEntries)), Total: total, Truncated: total > maxEntries}
	for _, entry := range zr.File[:min(total, maxEntries)] {
		if len(entry.Name) > 1024 || entry.UncompressedSize64 > (1<<53)-1 {
			return zipIndex{}, invalid("ZIP metadata exceeds preview limits.")
		}
		name := strings.Map(func(r rune) rune {
			if unicode.IsControl(r) || unicode.Is(unicode.Bidi_Control, r) {
				return '�'
			}
			return r
		}, entry.Name)
		index.Entries = append(index.Entries, zipEntry{Name: name, Size: entry.UncompressedSize64})
	}
	return index, nil
}
