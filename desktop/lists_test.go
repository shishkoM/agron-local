package main

import (
	"bytes"
	"compress/flate"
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

func TestLazyCompressedPostingAcrossChunks(t *testing.T) {
	first := bytes.Repeat([]byte("a"), listChunkSize)
	second := bytes.Repeat([]byte("b"), 40000-listChunkSize)
	compress := func(src []byte) []byte {
		var out bytes.Buffer
		w, err := flate.NewWriter(&out, flate.BestSpeed)
		if err != nil { t.Fatal(err) }
		if _, err = w.Write(src); err != nil { t.Fatal(err) }
		if err = w.Close(); err != nil { t.Fatal(err) }
		return out.Bytes()
	}
	packed1, packed2 := compress(first), compress(second)
	header := make([]byte, 19)
	binary.LittleEndian.PutUint32(header[0:], uint32(len(packed1)))
	binary.LittleEndian.PutUint32(header[4:], uint32(len(packed2)))
	binary.LittleEndian.PutUint32(header[8:], crc32.ChecksumIEEE(first))
	binary.LittleEndian.PutUint32(header[12:], crc32.ChecksumIEEE(second))
	header[16] = 0xC0 // Uvarint(40000), completed below.
	header[16] = 0xC0
	header[17] = 0xB8
	header[18] = 0x02
	p := listPage{At: 8, Size: 1, Info: len(header), Plain: 40000,
		Len: len(packed1)+len(packed2), CRC: crc32.ChecksumIEEE(header)}
	file := append(make([]byte, 8), header...)
	file = append(file, packed1...)
	file = append(file, packed2...)
	page := p.read(bytes.NewReader(file))
	if page == nil { t.Fatal("page header rejected") }
	got := page.list(0)
	if len(got) != 40000 || !bytes.Equal(got[:listChunkSize], first) ||
		!bytes.Equal(got[listChunkSize:], second) {
		t.Fatal("lazy cross-chunk posting differs")
	}
}
