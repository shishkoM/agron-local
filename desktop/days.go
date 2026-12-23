package main

import (
	"strconv"
	"strings"
)

// Calendar codes are on the same 12*31 grid as packDecimal. Keep dates
// as day offsets. For a numeric substring a separator can never match,
// so the year, month and day can be tested independently.
type dayColumn struct {
	field, base, high int
	codes             []uint16
	rows              []uint32
}

func dayField(d pairBlock) bool {
	return d.Width == 10 && len(d.Decimal) == 4 && d.Decimal[3] == 1 && d.Decimal[1] >= 0 && d.Decimal[1] <= 16
}
func (s *numericSegment) addDays(d pairBlock, b []byte, n int) bool {
	field, err := strconv.Atoi(string(d.Column))
	base, bits, count := int(d.Decimal[0]), int(d.Decimal[1]), int(d.Decimal[2])
	if err != nil || field < 0 || count < 1 || count > n || base < 372000 || base >= 3720000 {
		return false
	}
	c := dayColumn{field: field, base: base, codes: make([]uint16, count)}
	offset := 0
	if count < n {
		offset = (n + 7) / 8
		if len(b) < offset {
			return false
		}
		c.rows = make([]uint32, 0, count)
		for i := 0; i < n; i++ {
			if b[i/8]&(1<<(i&7)) != 0 {
				if len(c.rows) >= count {
					return false
				}
				c.rows = append(c.rows, uint32(i))
			}
		}
		if len(c.rows) != count {
			return false
		}
	}
	if len(b) != max(1, offset+(bits*count+7)/8) {
		return false
	}
	values := b[offset:]
	for i := range c.codes {
		v := pairValue(values, i*bits, bits)
		c.codes[i] = uint16(v)
		c.high = max(c.high, int(v))
	}
	if base+c.high >= 3720000 {
		return false
	}
	s.days = append(s.days, c)
	return true
}
func (c dayColumn) scan(q string, out []byte) {
	if len(q) > 4 {
		return
	}
	var short [32]bool
	if len(q) <= 2 {
		for i := 1; i <= 31; i++ {
			short[i] = strings.Contains(strconv.Itoa(i + 100)[1:], q)
		}
	}
	var matches [65536]bool
	any, year := false, false
	for i := 0; i <= c.high; i++ {
		v := c.base + i
		if i == 0 || v%372 == 0 {
			year = strings.Contains(strconv.Itoa(v/372), q)
		}
		hit := year || short[v%31+1] || short[v/31%12+1]
		matches[i] = hit
		any = any || hit
	}
	if !any {
		return
	}
	for k, v := range c.codes {
		if matches[v] {
			row := k
			if c.rows != nil {
				row = int(c.rows[k])
			}
			out[row>>3] |= 1 << (row & 7)
		}
	}
}
