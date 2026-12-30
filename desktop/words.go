package main

import (
	"bytes"
	"compress/flate"
	"encoding/json"
	"hash/crc32"
	"io"
	"math/bits"
	"strings"
	"sync"
)

// The dictionary is an immutable list of normalized keys. A shared bank
// has either a bitmap or a packed mapping to local posting ordinals.
type wordBlock struct {
	At                    int64
	Len, Raw, Count, Bits int
	CRC, Check            uint32
	Bank                  *int
	Chars                 string
}
type wordData struct {
	once              sync.Once
	meta              wordBlock
	labels, selection []byte
	rank              []uint32
	count             int
	bank              *wordData
}
type wordCatalog struct{ keys, banks []wordData }
type wordField struct {
	keys        *wordData
	page        *listData
	codes       []byte
	stride      int
	materialize readField
}

func newCatalog(m pairSource) (*wordCatalog, int64) {
	if m.Compact < 2 || len(m.Lex) == 0 || len(m.Lex) > 200000 || len(m.Banks) > 32 {
		return nil, 0
	}
	var need int64
	c := &wordCatalog{keys: make([]wordData, len(m.Lex)), banks: make([]wordData, len(m.Banks))}
	for i, blocks := range [][]wordBlock{m.Banks, m.Lex} {
		dest := c.banks
		if i == 1 {
			dest = c.keys
		}
		for k, b := range blocks {
			if b.Len < 1 || b.Len > 16<<20 || b.Raw < 0 || b.Raw > 16<<20 || b.At < 8 {
				return nil, 0
			}
			d := &dest[k]
			d.meta = b
			if b.Bank != nil {
				j := *b.Bank
				if i == 0 || j < 0 || j >= len(c.banks) || b.Count < 1 || b.Count > m.Banks[j].Count || b.Bits < 0 || b.Bits > 24 {
					return nil, 0
				}
				d.bank = &c.banks[j]
				need += int64(b.Len)
			} else {
				if i == 0 && (b.Count < 1 || b.Count > 262144) {
					return nil, 0
				}
				n := max(b.Raw, b.Len)
				need += int64(n + 4*((n+127)/128))
			}
		}
	}
	for _, s := range m.Segments {
		for _, p := range s.Parts {
			if p.Lex < 0 || p.Lex >= len(c.keys) || p.Size < 1 || p.Size > 2000000 {
				return nil, 0
			}
			if p.Vector {
				if p.Bytes < 1 || p.Bytes > 3 || p.Rows != s.N || p.Plain != p.Bytes*p.Rows {
					return nil, 0
				}
				need += int64(p.Plain)
			} else if p.cost() == 0 {
				return nil, 0
			}
		}
	}
	return c, need
}

func wordBytes(r io.ReaderAt, at int64, size, plain int, crc uint32, packedCRC bool) []byte {
	if size < 1 || size > 16<<20 || plain < 0 || plain > 16<<20 || at < 8 {
		return nil
	}
	b := make([]byte, size)
	if _, e := r.ReadAt(b, at); e != nil {
		return nil
	}
	if packedCRC && crc32.ChecksumIEEE(b) != crc {
		return nil
	}
	if plain > 0 && plain != size {
		reader := flate.NewReader(bytes.NewReader(b))
		b = make([]byte, plain)
		_, e := io.ReadFull(reader, b)
		var extra [1]byte
		n, end := reader.Read(extra[:])
		if reader.Close() != nil || e != nil || end != io.EOF || n != 0 {
			return nil
		}
	}
	if !packedCRC && crc32.ChecksumIEEE(b) != crc {
		return nil
	}
	return b
}
func (w *wordData) load(r io.ReaderAt, want int) bool {
	w.once.Do(func() {
		b := w.meta
		if w.bank != nil {
			n := w.bank.meta.Count
			if !w.bank.load(r, n) || b.Count != want {
				return
			}
			data := wordBytes(r, b.At, b.Len, 0, b.Check, true)
			if b.Bits == 0 {
				if len(data) != (n+7)/8 {
					return
				}
				total := 0
				for _, x := range data {
					total += bits.OnesCount8(x)
				}
				if total != want || n&7 != 0 && data[len(data)-1]>>(n&7) != 0 {
					return
				}
			} else {
				if len(data) != (b.Bits*want+7)/8 {
					return
				}
				for i := 0; i < want; i++ {
					if int(pairValue(data, i*b.Bits, b.Bits)) >= n {
						return
					}
				}
			}
			w.selection = data
		} else {
			raw := wordBytes(r, b.At, b.Len, b.Raw, b.CRC, false)
			if !w.parse(raw, want) {
				return
			}
		}
		w.count = want
	})
	return w.count == want && want > 0
}

// Replace JSON punctuation in place with NUL. Only the exceptional
// dictionary containing escapes has to be parsed by the JSON decoder.
func (w *wordData) parse(raw []byte, want int) bool {
	if len(raw) < 4 || !bytes.HasPrefix(raw, []byte("[\"")) || !bytes.HasSuffix(raw, []byte("\"]")) {
		return false
	}
	out := raw[:0]
	count := 0
	if bytes.IndexByte(raw, '\\') >= 0 {
		var names []string
		if json.Unmarshal(raw, &names) != nil || len(names) != want {
			return false
		}
		for _, name := range names {
			for j := 0; j < len(name); j++ {
				if name[j] == 0 {
					return false
				}
			}
			out = append(out, name...)
			out = append(out, 0)
		}
		count = len(names)
	} else {
		for i := 2; i < len(raw)-1; {
			j := bytes.IndexByte(raw[i:], '"')
			if j < 0 {
				return false
			}
			out = append(out, raw[i:i+j]...)
			out = append(out, 0)
			count++
			i += j + 1
			if i == len(raw)-1 {
				break
			}
			if i+2 >= len(raw) || raw[i] != ',' || raw[i+1] != '"' {
				return false
			}
			i += 2
		}
	}
	if count != want {
		return false
	}
	w.rank = make([]uint32, (len(out)+127)/128)
	base := uint32(0)
	for k := range w.rank {
		w.rank[k] = base
		base += uint32(bytes.Count(out[k*128:min(len(out), k*128+128)], []byte{0}))
	}
	w.labels = out
	return base == uint32(count)
}

// Bind each column before publishing the table. Either the foreground
// query or the background loader can claim it. Both see the same result,
// including a failure. The loader visits every cell before closing r.
type readField func() (wordField, bool)

func (c *wordCatalog) bind(r io.ReaderAt, parts map[int]listPage) map[int]readField {
	result := make(map[int]readField, len(parts))
	for id, p := range parts {
		keys := &c.keys[p.Lex]
		// Address vectors and posting pages can be orders of magnitude
		// larger than their dictionaries. Resolve them only on a hit or
		// when the background loader reaches the field.
		payload := sync.OnceValues(func() (wordField, bool) {
			f := wordField{keys: keys}
			if p.Vector {
				f.stride = p.Bytes
				f.codes = wordBytes(r, p.At, p.Len, p.Plain, p.CRC, true)
				return f, len(f.codes) == p.Plain
			}
			f.page = p.read(r)
			return f, f.page != nil
		})
		result[id] = func() (wordField, bool) {
			return wordField{keys: keys, materialize: payload}, keys.load(r, p.Size)
		}
	}
	return result
}

type wordCondition struct {
	Text                          string
	Edge                          string
	Groups, Skip                  []int
	Digits, Phone, Exact, Integer bool
	Field                         *int
	Age                           *ageFilter
}
type lookup struct {
	wordCondition
	banks map[*wordData][]byte
}

// A shared bank can serve many segments in one request. Compute the
// matching ordinals once, including the negative result.
func (q *lookup) bankHits(bank *wordData) []byte {
	if flags, ok := q.banks[bank]; ok {
		return flags
	}
	var flags []byte
	bank.hits(q, func(i int) {
		if flags == nil {
			flags = make([]byte, (bank.count+7)/8)
		}
		flags[i>>3] |= 1 << (i & 7)
	})
	q.banks[bank] = flags
	return flags
}

func (w *wordData) hits(q *lookup, emit func(int)) {
	if w.meta.Chars != "" {
		for _, c := range q.Text {
			if !strings.ContainsRune(w.meta.Chars, c) {
				return
			}
		}
	}
	if w.bank != nil {
		flags := q.bankHits(w.bank)
		if flags == nil {
			return
		}
		if b := w.meta.Bits; b > 0 {
			for i := 0; i < w.count; i++ {
				j := pairValue(w.selection, b*i, b)
				if flags[j>>3]&(1<<(j&7)) != 0 {
					emit(i)
				}
			}
		} else {
			base := 0
			for i, x := range w.selection {
				for y := x & flags[i]; y != 0; y &= y - 1 {
					emit(base + bits.OnesCount8(x&((y&-y)-1)))
				}
				base += bits.OnesCount8(x)
			}
		}
		return
	}
	// Numeric-only dictionaries accept zero-padded forms of the same
	// house or booth number. Other alphabets stay with the existing matcher.
	if q.Integer || q.Edge == "blank" || q.Edge == "missing" {
		for pos, id := 0, 0; pos < len(w.labels); id++ {
			n := bytes.IndexByte(w.labels[pos:], 0)
			if n < 0 {
				return
			}
			key := w.labels[pos : pos+n]
			pos += n + 1
			if q.Integer {
				for len(key) > 1 && key[0] == '0' {
					key = key[1:]
				}
				if string(key) == q.Text {
					emit(id)
				}
			} else if len(key) == 0 || q.Edge == "missing" && len(bytes.Trim(key, " ")) == 0 {
				emit(id)
			}
		}
		return
	}
	needle := []byte(q.Text)
	if len(needle) == 0 {
		return
	}
	left, right := q.Exact || q.Edge == "start", q.Exact || q.Edge == "end"
	b := w.labels
	last := -1
	for pos := 0; pos < len(b); {
		j := bytes.Index(b[pos:], needle)
		if j < 0 {
			return
		}
		i := pos + j
		pos = i + 1
		if left && i > 0 && b[i-1] != 0 || right && (i+len(needle) >= len(b) || b[i+len(needle)] != 0) {
			continue
		}
		id := int(w.rank[i>>7]) + bytes.Count(b[i&^127:i], []byte{0})
		if id != last {
			emit(id)
			last = id
		}
	}
}
