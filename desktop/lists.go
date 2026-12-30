package main

import (
	"bytes"
	"compress/flate"
	"encoding/binary"
	"encoding/json"
	"hash/crc32"
	"io"
	"net/http"
	"strconv"
)

// Keep the larger posting pages on the launcher side. Workers transmit
// dictionary ordinals, never the query. Return only the corresponding
// list payloads, in the requested order, to the existing list decoder.
type listPage struct {
	At                          int64
	Vector                      bool
	Size, Info, Raw, Len, Plain int
	Lex, Rows, Bytes            int
	CRC                         uint32
}
type listData struct {
	raw     []byte
	lengths []byte
	index   []checkpoint
	count   int
}

// Each checkpoint covers 32 posting numbers. Leave the other lengths
// in the exact variable-width encoding used in the primary index.
type checkpoint struct{ at, offset uint32 }

func (p *listData) list(id int) []byte {
	if id < 0 || id >= p.count {
		return nil
	}
	base := p.index[id>>5]
	b, at := p.lengths[base.at:], int(base.offset)
	for i := id & 31; ; i-- {
		n := int(b[0])
		if n < 128 {
			b = b[1:]
		} else {
			v, k := binary.Uvarint(b)
			n = int(v)
			b = b[k:]
		}
		if i == 0 {
			return p.raw[at : at+n]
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
	return int64(p.Plain + max(p.Raw, p.Info) + 8*((p.Size+31)/32))
}

func (p listPage) read(r io.ReaderAt) *listData {
	if p.cost() == 0 {
		return nil
	}
	const page = 32768
	n := (p.Plain + page - 1) / page
	input := make([]byte, p.Info+p.Len)
	if _, err := r.ReadAt(input, p.At); err != nil {
		return nil
	}
	var decoder io.ReadCloser
	unpack := func(dst, src []byte) bool {
		if len(src) == len(dst) {
			copy(dst, src)
			return true
		}
		buf := bytes.NewReader(src)
		if decoder == nil {
			decoder = flate.NewReader(buf)
		} else if decoder.(flate.Resetter).Reset(buf, nil) != nil {
			return false
		}
		_, err := io.ReadFull(decoder, dst)
		var extra [1]byte
		count, end := decoder.Read(extra[:])
		return decoder.Close() == nil && err == nil && count == 0 && end == io.EOF && buf.Len() == 0
	}
	header := input[:p.Info]
	if p.Raw != 0 {
		header = make([]byte, p.Raw)
		if !unpack(header, input[:p.Info]) {
			return nil
		}
	}
	if len(header) < 8*n+p.Size || crc32.ChecksumIEEE(header) != p.CRC {
		return nil
	}
	lengths := header[8*n:]
	pos := uint32(0)
	index := make([]checkpoint, (p.Size+31)/32)
	all := lengths
	for i := 0; i < p.Size; i++ {
		if i&31 == 0 {
			index[i>>5] = checkpoint{uint32(len(all) - len(lengths)), pos}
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
	data := make([]byte, p.Plain)
	b := input[p.Info:]
	for i := 0; i < n; i++ {
		size := int(binary.LittleEndian.Uint32(header[4*i:]))
		check := binary.LittleEndian.Uint32(header[4*(n+i):])
		out := data[i*page : min((i+1)*page, len(data))]
		if size <= 0 || size > len(b) || size > len(out) || crc32.ChecksumIEEE(b[:size]) != check || !unpack(out, b[:size]) {
			return nil
		}
		b = b[size:]
	}
	if len(b) != 0 {
		return nil
	}
	if p.Raw == 0 {
		all = bytes.Clone(all)
	}
	return &listData{data, all, index, p.Size}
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
		p := seg.lists[q.Group]
		if p == nil {
			fail()
			return
		}
		for _, id := range q.IDs {
			if id < 0 || id >= p.count {
				fail()
				return
			}
			b := p.list(id)
			if len(out)+4+len(b) > 8<<20 {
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
