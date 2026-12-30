package main

import (
	"bytes"
	"context"
	"encoding/binary"
	"reflect"
	"strings"
	"testing"
	"time"
)

func TestBatchLists(t *testing.T) {
	// Each form must add to the mask, preserving row zero from another group.
	for _, test := range []struct {
		src  []byte
		want byte
	}{
		{[]byte{0, 1, 2, 2}, 43}, {[]byte{1, 42}, 43}, {[]byte{2}, 255},
		{[]byte{3, 1, 2, 3}, 43}, {[]byte{4, 1, 2}, 15},
		{[]byte{5, 1, 3, 7, 21}, 43}, {[]byte{6, 3, 2, 41}, 43}, {[]byte{7, 1, 2, 2}, 213},
	} {
		dest := []byte{1}
		if !includePosting(test.src, 8, dest) || dest[0] != test.want {
			t.Fatalf("tag %d got %d", test.src[0], dest[0])
		}
	}
	for _, src := range [][]byte{nil, {1}, {3, 0, 0, 3}, {4, 1}, {7, 10}, {0, 128}, {6, 1, 99}, {229}} {
		if includePosting(src, 8, []byte{1}) {
			t.Fatalf("accepted invalid list %v", src)
		}
	}
	p := listData{count: 100}
	for i := 0; i < p.count; i++ {
		if i%32 == 0 {
			p.index = append(p.index, checkpoint{uint32(len(p.lengths)), uint32(len(p.raw))})
		}
		p.lengths = binary.AppendUvarint(p.lengths, uint64(2*i+1))
		p.raw = append(p.raw, bytes.Repeat([]byte{byte(i)}, 2*i+1)...)
	}
	for i := p.count - 1; i >= 0; i-- {
		if !bytes.Equal(p.list(i), bytes.Repeat([]byte{byte(i)}, 2*i+1)) {
			t.Fatal(i)
		}
	}
}
func TestBatchKeys(t *testing.T) {
	w := wordData{}
	if !w.parse([]byte(`["א","יעקב","יעקבי","בן יעקב","007","7","","א\"ב"]`), 8) {
		t.Fatal("parse")
	}
	for _, test := range []struct {
		q    wordCondition
		want []int
	}{
		{wordCondition{Text: "יעקב"}, []int{1, 2, 3}},
		{wordCondition{Text: "יעקב", Edge: "end"}, []int{1, 3}},
		{wordCondition{Text: "יעקב", Edge: "start"}, []int{1, 2}},
		{wordCondition{Text: "יעקב", Exact: true}, []int{1}},
		{wordCondition{Text: "7", Integer: true}, []int{4, 5}},
		{wordCondition{Edge: "missing"}, []int{6}},
	} {
		var got []int
		w.hits(&lookup{wordCondition: test.q}, func(i int) { got = append(got, i) })
		if !reflect.DeepEqual(got, test.want) {
			t.Fatalf("%v got %v", test.q, got)
		}
	}
	w.count = 8
	f := wordField{keys: &w, codes: []byte{1, 2, 3, 0}, stride: 1}
	s := numericSegment{n: 4, fields: map[int]readField{3: func() (wordField, bool) { return f, true }}}
	out, suppressed := []byte{8, 0, 0, 0}, make([]byte, 4)
	q := &lookup{wordCondition: wordCondition{Text: "יעקב", Groups: []int{3}, Skip: []int{3}}}
	if !s.apply(q, out, suppressed) || out[0] != 8 || suppressed[0] != 7 {
		t.Fatal(out, suppressed)
	}
}
func TestCollapsedColumns(t *testing.T) {
	const n = 4099
	for _, gaps := range []bool{true, false} {
		s := numericSegment{n: n}
		v := s.newColumn(1, 3, n)
		for i := 0; i < n; i++ {
			if gaps && i%3 == 0 {
				continue
			}
			v[i] = bcd[i%100]
			v[n+i] = 0x45
			v[n*2+i] = 0x12
		}
		c := s.columns[0]
		c.width = 6
		c.shrink(n)
		if len(c.bytes) >= len(v) {
			t.Fatal("no savings")
		}
		for _, term := range []string{"1", "45", "24", "124", "12450", "124500", "124599", "0", "99", "04", "23"} {
			a, b := make([]byte, (n+31)/32*4), make([]byte, (n+31)/32*4)
			c.scan(n, term, a)
			scanNumber(v, n, term, b)
			for i := 0; i < n; i++ {
				if (a[i/8]^b[i/8])&(1<<(i&7)) != 0 {
					t.Fatal(term, gaps, i)
				}
			}
		}
	}
	s := numericSegment{n: n}
	v := s.newColumn(2, 2, n)
	copy(v, bytes.Repeat([]byte{0x12}, n*2))
	c := s.columns[0]
	c.shrink(n)
	a := make([]byte, (n+31)/32*4)
	c.scan(n, "1212", a)
	if len(c.bytes) != 16 || a[1] != 255 {
		t.Fatal("constant")
	}
}
func TestBatchCalendar(t *testing.T) {
	// Leap day, invalid 30 February and 1 March.
	c := dayColumn{base: (2024*12+1)*31 + 28, high: 3, small: []byte{0, 1, 3}}
	for _, md := range []int{228, 229, 301} {
		out := []byte{0}
		c.ages(ageFilter{Year: 2024, MD: md}, out)
		if out[0] != map[int]byte{228: 0, 229: 1, 301: 5}[md] {
			t.Fatal(md, out)
		}
	}
}
func TestSparseFrame(t *testing.T) {
	b := make([]byte, 132)
	b[0] = 42
	b[124] = 2
	b[128] = 3
	got := sparseWords(b, make([]byte, len(b)))
	if len(got) != 20 || binary.LittleEndian.Uint32(got) != 0x80000001 || got[4] != 42 || got[8] != 2 || got[12] != 1 || got[16] != 3 {
		t.Fatal(got)
	}
	if sparseWords([]byte(strings.Repeat("a", 132)), b) != nil {
		t.Fatal("expanded dense response")
	}
}

// Exhaust all pairs of 4-bit masks. An address can contribute to either
// term, but a blocked row must satisfy both terms outside that address.
func TestJoinWithAddressSuppression(t *testing.T) {
	keys := &wordData{count: 2}
	if !keys.parse([]byte(`["a","b"]`), 2) {
		t.Fatal("dictionary")
	}
	makeField := func(a, b byte) readField {
		return func() (wordField, bool) {
			return wordField{keys: keys, page: &listData{index: []checkpoint{{}}, count: 2, lengths: []byte{2, 2}, raw: []byte{1, a, 1, b}}}, true
		}
	}
	s := numericSegment{n: 4, fields: map[int]readField{}}
	terms := []lookup{
		{wordCondition: wordCondition{Text: "a", Groups: []int{1, 2}, Skip: []int{2}}},
		{wordCondition: wordCondition{Text: "b", Groups: []int{1, 2}, Skip: []int{2}}},
	}
	for a := byte(0); a < 16; a++ {
		for b := byte(0); b < 16; b++ {
			s.fields[1] = makeField(a, b)
			for home := byte(0); home < 16; home++ {
				s.fields[2] = makeField(home, 15-home)
				var out, tmp [8]byte
				if !s.batchMasks(context.Background(), terms, out[:], true, true, tmp[:]) || out[0] != a&b || out[4] != (a|home)&(b|(15-home)) {
					t.Fatalf("a=%d b=%d home=%d got=%v", a, b, home, out)
				}
			}
		}
	}
}
func TestNoHitSkipsPostingsAndNumericWait(t *testing.T) {
	keys := &wordData{count: 2}
	if !keys.parse([]byte(`["a","b"]`), 2) {
		t.Fatal("dictionary")
	}
	s := numericSegment{n: 4, done: make(chan struct{}), fields: map[int]readField{1: func() (wordField, bool) {
		return wordField{keys: keys, materialize: func() (wordField, bool) {
			t.Fatal("unrelated payload fetched")
			return wordField{}, false
		}}, true
	}}}
	qs := []lookup{{wordCondition: wordCondition{Text: "x", Groups: []int{1}}}, {wordCondition: wordCondition{Text: "32", Digits: true}}}
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	var out, tmp [4]byte
	if !s.batchMasks(ctx, qs, out[:], true, false, tmp[:]) || out != [4]byte{} {
		t.Fatal("unnecessary numeric scan")
	}
}

func TestUncompressedPhoneColumn(t *testing.T) {
	d := pairBlock{Column: []byte(`"both"`), Width: 10, Chars: "0123456789"}
	raw := make([]byte, 40)
	for i, v := range []string{"0503210050", "", "0032", "2300000000"} {
		for k := range v {
			raw[k*4+i] = v[k]
		}
	}
	s := numericSegment{n: 4, ok: true}
	if !useColumn(d) || !s.addShortColumn(d, raw, 4) {
		t.Fatal("skipped phone")
	}
	for text, want := range map[string]byte{"32": 5, "23": 8, "000": 8, "050": 1, "0032": 4} {
		var out [4]byte
		if !s.apply(&lookup{wordCondition: wordCondition{Text: text, Digits: true}}, out[:], nil) || out[0] != want {
			t.Fatalf("%s got %d want %d", text, out[0], want)
		}
	}
}

func TestReserveTextWithoutNumbers(t *testing.T) {
	for _, digits := range [][]pairBlock{nil, {{Column: []byte("7"), Width: 3, Chars: "0123"}}} {
		data := pairSource{Segments: []pairSegment{{Start: 0, N: 400000, Digits: digits}, {Start: 400000, N: 400000, Digits: digits}}}
		l := local{numbers: make(map[int]*numericTable), numericRAM: 816 << 20}
		if !l.reserveNumbers(7, data) || !l.numbers[7].textOnly || l.numericRAM != 816<<20 {
			t.Fatal("text fallback")
		}
	}
}
