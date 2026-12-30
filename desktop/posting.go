package main

import (
	"encoding/binary"
	"math/bits"
)

// Decode a validated index list straight into a union mask. Complements
// never clear a bit set by another field. Unknown formats fall back.
func includePosting(b []byte, n int, out []byte) bool {
	if len(b) == 0 || len(out) < (n+7)/8 {
		return false
	}
	tag := b[0]
	b = b[1:]
	read := func() int {
		if len(b) > 0 && b[0] < 128 {
			v := b[0]
			b = b[1:]
			return int(v)
		}
		v, k := binary.Uvarint(b)
		if k <= 0 || v > uint64(n) {
			return -1
		}
		b = b[k:]
		return int(v)
	}
	put := func(row int) { out[row>>3] |= 1 << (row & 7) }
	at := 0
	switch tag {
	case 0, 7:
		prior := 0
		for len(b) > 0 {
			v := read()
			if v < 0 || at+v >= n {
				return false
			}
			at += v
			if tag == 0 {
				put(at)
			} else {
				for prior < at {
					put(prior)
					prior++
				}
				prior = at + 1
			}
		}
		if tag == 7 {
			for prior < n {
				put(prior)
				prior++
			}
		}
	case 1:
		if len(b) != (n+7)/8 {
			return false
		}
		for i, x := range b {
			out[i] |= x
		}
	case 2:
		for i := range out {
			out[i] = 255
		}
	case 3:
		start, stride, k := read(), read(), read()
		if start < 0 || stride <= 0 || k < 1 || k > n || start+(k-1)*stride >= n || len(b) > 0 {
			return false
		}
		for j := 0; j < k; j++ {
			put(start)
			start += stride
		}
	case 4:
		for len(b) > 0 {
			gap, extra := read(), read()
			if gap < 0 || extra < 0 || at+gap+extra >= n {
				return false
			}
			at += gap
			for end := at + extra + 1; at < end; at++ {
				put(at)
			}
		}
	case 5:
		if len(b) < 2 {
			return false
		}
		width := int(b[0])
		b = b[1:]
		k := read()
		if width > 30 || k <= 0 || k > n {
			return false
		}
		upper := (width*k + 7) / 8
		if upper >= len(b) {
			return false
		}
		rank := 0
		for pos, x := range b[upper:] {
			for ; x != 0; x &= x - 1 {
				if rank >= k {
					return false
				}
				high := pos*8 + bits.TrailingZeros8(x) - rank
				row := (high << width) + int(pairValue(b, rank*width, width))
				if row < 0 || row >= n {
					return false
				}
				put(row)
				rank++
			}
		}
		return rank == k
	case 6:
		k := read()
		if k <= 0 || k > n {
			return false
		}
		for k > 0 {
			if len(b) == 0 {
				return false
			}
			width := int(b[0])
			b = b[1:]
			count := min(k, 128)
			size := (width*count + 7) / 8
			if width > 20 || len(b) < size {
				return false
			}
			for j := 0; j < count; j++ {
				at += int(pairValue(b, j*width, width))
				if at >= n {
					return false
				}
				put(at)
			}
			b = b[size:]
			k -= count
		}
		return len(b) == 0
	default:
		return false
	}
	return true
}

func (f wordField) union(q *lookup, n int, out []byte) bool {
	var hits []byte
	ok := true
	f.keys.hits(q, func(id int) {
		if !ok {
			return
		}
		if f.materialize != nil {
			f, ok = f.materialize()
			if !ok {
				return
			}
		}
		if f.page != nil {
			ok = includePosting(f.page.list(id), n, out)
			return
		}
		if hits == nil {
			hits = make([]byte, f.keys.count)
		}
		hits[id] = 1
	})
	if !ok {
		return false
	}
	if hits == nil {
		return true
	}
	for i := 0; i < n; i++ {
		v := int(f.codes[i])
		if f.stride > 1 {
			v |= int(f.codes[n+i]) << 8
		}
		if f.stride > 2 {
			v |= int(f.codes[n*2+i]) << 16
		}
		if v >= len(hits) {
			return false
		}
		if hits[v] != 0 {
			out[i>>3] |= 1 << (i & 7)
		}
	}
	return true
}
