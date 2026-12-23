package main

import (
	"bytes"
	"compress/flate"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"hash/crc32"
	"io"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

func testCompanion(id string) []byte {
	return companionVersion(id, "2")
}
func companionVersion(id, version string) []byte {
	doc := []byte(`{"version":` + version + `,"identity":"` + strings.Repeat(id, 64) + `","total":1}`)
	b := append([]byte("AGLOCAL8"), doc...)
	b = binary.LittleEndian.AppendUint32(b, uint32(len(doc)))
	b = binary.LittleEndian.AppendUint32(b, crc32.ChecksumIEEE(doc))
	return append(b, []byte("AGLOCAL8")...)
}

func TestIncrementalPack(t *testing.T) {
	l := example(t)
	path := filepath.Join(l.root, "Indexes", packName)
	save := func(id, scope string) entry {
		r := httptest.NewRequest("POST", "http://"+l.host+l.base+"save?i=0", bytes.NewReader(testCompanion(id)))
		r.Header.Set("X-Index", "agron-v10")
		r.Header.Set("X-Index-Scope", strings.Repeat(scope, 64))
		d, err := l.save(r)
		if err != nil || !d.Packed {
			t.Fatalf("saving %s: %v", id, err)
		}
		return d
	}
	first := save("1", "a")
	old, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	// An interrupted append must not discard complete entries.
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_APPEND, 0)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = f.Write([]byte("partial")); err != nil {
		t.Fatal(err)
	}
	f.Close()
	save("2", "b")
	now, err := os.ReadFile(path)
	if err != nil || !bytes.HasPrefix(now, old) || len(now) != len(old)+recordSize+len(testCompanion("2")) {
		t.Fatal("append did not preserve original pack or trim interrupted record")
	}
	w := httptest.NewRecorder()
	l.ServeHTTP(w, httptest.NewRequest("GET", "http://"+l.host+l.base+"read?i="+strconv.Itoa(first.Slot)+"&r=0-8", nil))
	if w.Code != 200 || w.Body.String() != "AGLOCAL8" {
		t.Fatal("old slot unreadable after append")
	}
	save("3", "a")
	reopened := &local{root: l.root}
	if err = reopened.discover(); err != nil {
		t.Fatal(err)
	}
	compacted, err := os.ReadFile(path)
	if err != nil || len(reopened.files) != 3 || len(compacted) != len(now) || !bytes.Contains(compacted, testCompanion("3")) || bytes.Contains(compacted, testCompanion("1")) {
		t.Fatal("restart did not preserve only the latest complete entries")
	}
}

func TestRetireOnlyVerifiedLegacy(t *testing.T) {
	l := example(t)
	if l.retire("0") {
		t.Fatal("retired a source")
	}
	b := testCompanion("1")
	hash := sha256.Sum256(b)
	name := "agron-auto-" + hex.EncodeToString(hash[:16]) + ".agidx"
	for _, tc := range []struct {
		name string
		data []byte
		ok   bool
	}{
		{"manual.agidx", b, false},
		{"agron-auto-" + strings.Repeat("a", 32) + ".agidx", b, false},
		{name, b, true},
	} {
		path := filepath.Join(l.root, tc.name)
		if err := os.WriteFile(path, tc.data, 0600); err != nil {
			t.Fatal(err)
		}
		info, err := os.Stat(path)
		if err != nil {
			t.Fatal(err)
		}
		d := l.register(info, nil, l.root)
		if l.retire(strconv.Itoa(d.Slot)) != tc.ok {
			t.Errorf("wrong removal outcome for %s", tc.name)
		}
		if _, err = os.Stat(path); os.IsNotExist(err) != tc.ok {
			t.Errorf("wrong file state for %s", tc.name)
		}
	}
}

func TestAddressPackVersion(t *testing.T) {
	l := example(t)
	for _, version := range []string{"3", "4", "5"} {
		r := httptest.NewRequest("POST", "http://"+l.host+l.base+"save?i=0", bytes.NewReader(companionVersion("1", version)))
		r.Header.Set("X-Index", "agron-v10")
		_, err := l.save(r)
		if (err == nil) != (version != "5") {
			t.Fatalf("version %s: %v", version, err)
		}
	}
}

func TestDerivedPostingsBindToPackWithoutRewritingIt(t *testing.T) {
	l := example(t)
	input := testCompanion("a")
	input = append(append(append([]byte{}, input[:8]...), make([]byte, 2048)...), input[8:]...)
	r := httptest.NewRequest("POST", "http://"+l.host+l.base+"save?i=0", bytes.NewReader(input))
	r.Header.Set("X-Index", "agron-v10")
	r.Header.Set("X-Index-Scope", strings.Repeat("a", 64))
	d, e := l.save(r)
	if e != nil || !d.Auto || d.Quick != nil {
		t.Fatal("source", e)
	}
	path := filepath.Join(l.root, "Indexes", packName)
	pack, e := os.ReadFile(path)
	if e != nil {
		t.Fatal(e)
	}
	makeData := func(source string) []byte {
		doc := []byte(`{"source":"` + source + `","version":1}`)
		b := append([]byte("AGLOCAL8"), doc...)
		b = binary.LittleEndian.AppendUint32(b, uint32(len(doc)))
		b = binary.LittleEndian.AppendUint32(b, crc32.ChecksumIEEE(doc))
		return append(b, []byte("AGLOCAL8")...)
	}
	save := func(i int, b []byte) (entry, error) {
		r := httptest.NewRequest("POST", "http://"+l.host+l.base+"quick?i="+strconv.Itoa(i), bytes.NewReader(b))
		r.Header.Set("X-Index", "agron-v10")
		return l.saveQuick(r)
	}
	data := makeData(d.Name)
	if _, e = save(0, data); e == nil {
		t.Fatal("accepted a non-pack slot")
	}
	if _, e = save(d.Slot, makeData("stale")); e == nil {
		t.Fatal("accepted a mismatched source")
	}
	q, e := save(d.Slot, data)
	if e != nil || q.Size != int64(len(data)) {
		t.Fatal("save", e)
	}
	bad := append([]byte{}, data...)
	bad[20] ^= 1
	if _, e = save(d.Slot, bad); e == nil {
		t.Fatal("accepted corrupt metadata")
	}
	if _, e = save(d.Slot, make([]byte, d.Size)); e == nil {
		t.Fatal("accepted an oversized cache")
	}
	fresh := &local{root: l.root}
	if e = fresh.discover(); e != nil {
		t.Fatal(e)
	}
	for _, item := range fresh.files {
		if item.Name != d.Name {
			continue
		}
		if item.Quick == nil || item.Quick.Name != q.Name {
			t.Fatal("missing after restart")
		}
		w := httptest.NewRecorder()
		fresh.read(w, httptest.NewRequest("GET", "http://local/read?i="+strconv.Itoa(item.Quick.Slot)+"&r=0-"+strconv.Itoa(len(data)), nil))
		if w.Code != 200 || !bytes.Equal(data, w.Body.Bytes()) {
			t.Fatal("cache after restart")
		}
		after, e := os.ReadFile(path)
		if e != nil || !q.Packed || !item.Quick.Packed || !bytes.HasPrefix(after, pack) || len(after) != len(pack)+recordSize+len(data) {
			t.Fatal("updated original pack")
		}
		return
	}
	t.Fatal("missing table")
}

func TestRepackRequiresLiveSourceAndLeavesOldSlotsReadable(t *testing.T) {
	l := example(t)
	save := func(slot int, b []byte, scope string) (entry, error) {
		req := httptest.NewRequest("POST", "http://"+l.host+l.base+"save?i="+strconv.Itoa(slot), bytes.NewReader(b))
		req.Header.Set("X-Index", "agron-v10")
		req.Header.Set("X-Index-Scope", strings.Repeat(scope, 64))
		return l.save(req)
	}
	b := companionVersion("a", "3")
	full := append(append(append([]byte{}, b[:8]...), make([]byte, 1024)...), b[8:]...)
	old, err := save(0, full, "a")
	if err != nil {
		t.Fatal(err)
	}
	replace := func(original entry, id string, extra int) (entry, error) {
		doc := []byte(`{"version":5,"origin":"` + original.Name + `","sourceSize":` + strconv.FormatInt(original.Size, 10) + `,"identity":"` + strings.Repeat(id, 64) + `","total":1}`)
		slim := append([]byte("AGLOCAL8"), make([]byte, extra)...)
		slim = append(slim, doc...)
		slim = binary.LittleEndian.AppendUint32(slim, uint32(len(doc)))
		slim = binary.LittleEndian.AppendUint32(slim, crc32.ChecksumIEEE(doc))
		slim = append(slim, []byte("AGLOCAL8")...)
		return save(original.Slot, slim, "b")
	}
	if _, err = replace(old, "c", 0); err == nil {
		t.Fatal("changed identity accepted")
	}
	if _, err = replace(old, "a", len(full)); err == nil {
		t.Fatal("larger replacement accepted")
	}
	slim, err := replace(old, "a", 0)
	if err != nil || slim.scope != old.scope || slim.Size >= old.Size {
		t.Fatal("repack failed", err)
	}
	if !fitsQuickBudget(slim, old.Size/2) || fitsQuickBudget(slim, old.Size/2+1) || fitsQuickBudget(old, old.Size/2+1) {
		t.Fatal("accelerator budget changed after repack")
	}
	if _, err = replace(old, "a", 0); err == nil {
		t.Fatal("stale rewrite accepted")
	}
	w := httptest.NewRecorder()
	l.read(w, httptest.NewRequest("GET", "http://local/read?i="+strconv.Itoa(old.Slot)+"&r=0-"+strconv.Itoa(len(full)), nil))
	if w.Code != 200 || !bytes.Equal(w.Body.Bytes(), full) {
		t.Fatal("repack invalidated an active reader")
	}
	next := &local{root: l.root}
	if err = next.discover(); err != nil || len(next.files) != 2 || next.files[1].Name != slim.Name {
		t.Fatal("wrong entry after restart", err)
	}
	stat, err := os.Stat(filepath.Join(l.root, "Indexes", packName))
	if err != nil || stat.Size() != int64(len(packMagic)+recordSize)+slim.Size {
		t.Fatal("old bytes not reclaimed", err)
	}
}

func TestMigrateManagedQuickAndReopen(t *testing.T) {
	l := example(t)
	input := testCompanion("a")
	input = append(append(append([]byte{}, input[:8]...), make([]byte, 32768)...), input[8:]...)
	req := httptest.NewRequest("POST", "/save?i=0", bytes.NewReader(input))
	req.Header.Set("X-Index", "agron-v10")
	req.Header.Set("X-Index-Scope", strings.Repeat("b", 64))
	d, err := l.save(req)
	if err != nil {
		t.Fatal(err)
	}
	dir := filepath.Join(l.root, "Indexes")
	file := filepath.Join(dir, packName)
	old := filepath.Join(dir, d.quickName)
	before, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	body := bytes.Repeat([]byte{1, 2, 3, 4}, 128)
	doc := []byte(`{"source":"` + d.Name + `","version":1,"format":5,"identity":"` + strings.Repeat("a", 64) + `","skip":[],"blocks":[{"at":8,"len":512,"key":"ab","crc":` + strconv.FormatUint(uint64(crc32.ChecksumIEEE(body)), 10) + `,"rows":[` + strings.Repeat("[0,1,1],", 511) + `[0,1,1]]}]}`)
	data := append([]byte("AGLOCAL8"), body...)
	data = append(data, doc...)
	data = binary.LittleEndian.AppendUint32(data, uint32(len(doc)))
	data = binary.LittleEndian.AppendUint32(data, crc32.ChecksumIEEE(doc))
	data = append(data, "AGLOCAL8"...)
	open := func() *entry {
		fresh := &local{root: l.root}
		if err := fresh.discover(); err != nil {
			t.Fatal(err)
		}
		for _, item := range fresh.files {
			if item.Name == d.Name {
				return item.Quick
			}
		}
		t.Fatal("missing primary")
		return nil
	}
	data[8] ^= 1
	if err = os.WriteFile(old, data, 0600); err != nil {
		t.Fatal(err)
	}
	if q := open(); q == nil || q.Packed {
		t.Fatal("moved damaged legacy file")
	}
	if got, e := os.ReadFile(old); e != nil || !bytes.Equal(got, data) {
		t.Fatal("changed damaged input")
	}
	data[8] ^= 1
	if err = os.WriteFile(old, data, 0600); err != nil {
		t.Fatal(err)
	}
	q := open()
	if q == nil || !q.Packed {
		t.Fatal("expected a packed shortcut")
	}
	if items, e := os.ReadDir(dir); e != nil || len(items) != 1 || items[0].Name() != packName {
		t.Fatal(items, e)
	}
	after, err := os.ReadFile(file)
	if err != nil || !bytes.HasPrefix(after, before) || len(after) >= len(before)+len(data) {
		t.Fatal("grew or rewrote primary")
	}
	if !bytes.Equal(after[q.offset+8:q.offset+520], body) || string(after[len(after)-4:]) != "QZ01" {
		t.Fatal("changed payload")
	}
	n := binary.LittleEndian.Uint32(after[len(after)-16:])
	z := flate.NewReader(bytes.NewReader(after[len(after)-16-int(n) : len(after)-16]))
	got, err := io.ReadAll(z)
	if err != nil || z.Close() != nil || !bytes.Equal(got, doc) {
		t.Fatal("directory round trip")
	}
	// Simulate a restart between durable append and removing the sidecar.
	if err = os.WriteFile(old, data, 0600); err != nil {
		t.Fatal(err)
	}
	if again := open(); again == nil || again.offset != q.offset || !again.Packed {
		t.Fatal("duplicate import")
	}
	if _, err = os.Lstat(old); !os.IsNotExist(err) {
		t.Fatal("stale copy")
	}
	if status, e := os.Stat(file); e != nil || status.Size() != int64(len(after)) {
		t.Fatal("appended twice")
	}
	// An interrupted append must leave the previous table readable.
	if err = os.Truncate(file, int64(len(after)-1)); err != nil {
		t.Fatal(err)
	}
	if open() != nil {
		t.Fatal("used an incomplete accelerator")
	}
}
