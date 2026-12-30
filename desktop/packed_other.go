//go:build !amd64

package main

import "unsafe"

func matchBCD(data *byte, rows int, pattern *[16]byte, length int, out *byte) {
	b := unsafe.Slice(data, rows*length)
	mask := unsafe.Slice(out, (rows+7)/8)
	for i := 0; i < rows; i++ {
		hit := true
		for j := 0; j < length; j++ {
			if b[i+rows*j]&pattern[j+8] != pattern[j] {
				hit = false
				break
			}
		}
		if hit {
			mask[i/8] |= 1 << (i & 7)
		}
	}
}
