package main

import (
	"bytes"
	"compress/flate"
	"encoding/binary"
	"hash/crc32"
	"net/http/httptest"
	"testing"
)

func TestPairReplayBoundariesAndChecksums(t *testing.T) {
	// Original column planes have separators, blanks and a partial last word.
	const rows = 35
	encoded := make([]byte, rows*4)
	for i, s := range map[int]string{0: "0000", 1: "01-2", 3: "9/09", 31: "9999", 32: "1000", 34: "1111"} {
		for j := 0; j < len(s); j++ {
			encoded[j*rows+i] = s[j]
		}
	}
	var out bytes.Buffer
	w, err := flate.NewWriter(&out, flate.BestSpeed)
	if err != nil {
		t.Fatal(err)
	}
	w.Write(encoded)
	w.Close()
	page := out.Bytes()
	if len(page) >= len(encoded) {
		t.Fatal("expected a compressed page")
	}
	file := append(make([]byte, 8), page...)
	part := pairBlock{At: 8, Len: len(page), Width: 4, Plain: len(encoded), Column: []byte("3"), CRC: crc32.ChecksumIEEE(page)}
	hidden := pairBlock{Column: []byte("1")}
	phone := pairBlock{Column: []byte(`"phone"`)}
	seg := pairSegment{N: rows, Digits: []pairBlock{part, hidden, phone}}
	expected := make([]byte, 800)
	for key, ids := range map[int][]int{0: {0, 32}, 1: {1}, 9: {3}, 99: {31}, 10: {32}, 11: {34}} {
		for _, i := range ids {
			expected[8*key+i/8] |= 1 << (i & 7)
		}
	}
	crc := crc32.ChecksumIEEE(expected)
	hint := pairHints{Replay: []uint32{crc, crc}, Skip: []int{1}}
	p := pairIndex{stride: 16}
	run := func() bool { return p.fill(bytes.NewReader(file), []pairSegment{seg, seg}, hint) }
	if !run() {
		t.Fatal("failed to regenerate a checked mask")
	}
	for i := 0; i < 100; i++ {
		want := bytes.Repeat(expected[i*8:(i+1)*8], 2)
		if !bytes.Equal(want, p.data[16*i:16*(i+1)]) {
			t.Fatalf("wrong pair %02d", i)
		}
	}
	hint.Replay[0] ^= 1
	if run() {
		t.Fatal("accepted mismatched reconstruction")
	}
	hint.Replay[0] ^= 1
	file[8] ^= 1
	if run() {
		t.Fatal("accepted corrupt numeric page")
	}
}

func TestPairReplayPackedAndSparseValues(t *testing.T) {
	for _, tc := range []struct {
		block pairBlock
		data  []byte
		want  []string
	}{
		{pairBlock{Width: 4, Decimal: []int64{12, 1, 2, 0}}, []byte{5, 2}, []string{"0012", "", "0013"}},
		{pairBlock{Width: 10, Decimal: []int64{(2024*12+1)*31 + 28, 0, 3, 1}}, []byte{0}, []string{"2024-02-29", "2024-02-29", "2024-02-29"}},
		{pairBlock{Width: 10, Decimal: []int64{0, 32, 3, 0}}, []byte{0, 0, 0, 0, 255, 255, 255, 255, 1, 0, 0, 0}, []string{"0000000000", "4294967295", "0000000001"}},
	} {
		masks := make([]uint32, 100)
		if !tc.block.addDecimals(tc.data, 3, masks) {
			t.Fatal("decode")
		}
		checkPairs(t, masks, tc.want)
		if tc.block.addDecimals(tc.data[:len(tc.data)-1], 3, masks) {
			t.Fatal("accepted truncation")
		}
	}
	// Same original values using varints and bit-packed absolute codes.
	var delta []byte
	for _, p := range [][2]int{{12, 2}, {22, -1}, {99, -1}} {
		delta = binary.AppendUvarint(delta, uint64(p[0]))
		delta = binary.AppendVarint(delta, int64(p[1]))
	}
	for _, tc := range []struct {
		delta int
		data  []byte
	}{
		{1, delta}, {0, []byte{8, 12, 34, 133, 2, 1, 0}},
	} {
		masks := make([]uint32, 100)
		block := pairBlock{Count: 3, Delta: tc.delta}
		if !block.addIDs(tc.data, make([]uint32, 6), 3, masks) {
			t.Fatal("decode IDs")
		}
		checkPairs(t, masks, []string{"33", "4", "2"})
		if block.addIDs(tc.data[:len(tc.data)-1], make([]uint32, 6), 3, masks) {
			t.Fatal("truncated IDs")
		}
	}
}
func checkPairs(t *testing.T, mask []uint32, values []string) {
	t.Helper()
	var expected [100]uint32
	for i, v := range values {
		for j := 1; j < len(v); j++ {
			a, b := v[j-1]-'0', v[j]-'0'
			if a < 10 && b < 10 {
				expected[a*10+b] |= 1 << i
			}
		}
	}
	for i, v := range expected {
		if mask[i] != v {
			t.Fatalf("%02d: got %v want %v", i, mask[i], v)
		}
	}
}
func TestPairEndpointBoundsAndFailure(t *testing.T) {
	p := &pairIndex{ready: make(chan struct{}), stride: 4, data: make([]byte, 400)}
	p.data[396] = 42
	close(p.ready)
	l := local{pairs: map[int]*pairIndex{1: p}}
	request := func(q string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		l.servePairs(w, httptest.NewRequest("GET", "http://local/pairs?"+q, nil))
		return w
	}
	for _, q := range []string{"i=1&k=100", "i=0&k=00", "i=1&k=-1", "i=1", "k=10"} {
		if request(q).Code == 200 {
			t.Fatal(q)
		}
	}
	if w := request("i=1&k=99"); w.Code != 200 || !bytes.Equal(w.Body.Bytes(), []byte{42, 0, 0, 0}) {
		t.Fatal("pair read")
	}
	p.data = nil
	if request("i=1&k=99").Code == 200 {
		t.Fatal("failed replay served partial results")
	}
}
