package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"hash/crc32"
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
