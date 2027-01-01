package main

import (
	"bytes"
	"encoding/binary"
	"hash/crc32"
	"testing"
)

func TestListReaderChecksBeforeServing(t *testing.T) {
	const n = 4096
	head := make([]byte, 8+n)
	body := make([]byte, n)
	for i := range body {
		head[i+8] = 1
		body[i] = 2
	}
	binary.LittleEndian.PutUint32(head, n)
	binary.LittleEndian.PutUint32(head[4:], crc32.ChecksumIEEE(body))
	p := listPage{At: 8, Size: n, Info: len(head), Plain: n, Len: n, CRC: crc32.ChecksumIEEE(head)}
	raw := append(append(make([]byte, 8), head...), body...)
	data := p.read(bytes.NewReader(raw))
	if data == nil || data.count != n || !bytes.Equal(data.list(n-1), []byte{2}) || data.reader == nil || data.bodyLen != p.Len || len(data.raw) != 0 {
		t.Fatal("list mismatch")
	}
	// Header corruption is rejected eagerly; posting chunk corruption is
	// detected when that chunk is actually requested.
	raw[8] ^= 1
	if p.read(bytes.NewReader(raw)) != nil {
		t.Fatal("accepted damaged header")
	}
	raw[8] ^= 1
	raw[len(raw)-1] ^= 1
	broken := p.read(bytes.NewReader(raw))
	if broken == nil || broken.list(n-1) != nil {
		t.Fatal("accepted damaged posting chunk")
	}
	raw[len(raw)-1] ^= 1
}
