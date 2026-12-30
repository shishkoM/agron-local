package main

import (
	"encoding/binary"
	"fmt"
	"strings"
	"testing"
)

func TestNumericMasks(t *testing.T) {
	for _, n := range []int{1, 15, 16, 17, 31, 32, 33, 515} {
		s := numericSegment{n: n}
		b := s.newColumn(3, 6, n)
		labels := []string{"001234567890", "1", "", "000", "12345", "6970", "55555555", "12345678901"}
		for row := 0; row < n; row++ {
			v := labels[row%len(labels)]
			for j := 0; j < len(v); j++ {
				shift := 4 * (j % 2)
				at := row + (j/2)*n
				b[at] = b[at]&^byte(15<<shift) | (v[len(v)-1-j]-48)<<shift
			}
		}
		for _, q := range []string{"0", "00", "70", "69", "01", "1", "123", "2345", "901", "012345", "001234567890", "567890", "0000", "5555", "12345678901", "8901", "12"} {
			mask := make([]byte, (n+31)/32*4)
			scanNumber(b, n, q, mask)
			for i := 0; i < n; i++ {
				if (mask[i/8]&(1<<(i%8)) != 0) != strings.Contains(labels[i%len(labels)], q) {
					t.Fatalf("n=%d row=%d query=%s", n, i, q)
				}
			}
		}
	}
}

func TestShortColumns(t *testing.T) {
	s := numericSegment{n: 4}
	p := pairBlock{Column: []byte("3"), Chars: "0123", Width: 3}
	if !useColumn(p) || !s.addShortColumn(p, []byte{'0', '3', 0, '2', '1', '2', 0, 0, '2', 0, 0, 0}, 4) {
		t.Fatal("expected short column")
	}
	for term, expected := range map[string]byte{"0": 1, "32": 2, "12": 1, "2": 11, "20": 0} {
		mask := make([]byte, 4)
		scanNumber(s.columns[0].bytes, 4, term, mask)
		if mask[0]&15 != expected {
			t.Fatalf("%s got %d", term, mask[0])
		}
	}
}

func TestPackedNumericColumns(t *testing.T) {
	// Every four-digit group occurs in each of the two packed positions.
	const n = 10000
	var decimals, ids []byte
	var previous uint64
	for i := 0; i < n; i++ {
		v := uint64(i*10000 + ((i * 37) % 10000))
		decimals = binary.LittleEndian.AppendUint32(decimals, uint32(v))
		key := 1000000000 + v
		ids = binary.AppendUvarint(ids, key-previous)
		previous = key
		ids = binary.AppendVarint(ids, int64(min(i, 1)))
	}
	var s numericSegment
	id := s.newColumn(-1, 5, n)
	block := pairBlock{Count: n, Delta: 1}
	if !block.decodeIDs(ids, make([]uint32, 2*n), n, nil, id) {
		t.Fatal("id decode")
	}
	for _, tc := range []struct {
		width int
		base  int64
	}{{9, 0}, {10, 0}, {10, 9000000000}} {
		d := pairBlock{Column: []byte("3"), Width: tc.width, Decimal: []int64{tc.base, 32, n, 0}}
		if !s.addColumn(d, decimals, n) {
			t.Fatal("decimal decode")
		}
		column := s.columns[len(s.columns)-1]
		if !column.dense {
			t.Fatal("expected dense column")
		}
		for i := 0; i < n; i++ {
			v := int64(binary.LittleEndian.Uint32(decimals[4*i:])) + tc.base
			text := fmt.Sprintf("%0*d", tc.width, v)
			for j := 0; j < 10; j++ {
				expect := byte(15)
				if j < tc.width {
					expect = text[tc.width-1-j] - '0'
				}
				at, shift := i+n*(j/2), 4*(j%2)
				if column.bytes[at]>>shift&15 != expect || tc.width == 9 && id[at]>>shift&15 != expect {
					t.Fatalf("row %d digit %d differs from %s", i, j, text)
				}
			}
		}
	}
	d := pairBlock{Column: []byte("3"), Width: 9, Decimal: []int64{999999999, 0, 1, 0}}
	if !s.addColumn(d, []byte{2}, 3) {
		t.Fatal("sparse decimal")
	}
	last := s.columns[len(s.columns)-1]
	if last.dense || last.bytes[0] != 255 || last.bytes[1] != 0x99 || last.bytes[2] != 255 || last.bytes[13] != 0xf9 {
		t.Fatal("missing cells or leading nibble")
	}
	d.Decimal[0]++
	if s.addColumn(d, []byte{2}, 3) {
		t.Fatal("accepted overflow")
	}
}
