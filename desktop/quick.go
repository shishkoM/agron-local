package main

import (
	"crypto/sha256"
 "time"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
)

// Compaction should neither grow nor invalidate the original allowance.
// Only open the source header if this request needs the old size.
func fitsQuickBudget(src entry, size int64) bool {
	if size <= src.Size/2 {
		return true
	}
	f, err := os.Open(filepath.Join(src.folder, packName))
	if err != nil {
		return false
	}
	defer f.Close()
	current, err := f.Stat()
	if err != nil || !os.SameFile(current, src.info) || current.Size() < src.offset+src.Size {
		return false
	}
	var meta struct {
		Version    int
		SourceSize int64
	}
	if !pairHeader(io.NewSectionReader(f, src.offset, src.Size), src.Size, 128<<20, &meta) {
		return false
	}
	return meta.Version == 5 && size <= meta.SourceSize/2
}

// Optional derived postings. Replace only the requesting table's accelerator.
func (l *local) saveQuick(r *http.Request) (entry, error) {
	bad := errors.New("invalid accelerator")
	src, ok := l.bySlot(r.URL.Query().Get("i"))
	if !ok || !src.Packed || !src.Auto || src.quickName == "" || r.Header.Get("X-Index") != "agron-v10" ||
		r.ContentLength < 24 || r.ContentLength > 256<<20 || !fitsQuickBudget(src, r.ContentLength) {
		return entry{}, bad
	}
	dir, err := l.indexFolder()
	if err != nil || dir != src.folder {
		return entry{}, bad
	}
	tmp, err := os.CreateTemp(dir, ".agron-q-*.part")
	if err != nil {
		return entry{}, err
	}
	defer os.Remove(tmp.Name())
	defer tmp.Close()
	hash:=sha256.New()
 n, err := io.Copy(io.MultiWriter(tmp,hash), io.LimitReader(r.Body, r.ContentLength+1))
	if err != nil || n != r.ContentLength {
		return entry{}, bad
	}
	var meta struct{Source string;Version int}
 if !hasMagic(tmp)||!pairHeader(tmp,n,4<<20,&meta)||meta.Version!=1 || meta.Source!=src.Name{return entry{},bad}
 rec:=record{kind:quickKind,scope:quickScope(src.scope),size:n,modified:time.Now().UnixMilli()}
 copy(rec.digest[:],hash.Sum(nil))
 l.packMu.Lock()
 defer l.packMu.Unlock()
 saved,info,err:=storeRecord(dir,tmp,rec,"",&src,false)
 if err!=nil{return entry{},err}
 return l.addRecord(info,dir,saved),nil
}
