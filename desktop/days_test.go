package main

import (
	"testing"
)

func TestDaySegments(t *testing.T) {
	d := pairBlock{Width: 10, Column: []byte("2"), Decimal: []int64{(2024*12+1)*31 + 28, 8, 2, 1}}
	s := numericSegment{}
	if !s.addDays(d, []byte{5, 0, 3}, 3) {
		t.Fatal("sparse decode")
	}
	for q, expected := range map[string]byte{"2024": 5, "29": 1, "02": 5, "03": 4, "01": 4, "32": 0, "202402": 0} {
		mask := []byte{0}
		s.days[0].scan(q, mask)
		if mask[0] != expected {
			t.Fatalf("%s got %d", q, mask[0])
		}
	}
}
