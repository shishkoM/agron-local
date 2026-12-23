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
	small             []byte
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
	c := dayColumn{field: field, base: base}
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
	if bits <= 8 {
		c.small = make([]byte, count)
		if bits == 8 {
			copy(c.small, values)
			c.high = 255
			if base+255 >= 3720000 {
				c.high = 0
				for _, v := range c.small {
					c.high = max(c.high, int(v))
				}
			}
		} else {
			for i := range c.small {
				v := pairValue(values, i*bits, bits)
				c.small[i] = byte(v)
				c.high = max(c.high, int(v))
			}
		}
	} else {
		c.codes = make([]uint16, count)
		for i := range c.codes {
			v := pairValue(values, i*bits, bits)
			c.codes[i] = uint16(v)
			c.high = max(c.high, int(v))
		}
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
	c.mark(&matches, out)
}

type ageFilter struct{ Year, MD int }

func (c dayColumn) ages(a ageFilter, out []byte) {
	// At most two candidate birth years. Do not accept 31 February
	// or silently normalize invalid dates into the next month.
	var flags [65536]bool
	if a.Year < 1000 || a.Year > 10000 {
		return
	}
	for y := max(1000, a.Year-1); y <= min(a.Year, 9999); y++ {
		days := [...]int{31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31}
		if y%4 == 0 && (y%100 != 0 || y%400 == 0) {
			days[1]++
		}
		for m, n := range days {
			for d := 1; d <= n; d++ {
				k := (y*12+m)*31 + d - 1 - c.base
				if k >= 0 && k <= c.high && (y == a.Year) == ((m+1)*100+d <= a.MD) {
					flags[k] = true
				}
			}
		}
	}
	c.mark(&flags, out)
}
func (c dayColumn) mark(matches *[65536]bool, out []byte) {
	for k, v := range c.small {
		if matches[v] {
			row := k
			if c.rows != nil {
				row = int(c.rows[k])
			}
			out[row>>3] |= 1 << (row & 7)
		}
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
