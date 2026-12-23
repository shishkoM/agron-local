package main

import (
	"encoding/binary"
	"encoding/json"
	"io"
	"net/http"
	"slices"
	"strconv"
	"strings"
)

func (q wordCondition) valid() bool {
	if q.Edge == "blank" || q.Edge == "missing" {
		return q.Text == "" && !q.Integer && !q.Digits && len(q.Groups) <= 96 && len(q.Skip) == 0
	}
	if q.Text == "" || len(q.Text) > 256 || strings.IndexByte(q.Text, 0) >= 0 || len(q.Groups) > 96 || len(q.Skip) > 32 {
		return false
	}
	if q.Digits || q.Integer || q.Field != nil {
		if len(q.Text) > 12 {
			return false
		}
		for _, c := range q.Text {
			if c < '0' || c > '9' {
				return false
			}
		}
	}
	return q.Edge == "prefix" && q.Field != nil || q.Edge == "" || q.Edge == "start" || q.Edge == "end"
}
func (s *numericSegment) apply(q *lookup, mask, home []byte) bool {
	if q.Field != nil {
		if !s.ok || *q.Field < 0 {
			return false
		}
		if q.Age != nil {
			for _, c := range s.days {
				if c.field == *q.Field && c.rows == nil {
					c.ages(*q.Age, mask)
					return true
				}
			}
		} else {
			for _, c := range s.columns {
				if c.field == *q.Field && c.dense {
					if q.Edge != "blank" {
						if q.Exact || q.Edge == "prefix" {
							c.anchored(s.n, q.Text, q.Exact, mask)
						} else {
							c.scan(s.n, q.Text, mask)
						}
					}
					for j := s.n; j < len(mask)*8; j++ {
						mask[j>>3] &= ^byte(1 << (j & 7))
					}
					return true
				}
			}
		}
		return false
	}
	for _, id := range q.Groups {
		read := s.fields[id]
		if read == nil {
			continue
		}
		f, ok := read()
		if !ok {
			return false
		}
		dest := mask
		if slices.Contains(q.Skip, id) {
			dest = home
		}
		if !f.union(q, s.n, dest) {
			return false
		}
	}
	if q.Digits {
		if !s.ok {
			return false
		}
		s.scanDigits(digitRequest{Phone: q.Phone, Exact: q.Exact, Skip: q.Skip}, q.Text, mask, home)
	}
	for j := s.n; j < len(mask)*8; j++ {
		mask[j>>3] &= ^byte(1 << (j & 7))
		if home != nil {
			home[j>>3] &= ^byte(1 << (j & 7))
		}
	}
	return true
}

// Each request names a contiguous group of segments in a pre-enumerated
// table. A partial reply is unusable: the client checks the exact size.
func (l *local) batch(w http.ResponseWriter, r *http.Request) {
	fail := func() { http.Error(w, "unavailable", 404) }
	slot, e := strconv.Atoi(r.URL.Query().Get("i"))
	t := l.numbers[slot]
	if e != nil || t == nil || t.catalog == nil || r.Header.Get("X-Index") != "agron-v10" {
		fail()
		return
	}
	var req struct {
		Start, Count int
		Terms        []wordCondition
	}
	if json.NewDecoder(io.LimitReader(r.Body, 16384)).Decode(&req) != nil || len(req.Terms) < 1 || len(req.Terms) > 8 || req.Count < 1 || req.Count > 24 {
		fail()
		return
	}
	qs := make([]lookup, len(req.Terms))
	masks := len(req.Terms)
	needNumbers := false
	for i, q := range req.Terms {
		if !q.valid() {
			fail()
			return
		}
		needNumbers = needNumbers || q.Field != nil || q.Digits
		qs[i] = lookup{q, make(map[*wordData][]byte)}
		if len(q.Skip) > 0 {
			masks++
		}
	}
	parts := make([]*numericSegment, req.Count)
	length := 0
	for i := range parts {
		s := t.byStart[req.Start]
		if s == nil || s.listReady == nil {
			fail()
			return
		}
		req.Start += s.n
		parts[i] = s
		length += (s.n + 31) / 32 * 4 * masks
	}
	if length > 16<<20 {
		fail()
		return
	}
	var work []byte
	select {
	case work = <-batchBuffers:
	default:
	}
	if cap(work) < 2*length {
		work = make([]byte, 2*length)
	} else {
		work = work[:2*length]
		clear(work[:length])
	}
	defer func() {
		if cap(work) <= 4<<20 {
			select {
			case batchBuffers <- work:
			default:
			}
		}
	}()
	buf := work[:length]
	out := buf
	for _, s := range parts {
		if needNumbers {
			select {
			case <-s.done:
			case <-r.Context().Done():
				return
			}
		}
		select {
		case pairWorkers <- struct{}{}:
		case <-r.Context().Done():
			return
		}
		size := (s.n + 31) / 32 * 4
		for k := range qs {
			q := &qs[k]
			mask := out[:size]
			out = out[size:]
			var home []byte
			if len(q.Skip) > 0 {
				home = out[:size]
				out = out[size:]
			}
			if !s.apply(q, mask, home) {
				<-pairWorkers
				fail()
				return
			}
		}
		<-pairWorkers
	}
	if length >= 128 {
		if sparse := sparseWords(buf, work[length:]); sparse != nil {
			w.Header().Set("X-Mask", "sparse")
			buf = sparse
			length = len(buf)
		}
	}
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("Content-Length", strconv.Itoa(length))
	w.Write(buf)
}

// Two bounded workspaces are sufficient for the normal request pipeline.
// Sparse frames contain one bitmap per 32 words, then only the nonzero
// words in ascending order. A dense result travels unmodified.
var batchBuffers = make(chan []byte, 2)

func sparseWords(src, dst []byte) []byte {
	size := len(src)
	if size%4 != 0 || len(dst) < size {
		return nil
	}
	j := 0
	for i := 0; i < size; {
		head := j
		j += 4
		if j >= size {
			return nil
		}
		var flags uint32
		end := min(i+128, size)
		for bit := uint32(1); i < end; bit <<= 1 {
			v := binary.LittleEndian.Uint32(src[i:])
			i += 4
			if v != 0 {
				if j+4 >= size {
					return nil
				}
				flags |= bit
				binary.LittleEndian.PutUint32(dst[j:], v)
				j += 4
			}
		}
		binary.LittleEndian.PutUint32(dst[head:], flags)
	}
	if j >= size-size/8 {
		return nil
	}
	return dst[:j]
}
