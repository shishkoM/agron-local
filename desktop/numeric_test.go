package main

import (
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
