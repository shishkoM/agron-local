package main

import (
	"bytes"
	"compress/flate"
	"container/list"
	"encoding/binary"
	"encoding/json"
	"hash/crc32"
	"io"
	"net/http"
	"strconv"
	"sync"
)

// Keep posting pages in their compact on-disk form. A query expands only the
// 32 KiB chunks containing the posting lists it actually uses. The bounded
// shared chunk cache keeps hot searches fast without retaining every expanded
// page from every source.
type listPage struct {
	At                          int64
	Vector                      bool
	Size, Info, Raw, Len, Plain int
	Lex, Rows, Bytes            int
	CRC                         uint32
}
type listData struct {
	raw          []byte // Legacy in-memory pages used by focused decoder tests.
	reader       io.ReaderAt
	at           int64
	bodyAt       int64
	bodyLen      int
	input        []byte
	header       []byte
	lengths      []byte
	chunkOffsets []int
	index        []checkpoint
	count        int
	plain        int
	info         int
}

// Each checkpoint covers 32 posting numbers. Leave the other lengths
// in the exact variable-width encoding used in the primary index.
type checkpoint struct{ at, offset uint32 }

const listChunkSize = 32768
const listChunkCacheLimit = 128 << 20

type listChunkKey struct {
	page  *listData
	chunk int
}
type listChunkEntry struct {
	key  listChunkKey
	data []byte
}
var listChunks = struct {
	sync.Mutex
	order *list.List
	items map[listChunkKey]*list.Element
	bytes int
}{order: list.New(), items: make(map[listChunkKey]*list.Element)}

func inflateListChunk(dst, src []byte) bool {
	input := bytes.NewReader(src)
	reader := flate.NewReader(input)
	_, err := io.ReadFull(reader, dst)
	var extra [1]byte
	n, end := reader.Read(extra[:])
	closeErr := reader.Close()
	return err == nil && n == 0 && end == io.EOF && closeErr == nil && input.Len() == 0
}

func (p *listData) chunk(i int) []byte {
	if i < 0 || i+1 >= len(p.chunkOffsets) {
		return nil
	}
	key := listChunkKey{page: p, chunk: i}
	listChunks.Lock()
	if element := listChunks.items[key]; element != nil {
		listChunks.order.MoveToFront(element)
		data := element.Value.(*listChunkEntry).data
		listChunks.Unlock()
		return data
	}
	listChunks.Unlock()

	start, end := p.chunkOffsets[i], p.chunkOffsets[i+1]
	if start < 0 || end <= start || end > p.bodyLen || p.reader == nil {
		return nil
	}
	size := min(listChunkSize, p.plain-i*listChunkSize)
	data := make([]byte, size)
	packed := make([]byte, end-start)
	if _, err := p.reader.ReadAt(packed, p.bodyAt+int64(start)); err != nil {
		return nil
	}
	if len(packed) == size {
		copy(data, packed)
	} else if !inflateListChunk(data, packed) {
		return nil
	}
	check := binary.LittleEndian.Uint32(p.header[4*(len(p.chunkOffsets)-1+i):])
	if crc32.ChecksumIEEE(data) != check {
		return nil
	}

	if len(data) <= listChunkCacheLimit {
		listChunks.Lock()
		if element := listChunks.items[key]; element != nil {
			listChunks.order.MoveToFront(element)
			data = element.Value.(*listChunkEntry).data
		} else {
			entry := &listChunkEntry{key: key, data: data}
			element := listChunks.order.PushFront(entry)
			listChunks.items[key] = element
			listChunks.bytes += len(data)
			for listChunks.bytes > listChunkCacheLimit {
				oldest := listChunks.order.Back()
				if oldest == nil {
					break
				}
				cached := oldest.Value.(*listChunkEntry)
				delete(listChunks.items, cached.key)
				listChunks.bytes -= len(cached.data)
				listChunks.order.Remove(oldest)
			}
		}
		listChunks.Unlock()
	}
	return data
}

func (p *listData) list(id int) []byte {
	if id < 0 || id >= p.count {
		return nil
	}
	base := p.index[id>>5]
	b, at := p.lengths[base.at:], int(base.offset)
	for i := id & 31; ; i-- {
		if len(b) == 0 {
			return nil
		}
		n := int(b[0])
		if n < 128 {
			b = b[1:]
		} else {
			v, k := binary.Uvarint(b)
			limit := p.plain
			if p.reader == nil { limit = len(p.raw) }
			if k <= 0 || v > uint64(limit) {
				return nil
			}
			n = int(v)
			b = b[k:]
		}
		if i == 0 {
			if p.reader == nil { // Legacy pages are already expanded.
				if n <= 0 || at < 0 || at+n > len(p.raw) { return nil }
				return p.raw[at : at+n]
			}
			if n <= 0 || at < 0 || at+n > p.plain {
				return nil
			}
			first, last := at/listChunkSize, (at+n-1)/listChunkSize
			if first == last {
				chunk := p.chunk(first)
				offset := at - first*listChunkSize
				if offset+n > len(chunk) {
					return nil
				}
				return chunk[offset : offset+n]
			}
			out := make([]byte, n)
			written := 0
			for chunkID := first; chunkID <= last; chunkID++ {
				chunk := p.chunk(chunkID)
				if chunk == nil {
					return nil
				}
				from := 0
				if chunkID == first {
					from = at - first*listChunkSize
				}
				to := len(chunk)
				if chunkID == last {
					to = at + n - chunkID*listChunkSize
				}
				if from < 0 || to < from || to > len(chunk) {
					return nil
				}
				written += copy(out[written:], chunk[from:to])
			}
			if written != n {
				return nil
			}
			return out
		}
		at += n
	}
}

func (p listPage) cost() int64 {
	if p.Vector || p.Size < 1 || p.Size > 2000000 || p.Plain < p.Size || p.Plain > 16<<20 ||
		p.Len <= 0 || p.Len > p.Plain || p.Info <= 0 || p.Info > 8<<20 || p.Raw < 0 || p.Raw > 8<<20 ||
		p.At < 8 || p.At > 1<<56 {
		return 0
	}
	chunks := (p.Plain + listChunkSize - 1) / listChunkSize
	// The compressed bytes stay resident; expanded data is shared in a
	// bounded LRU rather than retained once per posting page.
	return int64(max(p.Info, p.Raw) + 8*(chunks+1) + 8*((p.Size+31)/32))
}

func (p listPage) read(r io.ReaderAt) *listData {
	if p.cost() == 0 {
		return nil
	}
	chunks := (p.Plain + listChunkSize - 1) / listChunkSize
	input := make([]byte, p.Info)
	if _, err := r.ReadAt(input, p.At); err != nil {
		return nil
	}
	header := input
	if p.Raw != 0 {
		header = make([]byte, p.Raw)
		if !inflateListChunk(header, input[:p.Info]) {
			return nil
		}
	}
	if len(header) < 8*chunks+p.Size || crc32.ChecksumIEEE(header) != p.CRC {
		return nil
	}
	lengths := header[8*chunks:]
	pos := uint32(0)
	index := make([]checkpoint, (p.Size+31)/32)
	for i := 0; i < p.Size; i++ {
		if i&31 == 0 {
			index[i>>5] = checkpoint{uint32(len(header[8*chunks:]) - len(lengths)), pos}
		}
		size, k := binary.Uvarint(lengths)
		if k <= 0 || size == 0 || size > uint64(p.Plain)-uint64(pos) {
			return nil
		}
		pos += uint32(size)
		lengths = lengths[k:]
	}
	if len(lengths) != 0 || int(pos) != p.Plain {
		return nil
	}
	offsets := make([]int, chunks+1)
	for i := 0; i < chunks; i++ {
		size := int(binary.LittleEndian.Uint32(header[4*i:]))
		if size <= 0 || size > p.Len-offsets[i] {
			return nil
		}
		offsets[i+1] = offsets[i] + size
	}
	if offsets[chunks] != p.Len {
		return nil
	}
	return &listData{reader: r, at: p.At, bodyAt: p.At + int64(p.Info), bodyLen: p.Len, header: header, lengths: header[8*chunks:], chunkOffsets: offsets,
		index: index, count: p.Size, plain: p.Plain, info: p.Info}
}

func (l *local) selectedLists(w http.ResponseWriter, r *http.Request) {
	fail := func() { http.Error(w, "unavailable", 404) }
	slot, e := strconv.Atoi(r.URL.Query().Get("i"))
	start, err := strconv.Atoi(r.URL.Query().Get("s"))
	t := l.numbers[slot]
	if e != nil || err != nil || t == nil || t.byStart[start] == nil || r.Header.Get("X-Index") != "agron-v10" {
		fail()
		return
	}
	seg := t.byStart[start]
	if seg.listReady == nil {
		fail()
		return
	}
	var req []struct {
		Group int
		IDs   []int
	}
	if json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&req) != nil || len(req) == 0 || len(req) > 128 {
		fail()
		return
	}
	select {
	case <-seg.listReady:
	case <-r.Context().Done():
		return
	}
	var out []byte
	for _, q := range req {
		var p *listData
		if load := seg.fields[q.Group]; load != nil {
			field, ok := load()
			if !ok { fail(); return }
			if field.materialize != nil {
				field, ok = field.materialize()
				if !ok { fail(); return }
			}
			p = field.page
		} else if page, ok := seg.pages[q.Group]; ok {
			p = page.read(t.reader)
		}
		if p == nil { fail(); return }
		for _, id := range q.IDs {
			if id < 0 || id >= p.count {
				fail()
				return
			}
			b := p.list(id)
			if len(b) == 0 || len(out)+4+len(b) > 8<<20 {
				fail()
				return
			}
			out = binary.LittleEndian.AppendUint32(out, uint32(len(b)))
			out = append(out, b...)
		}
	}
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("Content-Length", strconv.Itoa(len(out)))
	w.Write(out)
}
