package main

import (
	"bytes"
	"compress/flate"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"hash/crc32"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"time"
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
	var meta struct {
		Version    int
		SourceSize int64
	}
	if !pairHeader(io.NewSectionReader(f, src.offset, src.Size), src.Size, 128<<20, &meta) {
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
	rec, err := l.packQuick(src, tmp, n, false, record{})
	if err != nil {
		return entry{}, err
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	if old := l.files[src.Slot].Quick; old != nil && old.Packed && old.offset == rec.offset {
		return *old, nil
	}
	q := quickEntry(src, src.info, rec, len(l.files))
	l.files = append(l.files, q)
	l.files[src.Slot].Quick = &q
	return q, nil
}

func quickEntry(src entry, info os.FileInfo, r record, slot int) entry {
	return entry{Name: src.quickName, Size: r.size, Modified: r.modified, Slot: slot, folder: src.folder, info: info, Packed: true, offset: r.offset}
}

// Only migrate a managed file for the current mapping. On a read-only volume,
// insufficient space or damaged input the original stays available in place.
func (l *local) migrateQuick(dir string, info os.FileInfo, owner, old record) record {
	path := filepath.Join(dir, "agron-"+hex.EncodeToString(owner.scope[:16])+".agfast")
	stat, err := os.Lstat(path)
	if err != nil || !stat.Mode().IsRegular() || stat.Size() < 24 || stat.Size() > 256<<20 {
		return old
	}
	src := entry{Name: owner.name(), Size: owner.size, offset: owner.offset, scope: owner.scope, folder: dir, info: info}
	if !fitsQuickBudget(src, stat.Size()) {
		return old
	}
	input, err := os.Open(path)
	if err != nil {
		return old
	}
	defer input.Close()
	if now, e := input.Stat(); e != nil || !os.SameFile(now, stat) {
		return old
	}
	r, err := l.packQuick(src, input, stat.Size(), true, old)
	if err != nil {
		return old
	}
	input.Close()
	if now, e := os.Lstat(path); e == nil && os.SameFile(now, stat) && now.Size() == stat.Size() && now.ModTime().Equal(stat.ModTime()) {
		_ = os.Remove(path)
	}
	return r
}

type quickMeta struct {
	pairHints
	Blocks []struct {
		At, Len int64
		CRC     uint32
	}
}

// Keep random-access posting offsets intact. Compress just the JSON directory.
// QZ01 stores the compressed length, original CRC and expanded length.
func quickDirectory(input *os.File, n int64) (quickMeta, int64, []byte, error) {
	var m quickMeta
	var head [8]byte
	var foot [16]byte
	if _, e := input.ReadAt(head[:], 0); e != nil || string(head[:]) != "AGLOCAL8" {
		return m, 0, nil, badPack
	}
	if _, e := input.ReadAt(foot[:], n-16); e != nil || string(foot[8:]) != "AGLOCAL8" {
		return m, 0, nil, badPack
	}
	size := int64(binary.LittleEndian.Uint32(foot[:]))
	end := n - size - 16
	if size < 1 || size > 4<<20 || end < 8 {
		return m, 0, nil, badPack
	}
	raw := make([]byte, size)
	if _, e := input.ReadAt(raw, end); e != nil || crc32.ChecksumIEEE(raw) != binary.LittleEndian.Uint32(foot[4:]) || json.Unmarshal(raw, &m) != nil || m.Version != 1 || len(m.Blocks) > 196 {
		return m, 0, nil, badPack
	}
	at := int64(8)
	for _, b := range m.Blocks {
		if b.At != at || b.Len < 1 || b.Len > 24<<20 || b.Len > end-at {
			return m, 0, nil, badPack
		}
		crc := crc32.NewIEEE()
		if _, e := io.CopyN(crc, io.NewSectionReader(input, at, b.Len), b.Len); e != nil || crc.Sum32() != b.CRC {
			return m, 0, nil, badPack
		}
		at += b.Len
	}
	if at != end {
		return m, 0, nil, badPack
	}
	var dir bytes.Buffer
	z, _ := flate.NewWriter(&dir, flate.BestSpeed)
	if _, e := z.Write(raw); e != nil || z.Close() != nil {
		return m, 0, nil, badPack
	}
	if int64(dir.Len()+recordSize) >= size {
		return m, end, append(raw, foot[:]...), nil
	}
	binary.LittleEndian.PutUint32(foot[:], uint32(dir.Len()))
	binary.LittleEndian.PutUint32(foot[8:], uint32(size))
	copy(foot[12:], "QZ01")
	return m, end, append(dir.Bytes(), foot[:]...), nil
}

func (l *local) packQuick(src entry, input *os.File, n int64, migrate bool, old record) (record, error) {
	m, prefix, tail, err := quickDirectory(input, n)
	if err != nil || !migrate && m.Source != src.Name {
		return record{}, badPack
	}
	r := record{scope: src.scope, kind: quickKind, modified: time.Now().UnixMilli(), size: prefix + int64(len(tail))}
	if migrate && (m.Format < 3 || m.Format > 5 || m.Blocks == nil || r.size+recordSize > n) {
		return record{}, badPack
	}
	stream := func() io.Reader { return io.MultiReader(io.NewSectionReader(input, 0, prefix), bytes.NewReader(tail)) }
	h := sha256.New()
	if _, err = io.CopyN(h, stream(), r.size); err != nil {
		return record{}, err
	}
	copy(r.digest[:], h.Sum(nil))
	l.packMu.Lock()
	defer l.packMu.Unlock()
	path := filepath.Join(src.folder, packName)
	if i, e := os.Lstat(path); e != nil || !i.Mode().IsRegular() || !os.SameFile(i, src.info) {
		return record{}, badPack
	}
	f, err := os.OpenFile(path, os.O_RDWR, 0)
	if err != nil {
		return record{}, err
	}
	defer f.Close()
	if err = lockPack(f); err != nil {
		return record{}, err
	}
	if i, e := f.Stat(); e != nil || !os.SameFile(i, src.info) {
		return record{}, badPack
	}
	rows, end, err := scanPack(f)
	if err != nil {
		return record{}, err
	}
	var owner, previous record
	for _, v := range rows {
		if v.scope != src.scope {
			continue
		}
		if v.kind == quickKind {
			previous = v
		} else {
			owner = v
		}
	}
	var source struct{ Identity, Origin string }
	if owner.size == 0 || owner.kind != 0 || !pairHeader(io.NewSectionReader(f, owner.offset, owner.size), owner.size, 128<<20, &source) ||
		m.Source != owner.name() && (source.Origin == "" || m.Source != source.Origin) ||
		(migrate || m.Identity != "") && m.Identity != source.Identity {
		return record{}, badPack
	}
	r.identity = owner.identity
	// Restart after a successful append and interrupted legacy cleanup.
	verify := func(v record) bool {
		h.Reset()
		_, e := io.CopyN(h, io.NewSectionReader(f, v.offset, v.size), v.size)
		return e == nil && bytes.Equal(h.Sum(nil), v.digest[:])
	}
	if previous.digest == r.digest && previous.identity == r.identity && previous.size == r.size && verify(previous) {
		return previous, nil
	}
	if migrate && old.size != 0 {
		return record{}, badPack
	}
	r.offset = end + recordSize
	if err = writeRecord(f, r, end, stream()); err != nil {
		return record{}, err
	}
	if !verify(r) {
		_ = f.Truncate(end)
		return record{}, badPack
	}
	return r, nil
}
