package main

import (
	"archive/zip"
	"bytes"
	"encoding/binary"
	"hash/crc32"
	"io"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func example(t *testing.T) *local {
	t.Helper()
	dir := t.TempDir()
	if e := os.WriteFile(filepath.Join(dir, "דוגמה.csv"), []byte("x,y\n1,2\n"), 0600); e != nil {
		t.Fatal(e)
	}
	if e := os.WriteFile(filepath.Join(dir, "app.exe"), []byte("ignored"), 0600); e != nil {
		t.Fatal(e)
	}
	var buffer bytes.Buffer
	z := zip.NewWriter(&buffer)
	file, err := z.Create("folder/דוגמה.csv")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = io.WriteString(file, "x,y\n1,2\n"); err != nil {
		t.Fatal(err)
	}
	if err = z.Close(); err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(filepath.Join(dir, "archive.zip"), buffer.Bytes(), 0600); err != nil {
		t.Fatal(err)
	}
	l := &local{root: dir, host: "127.0.0.1:35112", base: "/folder/"}
	if err = l.discover(); err != nil {
		t.Fatal(err)
	}
	if len(l.files) != 1 || l.files[0].Name != "דוגמה.csv" {
		t.Fatalf("unexpected files: %v", l.files)
	}
	return l
}
func TestFolderRead(t *testing.T) {
	l := example(t)
	for _, tc := range []struct {
		path, host, origin string
		status             int
	}{
		{"/folder/read?i=0&r=4-3,0-3", l.host, "", 200},
		{"/folder/read?i=0&r=4-1,5-1,6-1,0-3", l.host, "", 200},
		{"/folder/read?i=0&r=4-1,5-1,6-1,0-9", l.host, "", 416},
		{"/folder/read?i=1&r=0-2", l.host, "", 404},
		{"/folder/read?i=0&r=4-9", l.host, "", 416},
		{"/folder/files", l.host, "http://other.example", 403},
		{"/folder/files", "other.example", "", 404},
		{"/files", l.host, "", 404},
	} {
		r := httptest.NewRequest("GET", "http://"+tc.host+tc.path, nil)
		r.Header.Set("Origin", tc.origin)
		w := httptest.NewRecorder()
		l.ServeHTTP(w, r)
		if w.Code != tc.status {
			t.Fatalf("%s returned %d", tc.path, w.Code)
		}
		if tc.status == 200 && w.Body.String() != "1,2x,y" {
			t.Fatalf("ranges %q", w.Body.String())
		}
	}
	if err := os.WriteFile(filepath.Join(l.root, l.files[0].Name), []byte("changed"), 0600); err != nil {
		t.Fatal(err)
	}
	w := httptest.NewRecorder()
	l.ServeHTTP(w, httptest.NewRequest("GET", "http://"+l.host+l.base+"read?i=0&r=0-1", nil))
	if w.Code != 409 {
		t.Fatal("stale data read")
	}
}
func TestSave(t *testing.T) {
	l := example(t)
	doc := []byte(`{"version":2,"identity":"` + strings.Repeat("a", 64) + `","total":1}`)
	payload := append([]byte("AGLOCAL8"), doc...)
	payload = binary.LittleEndian.AppendUint32(payload, uint32(len(doc)))
	payload = binary.LittleEndian.AppendUint32(payload, crc32.ChecksumIEEE(doc))
	payload = append(payload, []byte("AGLOCAL8")...)
	write := func(data []byte) int {
		w := httptest.NewRecorder()
		r := httptest.NewRequest("POST", "http://"+l.host+l.base+"save?i=0", bytes.NewReader(data))
		r.Header.Set("Origin", "http://"+l.host)
		r.Header.Set("X-Index", "agron-v10")
		l.ServeHTTP(w, r)
		return w.Code
	}
	if write(payload[:len(payload)-1]) == 200 || write(payload) != 200 || write(payload) != 200 {
		t.Fatal("unexpected save status")
	}
	if len(l.files) != 2 || !l.files[1].Auto {
		t.Fatal("duplicate or missing index")
	}
	s, err := os.ReadFile(filepath.Join(l.root, l.files[0].Name))
	if err != nil || string(s) != "x,y\n1,2\n" {
		t.Fatal("source modified")
	}
}

func TestManagedIndexFolder(t *testing.T) {
	l := example(t)
	dir := filepath.Join(l.root, "Indexes")
	for _, kind := range []string{"people", "order"} {
		doc := []byte(`{"version":2,"identity":"` + strings.Repeat("a", 64) + `","kind":"` + kind + `","total":1}`)
		body := append([]byte("AGLOCAL8"), doc...)
		body = binary.LittleEndian.AppendUint32(body, uint32(len(doc)))
		body = binary.LittleEndian.AppendUint32(body, crc32.ChecksumIEEE(doc))
		body = append(body, []byte("AGLOCAL8")...)
		r := httptest.NewRequest("POST", "http://"+l.host+l.base+"save?i=0", bytes.NewReader(body))
		r.Header.Set("X-Index", "agron-v10")
		file, err := l.save(r)
		if err != nil || file.folder != dir || !strings.HasPrefix(file.Name, "agron-"+kind+"-") {
			t.Fatalf("saving %s: %v %v", kind, file, err)
		}
	}
	for _, path := range []string{filepath.Join(dir, "unrelated.csv"), filepath.Join(l.root, "legacy.agidx")} {
		if err := os.WriteFile(path, []byte("ignored"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	reopened := &local{root: l.root}
	if err := reopened.discover(); err != nil || len(reopened.files) != 4 {
		t.Fatalf("discovery %v %v", reopened.files, err)
	}
	w := httptest.NewRecorder()
	reopened.read(w, httptest.NewRequest("GET", "/read?i=2&r=0-8", nil))
	if w.Code != 200 || w.Body.String() != "AGLOCAL8" {
		t.Fatalf("reopen %d %q", w.Code, w.Body.String())
	}
}
