package main

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"runtime/debug"
	"strconv"
	"sync"
)

// Native readers hold one packed representation of a column, never a matrix
// of per-query hits. Each byte is two decimal digits, low pairs first. F is
// a missing digit, so a match cannot cross a blank or a number boundary.
type numericColumn struct {
	field      int
	dense, raw bool
	fixed      []byte
	present    []byte
	width      int
	bytes      []byte
}
type numericSegment struct {
	fields    map[int]readField
	pages     map[int]func() *listData
	days      []dayColumn
	done      chan struct{}
	ok        bool
	columns   []numericColumn
	listReady chan struct{}
	lists     map[int]*listData
	n         int
}
type numericTable struct {
	reader io.ReaderAt
	byStart  map[int]*numericSegment
	catalog  *wordCatalog
	textOnly bool
}

// On small devices the existing paged reader remains available.
var nativeBudget int64 = 1296 << 20
var preparation = make(chan struct{}, max(1, min(6, runtime.GOMAXPROCS(0)*2/3)))

var bcd = func() [100]byte {
	var v [100]byte
	for i := range v {
		v[i] = byte((i/10)<<4 | i%10)
	}
	return v
}()

// Two BCD bytes per four digits. The table fits in 20 KiB and is
// shared by every source, including the compact ID and relation pages.
var packedFour = func() [10000]uint16 {
	var v [10000]uint16
	for i := range v {
		v[i] = uint16(bcd[i%100]) | uint16(bcd[i/100])<<8
	}
	return v
}()

func useColumn(d pairBlock) bool {
	if string(d.Column) == `"phone"` {
		return false
	}
	if len(d.Decimal) != 0 {
		return dayField(d) || len(d.Decimal) == 4 && d.Decimal[3] == 0
	}
	if d.Width < 1 || d.Width > 12 || d.Chars == "" || d.Width > 7 && string(d.Column) != `"both"` {
		return false
	}
	for _, c := range d.Chars {
		if c < '0' || c > '9' {
			return false
		}
	}
	return true
}

// Raw columns are transposed, with the first digit at the left and
// zero bytes filling shorter rows. Keep padding distinct from digit zero.
func (s *numericSegment) addShortColumn(d pairBlock, b []byte, n int) bool {
	field, err := strconv.Atoi(string(d.Column))
	if string(d.Column) == `"both"` {
		field = -2
	} else if err != nil || field < 0 {
		return false
	}
	if len(b) != d.Width*n {
		return false
	}
	dst := s.newColumn(field, (d.Width+1)/2, n)
	c := &s.columns[len(s.columns)-1]
	c.dense = bytes.IndexByte(b[:n], 0) < 0
	c.raw = true
	c.width = d.Width
	for plane := 0; plane < d.Width; plane++ {
		at := plane / 2 * n
		shift := 4 * (plane % 2)
		for i, c := range b[(d.Width-1-plane)*n : (d.Width-plane)*n] {
			if c == 0 {
				continue
			}
			if c < '0' || c > '9' {
				return false
			}
			dst[at+i] = dst[at+i]&^(15<<shift) | (c-'0')<<shift
		}
	}
	return true
}
func (s *numericSegment) newColumn(field, width, n int) []byte {
	return s.allocateColumn(field, width, n, false)
}
func (s *numericSegment) allocateColumn(field, width, n int, dense bool) []byte {
	var b []byte
	if dense {
		b = make([]byte, width*n+16)
	} else {
		b = bytes.Repeat([]byte{255}, width*n+16)
	}
	s.columns = append(s.columns, numericColumn{field: field, bytes: b, dense: dense})
	return b
}
func (s *numericSegment) addColumn(d pairBlock, b []byte, n int) bool {
	field, err := strconv.Atoi(string(d.Column))
	if err != nil || field < 0 {
		if string(d.Column) != `"both"` {
			return false
		}
		field = -2
	}
	base, bits, count := d.Decimal[0], int(d.Decimal[1]), int(d.Decimal[2])
	if d.Width < 3 || d.Width > 12 || count < 1 || count > n || base < 0 || base >= 1e12 || bits < 0 || bits > 32 {
		return false
	}
	offset := 0
	if count != n {
		offset = (n + 7) / 8
	}
	if len(b) != max(1, offset+(bits*count+7)/8) {
		return false
	}
	width := (d.Width + 1) / 2
	dst := s.allocateColumn(field, width, n, count == n)
	s.columns[len(s.columns)-1].width = d.Width

	values := b[offset:]
	used := 0
	for i := 0; i < n; i++ {
		if offset > 0 && b[i/8]&(1<<(i&7)) == 0 {
			continue
		}
		if used >= count {
			return false
		}
		v := uint64(base) + uint64(pairValue(values, used*bits, bits))
		used++
		if width == 5 {
			hi := v / 100000000
			if hi >= 100 || d.Width == 9 && hi >= 10 {
				return false
			}
			a, b := packedFour[v%10000], packedFour[v/10000%10000]
			dst[i], dst[i+n] = byte(a), byte(a>>8)
			dst[i+2*n], dst[i+3*n] = byte(b), byte(b>>8)
			dst[i+4*n] = bcd[hi]
			if d.Width == 9 {
				dst[i+4*n] |= 240
			}
			continue
		}
		at := i
		for j := 1; j < width; j++ {
			dst[at] = bcd[v%100]
			v /= 100
			at += n
		}
		if v >= 100 {
			return false
		}
		dst[at] = bcd[v]
		if d.Width&1 != 0 {
			if v >= 10 {
				return false
			}
			dst[at] |= 240
		}
	}
	return used == count
}

// Validate and reserve a global byte allowance before any worker starts.
// Existing files and source offsets are never changed by this read path.
func (l *local) openNumbers() {
	l.numbers = make(map[int]*numericTable)
	var readers sync.WaitGroup
	for i, src := range l.files {
		if !src.Auto || !src.Packed {
			continue
		}
		path := filepath.Join(src.folder, packName)
		f, err := os.Open(path)
		if err != nil {
			continue
		}
		stat, e := f.Stat()
		r := io.NewSectionReader(f, src.offset, src.Size)
		var meta pairSource
		if e != nil || !os.SameFile(stat, src.info) || !pairHeader(r, src.Size, 128<<20, &meta) || !l.reserveNumbers(i, meta) {
			f.Close()
			continue
		}
		l.numbers[i].reader = f
		l.files[i].Native = !l.numbers[i].textOnly
		var need int64
		for _, seg := range meta.Segments {
			for _, p := range seg.Parts {
				need += p.cost()
			}
		}
		if need > 0 && need+l.listRAM <= 480<<20 && need+l.listRAM+l.numericRAM <= nativeBudget {
			l.listRAM += need
			l.files[i].Lists = true
			for _, seg := range meta.Segments {
				p := l.numbers[i].byStart[seg.Start]
				p.pages = make(map[int]func() *listData, len(seg.Parts))
				for id, part := range seg.Parts {
					if part.cost() > 0 { page := part; p.pages[id] = sync.OnceValues(func() (*listData) { return page.read(f) }) }
				}
			}
			if c, b := newCatalog(meta); c != nil && b+l.listRAM+l.numericRAM <= nativeBudget {
				l.listRAM += b
				l.files[i].Batch = true
				l.files[i].Join = true
				l.numbers[i].catalog = c
				for _, seg := range meta.Segments {
					l.numbers[i].byStart[seg.Start].fields = c.bind(r, seg.Parts)
				}
			}
			for _, s := range l.numbers[i].byStart {
				s.listReady = make(chan struct{})
			}
		}
		if !l.files[i].Native && !l.files[i].Lists {
			delete(l.numbers, i)
			f.Close()
			continue
		}
		if len(l.numbers) == 1 {
			// Keep transient decode buffers from doubling the live column set.
			// This is a soft process target, not a limit on the WebView.
			debug.SetMemoryLimit(nativeBudget + 72<<20)
		}
		readers.Add(1)
		t := l.numbers[i]
		go func() {
			defer readers.Done()
			t.load(f, r, meta.Segments)
		}()
	}
	if len(l.numbers) > 0 {
		go func() {
			readers.Wait()
			debug.FreeOSMemory()
		}()
	}
}
func (l *local) reserveNumbers(slot int, meta pairSource) bool {
	total, bytes := 0, int64(0)
	t := &numericTable{byStart: make(map[int]*numericSegment)}
	for _, seg := range meta.Segments {
		if seg.Start != total || seg.N < 1 || seg.N > 524288 {
			return false
		}
		total += seg.N
		for _, d := range seg.Digits {
			if dayField(d) {
				count := d.Decimal[2]
				if count < 1 || count > int64(seg.N) {
					return false
				}
				bytes += count
				if d.Decimal[1] > 8 {
					bytes += count
				}
				if count < int64(seg.N) {
					bytes += 4 * count
				}
			} else if useColumn(d) {
				if d.Width < 1 || d.Width > 12 {
					return false
				}
				bytes += int64(seg.N*((d.Width+1)/2) + 16)
			}
		}
		if len(seg.Numbers) > 0 {
			bytes += int64(seg.N*5 + 16)
		}
		for _, g := range seg.Routes {
			if len(g.Numbers) > 0 {
				bytes += int64(seg.N*5 + 16)
			}
		}
		t.byStart[seg.Start] = &numericSegment{done: make(chan struct{}), n: seg.N}
	}
	if total < 750000 {
		return false
	}
	// A text-only database, or a PC that cannot hold another set of
	// numbers, can still answer complete word queries with the catalog.
	t.textOnly = bytes == 0 || bytes+l.numericRAM > 816<<20 || bytes+l.numericRAM+l.listRAM > nativeBudget
	if !t.textOnly {
		l.numericRAM += bytes
	}
	l.numbers[slot] = t
	return true
}
func (t *numericTable) load(f *os.File, r io.ReaderAt, segs []pairSegment) {
	var wg sync.WaitGroup
	for _, seg := range segs {
		preparation <- struct{}{}
		wg.Add(1)
		go func() {
			defer wg.Done()
			defer func() { <-preparation }()
			p := t.byStart[seg.Start]
			p.ok = !t.textOnly && seg.decode(r, nil, nil, p)
			if p.ok {
				for i := range p.columns {
					p.columns[i].shrink(p.n)
				}
			} else {
				p.columns = nil
			}
			close(p.done)
			if p.listReady != nil {
				// Signal that lazy field readers are ready. Do not load every
				// dictionary, vector, and posting page during application startup.
				close(p.listReady)
			}
		}()
	}
	wg.Wait()
}

type digitRequest struct {
	Phone bool
	Exact bool
	Terms []string
	Skip  []int
}

func (l *local) searchNumbers(w http.ResponseWriter, r *http.Request) {
	fail := func() { http.Error(w, "unavailable", 404) }
	if r.Header.Get("X-Index") != "agron-v10" {
		fail()
		return
	}
	i, e := strconv.Atoi(r.URL.Query().Get("i"))
	start, se := strconv.Atoi(r.URL.Query().Get("s"))
	t := l.numbers[i]
	if e != nil || se != nil || t == nil || t.byStart[start] == nil {
		fail()
		return
	}
	seg := t.byStart[start]
	var req []digitRequest
	if json.NewDecoder(io.LimitReader(r.Body, 4096)).Decode(&req) != nil || len(req) == 0 || len(req) > 4 {
		fail()
		return
	}
	select {
	case <-seg.done:
	case <-r.Context().Done():
		return
	}
	if !seg.ok {
		fail()
		return
	}
	select {
	case pairWorkers <- struct{}{}:
	case <-r.Context().Done():
		return
	}
	defer func() { <-pairWorkers }()
	size := (seg.n + 31) / 32 * 4
	out := make([]byte, len(req)*size)
	for j, q := range req {
		if len(q.Terms) != 1 || len(q.Terms[0]) < 1 || len(q.Terms[0]) > 12 || len(q.Skip) > 32 {
			fail()
			return
		}
		text := q.Terms[0]
		for _, c := range text {
			if c < '0' || c > '9' {
				fail()
				return
			}
		}
		for _, v := range q.Skip {
			if v < 0 {
				fail()
				return
			}
		}
		mask := out[j*size : (j+1)*size]
		seg.scanDigits(q, text, mask, nil)
		for n := seg.n; n < size*8; n++ {
			mask[n>>3] &= ^byte(1 << (n & 7))
		}
	}
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("Content-Length", strconv.Itoa(len(out)))
	w.Write(out)
}

func (c numericColumn) anchored(n int, text string, exact bool, mask []byte) {
	if len(text) > c.width || exact && !c.raw && len(text) != c.width {
		return
	}
	// The variable-length columns are left aligned and padded on the right.
	var q [16]byte
	for i := 0; i < len(text); i++ {
		k := c.width - 1 - i
		shift := 4 * (k & 1)
		q[k/2] |= (text[i] - 48) << shift
		q[8+k/2] |= 15 << shift
	}
	if exact && len(text) < c.width {
		k := c.width - 1 - len(text)
		shift := 4 * (k & 1)
		q[k/2] |= 15 << shift
		q[8+k/2] |= 15 << shift
	}
	c.project(0, n, &q, (c.width+1)/2, mask)
}

// If every row has the same high pair (including padding), keep one
// copy. Check these constants once per pattern, outside the SIMD loop.
func (c *numericColumn) shrink(n int) {
	if n < 4096 {
		return
	}
	planes := (len(c.bytes) - 16) / n
	k := planes
	for k > 0 {
		block := c.bytes[(k-1)*n : k*n]
		if block[0] != block[n-1] || bytes.Count(block, block[:1]) != n {
			break
		}
		k--
	}
	// A partially populated numeric column often has just two high
	// bytes: one value on every populated row and FF for every gap.
	// Keep its population bitmap, and leave the variable low planes intact.
	// Variable-width, right-padded short text has different null semantics.
	var populated byte
	if !c.raw && !c.dense && k > 0 {
		block := c.bytes[(k-1)*n : k*n]
		value := byte(255)
		ok := true
		for i, v := range block {
			if v == 255 {
				if c.bytes[i] != 255 {
					ok = false
					break
				}
				continue
			}
			if value == 255 {
				value = v
			}
			if v != value || c.bytes[i] == 255 {
				ok = false
				break
			}
		}
		if ok && value != 255 {
			c.present = make([]byte, (n+7)/8)
			for i, v := range block {
				if v != 255 {
					c.present[i>>3] |= 1 << (i & 7)
				}
			}
			populated = value
			k--
		}
	}
	if k == planes {
		return
	}
	c.fixed = make([]byte, planes-k)
	for i := range c.fixed {
		c.fixed[i] = c.bytes[(k+i)*n]
	}
	if c.present != nil {
		c.fixed[0] = populated
	}
	data := make([]byte, k*n+16)
	copy(data, c.bytes[:k*n])
	c.bytes = data
}
func (c numericColumn) project(col, n int, q *[16]byte, length int, mask []byte) {
	planes := (len(c.bytes) - 16) / n
	for length > 0 && col+length > planes {
		length--
		if c.fixed[col+length-planes]&q[8+length] != q[length] {
			return
		}
	}
	if length == 0 {
		if c.present != nil {
			for i, b := range c.present {
				mask[i] |= b
			}
		} else {
			for i := range mask {
				mask[i] = 255
			}
		}
		return
	}
	matchBCD(&c.bytes[col*n], n, q, length, &mask[0])
}
func scanNumber(b []byte, n int, text string, mask []byte) {
	numericColumn{bytes: b}.scan(n, text, mask)
}
func (c numericColumn) scan(n int, text string, mask []byte) {
	width := (len(c.bytes)-16)/n + len(c.fixed)
	for parity := 0; parity < 2; parity++ {
		var q [16]byte
		length := (len(text) + parity + 1) / 2
		if length > width {
			continue
		}
		for j := 0; j < len(text); j++ {
			at, shift := (parity+j)/2, 4*((parity+j)&1)
			q[at] |= (text[len(text)-1-j] - 48) << shift
			q[8+at] |= 15 << shift
		}
		for col := 0; col+length <= width; col++ {
			c.project(col, n, &q, length, mask)
		}
	}
}

func (seg *numericSegment) scanDigits(q digitRequest, text string, mask, hidden []byte) {
	for _, col := range seg.columns {
		if q.Phone && (col.field != -2 || q.Exact && (col.raw || len(text) != col.width)) {
			continue
		}
		skip := false
		for _, v := range q.Skip {
			if col.field == v {
				skip = true
				break
			}
		}
		if !skip {
			col.scan(seg.n, text, mask)
		} else if hidden != nil {
			col.scan(seg.n, text, hidden)
		}
	}
	if !q.Phone {
		for _, c := range seg.days {
			skip := false
			for _, v := range q.Skip {
				if v == c.field {
					skip = true
					break
				}
			}
			if !skip {
				c.scan(text, mask)
			} else if hidden != nil {
				c.scan(text, hidden)
			}
		}
	}
}
