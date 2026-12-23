package main

import (
	"encoding/binary"
	"encoding/json"
	"errors"
	"hash/crc32"
	"io"
	"net/http"
	"os"
	"path/filepath"
)

// Compaction should neither grow nor invalidate the original allowance.
// Only open the source header if this request needs the old size.
func fitsQuickBudget(src entry, size int64) bool {
	if size <= src.Size/2 {
		return true
	}
	f, err := os.Open(filepath.Join(src.folder, packName))
	if err != nil {
		return false
	}
	defer f.Close()
	current, err := f.Stat()
	if err != nil || !os.SameFile(current, src.info) || current.Size() < src.offset+src.Size {
		return false
	}
	var tail [16]byte
	end := src.offset + src.Size - 16
	if _, err = f.ReadAt(tail[:], end); err != nil || string(tail[8:]) != "AGLOCAL8" {
		return false
	}
	n := int64(binary.LittleEndian.Uint32(tail[:4]))
	if n < 1 || n > 128<<20 || n > src.Size-24 {
		return false
	}
	data := make([]byte, n)
	var meta struct {
		Version    int
		SourceSize int64
	}
	if _, err = f.ReadAt(data, end-n); err != nil || crc32.ChecksumIEEE(data) != binary.LittleEndian.Uint32(tail[4:]) || json.Unmarshal(data, &meta) != nil {
		return false
	}
	return meta.Version == 5 && size <= meta.SourceSize/2
}

// Optional derived postings. Replace only the requesting table's accelerator.
func (l *local) saveQuick(r *http.Request) (entry, error) {
	bad := errors.New("invalid accelerator")
	src, ok := l.bySlot(r.URL.Query().Get("i"))
	if !ok || !src.Packed || !src.Auto || src.quickName == "" || r.Header.Get("X-Index") != "agron-v10" ||
		r.ContentLength < 24 || r.ContentLength > 256<<20 || !fitsQuickBudget(src, r.ContentLength) {
		return entry{}, bad
	}
	dir, err := l.indexFolder()
	if err != nil || dir != src.folder {
		return entry{}, bad
	}
	tmp, err := os.CreateTemp(dir, ".agron-q-*.part")
	if err != nil {
		return entry{}, err
	}
	defer os.Remove(tmp.Name())
	defer tmp.Close()
	n, err := io.Copy(tmp, io.LimitReader(r.Body, r.ContentLength+1))
	if err != nil || n != r.ContentLength {
		return entry{}, bad
	}
	var magic [8]byte
	var tail [16]byte
	if _, err = tmp.ReadAt(magic[:], 0); err != nil || string(magic[:]) != "AGLOCAL8" {
		return entry{}, bad
	}
	if _, err = tmp.ReadAt(tail[:], n-16); err != nil || string(tail[8:]) != "AGLOCAL8" {
		return entry{}, bad
	}
	size := int64(binary.LittleEndian.Uint32(tail[:4]))
	if size < 1 || size > 4<<20 || size > n-24 {
		return entry{}, bad
	}
	doc := make([]byte, size)
	var meta struct {
		Source  string
		Version int
	}
	if _, err = tmp.ReadAt(doc, n-size-16); err != nil || crc32.ChecksumIEEE(doc) != binary.LittleEndian.Uint32(tail[4:]) ||
		json.Unmarshal(doc, &meta) != nil || meta.Version != 1 || meta.Source != src.Name {
		return entry{}, bad
	}
	if err = tmp.Sync(); err != nil {
		return entry{}, err
	}
	if err = tmp.Close(); err != nil {
		return entry{}, err
	}
	l.packMu.Lock()
	defer l.packMu.Unlock()
	path := filepath.Join(dir, src.quickName)
	if i, e := os.Lstat(path); e == nil && !i.Mode().IsRegular() {
		return entry{}, bad
	}
	if err = os.Rename(tmp.Name(), path); err != nil {
		return entry{}, err
	}
	i, err := os.Lstat(path)
	if err != nil || !i.Mode().IsRegular() {
		return entry{}, bad
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	q := entry{Name: src.quickName, Size: i.Size(), Modified: i.ModTime().UnixMilli(), Slot: len(l.files), folder: dir, info: i}
	l.files = append(l.files, q)
	l.files[src.Slot].Quick = &q
	return q, nil
}
