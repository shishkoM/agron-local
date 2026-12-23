package main

import (
	"bytes"
	"compress/flate"
	"encoding/binary"
	"encoding/json"
	"hash/crc32"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"sync"
	"sync/atomic"
	"time"
)

// A format-4 accelerator stores the matches in text fields, plus a checksum
// of the numeric contribution for each segment. Reconstruct that contribution
// once from the existing packed pages while the window is opening.
type pairBlock struct {
	At                              int64
	Len, Plain, Width, Count, Delta int
	Column                          json.RawMessage
	Chars                           string
	CRC                             uint32
	Decimal                         []int64
}
type pairGroup struct {
	Numbers []pairBlock
	Prefix  string
}
type pairSegment struct {
	N, Start        int
	Digits, Numbers []pairBlock
	Routes          []pairGroup
	Parts           map[int]listPage
}
type pairSource struct {
	Identity, Origin string
	Segments         []pairSegment
	Lex, Banks       []wordBlock
	Compact          int
}
type pairHints struct {
	Version, Format  int
	Identity, Source string
	Skip             []int
	Replay           []uint32
}
type pairIndex struct {
	ready  chan struct{}
	stride int
	data   []byte
}

const pairLimit = 256 << 20

func pairHeader(r io.ReaderAt, size int64, limit int64, v any) bool {
	var tail [16]byte
	if size < 24 {
		return false
	}
	if _, err := r.ReadAt(tail[:], size-16); err != nil || string(tail[8:]) != "AGLOCAL8" {
		return false
	}
	n := int64(binary.LittleEndian.Uint32(tail[:]))
	if n <= 0 || n > limit || n > size-24 {
		return false
	}
	raw := make([]byte, n)
	if _, err := r.ReadAt(raw, size-16-n); err != nil || crc32.ChecksumIEEE(raw) != binary.LittleEndian.Uint32(tail[4:]) {
		return false
	}
	return json.Unmarshal(raw, v) == nil
}

// Limit the sum of retained bitmaps across all sources in this process.
func (l *local) primePairs(src entry) {
	q := src.Quick
	if !src.Packed || !src.Auto || q == nil {
		return
	}
	f, err := os.Open(filepath.Join(q.folder, q.Name))
	if err != nil {
		return
	}
	var hints pairHints
	stat, statErr := f.Stat()
	ok := statErr == nil && stat.Size() == q.Size && os.SameFile(stat, q.info) &&
		pairHeader(f, q.Size, 4<<20, &hints)
	f.Close()
	if !ok || hints.Version != 1 || hints.Format != 4 || len(hints.Replay) == 0 {
		return
	}
	pack, err := os.Open(filepath.Join(src.folder, packName))
	if err != nil {
		return
	}
	defer pack.Close()
	if now, err := pack.Stat(); err != nil || !os.SameFile(now, src.info) || now.Size() < src.offset+src.Size {
		return
	}
	r := io.NewSectionReader(pack, src.offset, src.Size)
	var meta pairSource
	if !pairHeader(r, src.Size, 128<<20, &meta) || len(meta.Segments) != len(hints.Replay) || meta.Identity != hints.Identity ||
		hints.Source != src.Name && (meta.Origin == "" || hints.Source != meta.Origin) {
		return
	}
	size := 0
	for _, seg := range meta.Segments {
		if seg.N < 1 || seg.N > 524288 {
			return
		}
		size += (seg.N + 31) / 32 * 400
		if size > pairLimit {
			return
		}
	}
	p := &pairIndex{ready: make(chan struct{}), stride: size / 100}
	l.mu.Lock()
	if l.pairs == nil {
		l.pairs = make(map[int]*pairIndex)
	}
	if l.pairs[q.Slot] != nil || l.pairBytes+size > pairLimit {
		l.mu.Unlock()
		return
	}
	l.pairBytes += size
	l.pairs[q.Slot] = p
	l.mu.Unlock()
	defer close(p.ready)
	if !p.fill(r, meta.Segments, hints) {
		p.data = nil
		l.mu.Lock()
		l.pairBytes -= size
		l.mu.Unlock()
	}
}

func (l *local) servePairs(w http.ResponseWriter, r *http.Request) {
	slot, err := strconv.Atoi(r.URL.Query().Get("i"))
	k, e := strconv.Atoi(r.URL.Query().Get("k"))
	l.mu.RLock()
	p := l.pairs[slot]
	l.mu.RUnlock()
	if err != nil || e != nil || k < 0 || k >= 100 || p == nil {
		http.Error(w, "unavailable", 404)
		return
	}
	select {
	case <-p.ready:
	case <-r.Context().Done():
		return
	case <-time.After(400 * time.Millisecond):
		http.Error(w, "pending", 503)
		return
	}
	if p.data == nil {
		http.Error(w, "invalid", 409)
		return
	}
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("Content-Length", strconv.Itoa(p.stride))
	w.Write(p.data[k*p.stride : (k+1)*p.stride])
}

// Share a bounded number of CPU workers between tables, reserving
// cores for the WebView and the interactive search.
var pairWorkers = make(chan struct{}, max(1, min(3, runtime.GOMAXPROCS(0)/2)))

func (p *pairIndex) fill(src io.ReaderAt, segs []pairSegment, hints pairHints) bool {
	skip := map[string]bool{"\"phone\"": true}
	for _, v := range hints.Skip {
		skip[strconv.Itoa(v)] = true
	}
	p.data = make([]byte, p.stride*100)
	var bad atomic.Bool
	var wg sync.WaitGroup
	offset := 0
	for i, seg := range segs {
		width := (seg.N + 31) / 32 * 4
		base := offset
		offset += width
		if bad.Load() {
			break
		}
		pairWorkers <- struct{}{}
		wg.Add(1)
		go func() {
			defer func() { <-pairWorkers; wg.Done() }()
			// Keep all 100 masks of a 32-row group together during writes.
			// Transpose just once, directly into contiguous per-query data.
			order := make([]uint32, width/4*100)
			if !seg.generate(src, skip, order) {
				bad.Store(true)
				return
			}
			var crc uint32
			for k := 0; k < 100; k++ {
				pos := k*p.stride + base
				out := p.data[pos : pos+width]
				for j := 0; j < width/4; j++ {
					binary.LittleEndian.PutUint32(out[j*4:], order[j*100+k])
				}
				crc = crc32.Update(crc, crc32.IEEETable, out)
			}
			if crc != hints.Replay[i] {
				bad.Store(true)
			}
		}()
	}
	wg.Wait()
	return !bad.Load()
}

// Numeric blocks are adjacent in the standard layout. One read replaces
// thousands of small reads of individual sorted identifier pages.
func (s pairSegment) generate(src io.ReaderAt, skip map[string]bool, raw []uint32) bool {
	return s.decode(src, skip, raw, nil)
}
func (s pairSegment) decode(src io.ReaderAt, skip map[string]bool, raw []uint32, native *numericSegment) bool {
	groups := append([]pairGroup{{Numbers: s.Numbers}}, s.Routes...)
	lo, hi := int64(1<<62), int64(0)
	bound := func(b pairBlock) bool {
		if b.At < 8 || b.At > 1<<56 || b.Len < 1 || b.Len > b.Plain || b.Plain > 64<<20 {
			return false
		}
		lo = min(lo, b.At)
		hi = max(hi, b.At+int64(b.Len))
		return true
	}
	for _, d := range s.Digits {
		if !skip[string(d.Column)] && (native == nil || useColumn(d)) && !bound(d) {
			return false
		}
	}
	for _, g := range groups {
		for _, b := range g.Numbers {
			if !bound(b) || b.Count < 1 || b.Count > 4096 || b.Plain > 4096*9 {
				return false
			}
		}
	}
	if hi == 0 {
		return true
	}
	var region []byte
	if hi-lo <= 16<<20 {
		region = make([]byte, hi-lo)
		if _, err := src.ReadAt(region, lo); err != nil {
			return false
		}
	}
	var inflater io.ReadCloser
	var buf []byte
	read := func(b pairBlock) []byte {
		var data []byte
		if region != nil {
			data = region[b.At-lo : b.At-lo+int64(b.Len)]
		} else {
			data = make([]byte, b.Len)
			if _, err := src.ReadAt(data, b.At); err != nil {
				return nil
			}
		}
		if crc32.ChecksumIEEE(data) != b.CRC {
			return nil
		}
		if len(b.Decimal) > 0 || b.Len == b.Plain {
			return data
		}
		if cap(buf) < b.Plain {
			buf = make([]byte, b.Plain)
		}
		reader := bytes.NewReader(data)
		if inflater == nil {
			inflater = flate.NewReader(reader)
		} else if inflater.(flate.Resetter).Reset(reader, nil) != nil {
			return nil
		}
		if _, err := io.ReadFull(inflater, buf[:b.Plain]); err != nil {
			return nil
		}
		if err := inflater.Close(); err != nil {
			return nil
		}
		return buf[:b.Plain]
	}
	for _, d := range s.Digits {
		if skip[string(d.Column)] || native != nil && !useColumn(d) {
			continue
		}
		if d.Width < 1 || d.Width > 128 || d.Plain != d.Width*s.N {
			return false
		}
		b := read(d)
		if b == nil {
			return false
		}
		if native != nil && dayField(d) {
			if !native.addDays(d, b, s.N) {
				return false
			}
			continue
		}
		if native != nil && len(d.Decimal) == 0 {
			if !native.addShortColumn(d, b, s.N) {
				return false
			}
			continue
		}
		if len(d.Decimal) > 0 {
			if native != nil {
				if !native.addColumn(d, b, s.N) {
					return false
				}
			} else if !d.addDecimals(b, s.N, raw) {
				return false
			}
			continue
		}
		for j := s.N; j < len(b); j += s.N {
			for i := 0; i < s.N; i++ {
				a, c := b[j-s.N+i]-'0', b[j+i]-'0'
				if a < 10 && c < 10 {
					raw[(i/32)*100+int(a*10+c)] |= 1 << (i & 31)
				}
			}
		}
	}
	var codes [8192]uint32
	for _, g := range groups {
		var dst []byte
		if len(g.Numbers) > 0 && native != nil {
			for _, c := range g.Prefix {
				if c < 'a' || c > 'z' {
					return false
				}
			}
			dst = native.newColumn(-1, 5, s.N)
		}
		for _, d := range g.Numbers {
			b := read(d)
			if b == nil || !d.decodeIDs(b, codes[:d.Count*2], s.N, raw, dst) {
				return false
			}
		}
	}
	return true
}
func pairValue(buf []byte, bit, bits int) uint32 {
	if bits == 0 {
		return 0
	}
	b := buf[bit>>3:]
	var v uint64
	if len(b) >= 8 {
		v = binary.LittleEndian.Uint64(b)
	} else {
		for j := len(b) - 1; j >= 0; j-- {
			v = v<<8 | uint64(b[j])
		}
	}
	return uint32(v>>(bit&7)) & ((1 << bits) - 1)
}
func (d pairBlock) addDecimals(b []byte, n int, raw []uint32) bool {
	if len(d.Decimal) != 4 || d.Width < 3 || d.Width > 12 {
		return false
	}
	base, bits, count, date := d.Decimal[0], int(d.Decimal[1]), int(d.Decimal[2]), d.Decimal[3]
	if base < 0 || base >= 1e12 || bits < 0 || bits > 32 || count < 1 || count > n || date != 0 && (date != 1 || d.Width != 10) {
		return false
	}
	offset := 0
	if count != n {
		offset = (n + 7) / 8
	}
	if len(b) != max(1, offset+(bits*count+7)/8) {
		return false
	}
	values := b[offset:]
	used := 0
	for i := 0; i < n; i++ {
		mask := uint32(1 << (i & 31))
		if offset > 0 && b[i/8]&(1<<(i&7)) == 0 {
			continue
		}
		if used >= count {
			return false
		}
		v := uint64(base) + uint64(pairValue(values, used*bits, bits))
		used++
		digits := d.Width
		if date != 0 {
			raw[(i/32)*100+int(v%31)+1] |= mask
			v /= 31
			raw[(i/32)*100+int(v%12)+1] |= mask
			v /= 12
			digits = 4
		}
		for j := 1; j < digits; j++ {
			raw[(i/32)*100+int(v%100)] |= mask
			v /= 10
		}
	}
	return used == count
}
func (d pairBlock) addIDs(b []byte, codes []uint32, rows int, raw []uint32) bool {
	return d.decodeIDs(b, codes, rows, raw, nil)
}
func (d pairBlock) decodeIDs(b []byte, codes []uint32, rows int, raw []uint32, dst []byte) bool {
	if d.Delta != 0 {
		var key, row int64
		for i := 0; i < d.Count; i++ {
			k, n := binary.Uvarint(b)
			if n <= 0 || k > 2000000000 {
				return false
			}
			b = b[n:]
			delta, n := binary.Varint(b)
			if n <= 0 || delta > 524288 || delta < -524288 {
				return false
			}
			b = b[n:]
			key += int64(k)
			row += delta
			if key < 10 || key >= 2000000000 || row < 0 || row >= int64(rows) {
				return false
			}
			codes[i] = uint32(key)
			codes[i+d.Count] = uint32(row)
		}
	} else {
		var prev uint32
		for at := 0; at < len(codes); at += 256 {
			if len(b) == 0 {
				return false
			}
			flag := b[0]
			bits := int(flag & 63)
			b = b[1:]
			n := min(256, len(codes)-at)
			size := (n*bits + 7) / 8
			if flag >= 128 || bits > 32 || len(b) < size {
				return false
			}
			for j := 0; j < n; j++ {
				x := pairValue(b, j*bits, bits)
				if flag&64 != 0 {
					x = prev + ((x >> 1) ^ -(x & 1))
				}
				codes[at+j] = x
				prev = x
			}
			b = b[size:]
		}
	}
	if len(b) != 0 {
		return false
	}
	for i, key := range codes[:d.Count] {
		row := int(codes[d.Count+i])
		if row >= rows || key < 10 || key >= 2000000000 {
			return false
		}
		if dst != nil {
			// Nine digits plus the leading sentinel used by the index.
			if key >= 1000000000 {
				a, b := packedFour[key%10000], packedFour[key/10000%10000]
				dst[row], dst[row+rows] = byte(a), byte(a>>8)
				dst[row+2*rows], dst[row+3*rows] = byte(b), byte(b>>8)
				dst[row+4*rows] = 0xf0 | byte(key/100000000-10)
				continue
			}
			at := row
			for key >= 1000 {
				dst[at] = bcd[key%100]
				at += rows
				key /= 100
			}
			if key >= 100 {
				dst[at] = bcd[key-100]
			} else {
				dst[at] = 0xf0 | byte(key-10)
			}
			continue
		}
		for ; key >= 100; key /= 10 {
			raw[(row/32)*100+int(key%100)] |= 1 << (row & 31)
		}
	}
	return true
}
