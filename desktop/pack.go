package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"hash/crc32"
	"io"
	"os"
	"path/filepath"
	"time"
)

// This container exposes each immutable companion as a bounded virtual file.
// Appending one sort order does not rewrite any of the search data.
const packName = "Agron.agpack"
const packMagic = "AGPACK01"
const quickKind byte = 3
const recordSize = 8 + 8 + 32 + 32 + 1 + 8 + 4

type record struct {
	offset, size, modified int64
	digest, scope          [32]byte
	kind                   byte
	identity               [8]byte
}

func (r record) header() []byte {
	b := make([]byte, recordSize)
	binary.LittleEndian.PutUint64(b, uint64(r.size))
	binary.LittleEndian.PutUint64(b[8:], uint64(r.modified))
	copy(b[16:48], r.digest[:])
	copy(b[48:80], r.scope[:])
	b[80] = r.kind
	copy(b[81:89], r.identity[:])
	binary.LittleEndian.PutUint32(b[89:], crc32.ChecksumIEEE(b[:89]))
	return b
}
// A table and its acceleration data share a name prefix, never a
// replacement slot. The original .agfast name uses 16 bytes of scope.
type packKey struct {
 scope [32]byte
 quick bool
}

func quickScope(scope [32]byte) [32]byte {
 clear(scope[16:])
 return scope
}
func (r record) key() packKey {return packKey{r.scope,r.kind==quickKind}}
func (r record) name() string {
 if r.kind==quickKind{return "agron-"+hex.EncodeToString(r.scope[:16])+".agfast"}
	prefix := "agron-auto-"
	if r.kind == 1 {
		prefix = "agron-people-"
	}
	if r.kind == 2 {
		prefix = "agron-order-" + hex.EncodeToString(r.identity[:]) + "-"
	}
	return prefix + hex.EncodeToString(r.digest[:16]) + ".agidx"
}

var badPack = errors.New("invalid index container")

func scanPack(f *os.File) ([]record, int64, error) {
	info, err := f.Stat()
	if err != nil {
		return nil, 0, err
	}
	var magic [8]byte
	if _, err = f.ReadAt(magic[:], 0); err != nil || string(magic[:]) != packMagic {
		return nil, 0, badPack
	}
	var records []record
	pos := int64(len(magic))
	for pos < info.Size() {
		if info.Size()-pos < recordSize {
			break
		} // interrupted append
		var b [recordSize]byte
		if _, err = f.ReadAt(b[:], pos); err != nil {
			return nil, 0, err
		}
		if binary.LittleEndian.Uint32(b[89:]) != crc32.ChecksumIEEE(b[:89]) || b[80] > quickKind {
			return nil, 0, badPack
		}
		r := record{offset: pos + recordSize, size: int64(binary.LittleEndian.Uint64(b[:])), modified: int64(binary.LittleEndian.Uint64(b[8:])), kind: b[80]}
		if r.size < 24 {
			return nil, 0, badPack
		}
		if r.size > info.Size()-r.offset {
			break
		}
		copy(r.digest[:], b[16:48])
		copy(r.scope[:], b[48:80])
		copy(r.identity[:], b[81:89])
		records = append(records, r)
		pos = r.offset + r.size
	}
	return records, pos, nil
}
func (l *local) addRecord(info os.FileInfo, dir string, r record) entry {
	l.mu.Lock()
	defer l.mu.Unlock()
	for _, d := range l.files {
		if d.Packed && d.offset == r.offset && d.Name == r.name() {
			return d
		}
	}
	d := entry{Name: r.name(), Size: r.size, Modified: r.modified, Auto: r.kind == 0, Slot: len(l.files), Packed: true, folder: dir, info: info, offset: r.offset, scope: r.scope}
	if d.Auto {
		d.quickName = "agron-" + hex.EncodeToString(r.scope[:16]) + ".agfast"
		for i:=len(l.files)-1;i>=0;i--{
   q:=l.files[i]
   if q.Packed && q.Name==d.quickName{
    d.Quick=&q
    break
   }
  }
  if i, err := os.Lstat(filepath.Join(dir, d.quickName)); d.Quick==nil && err == nil && i.Mode().IsRegular() {
			q := entry{Name: d.quickName, Size: i.Size(), Modified: i.ModTime().UnixMilli(), Slot: len(l.files), folder: dir, info: i}
			l.files = append(l.files, q)
			d.Quick = &q
			d.Slot = len(l.files)
		}
	}
	l.files = append(l.files, d)
 if r.kind==quickKind {
  for i:=range l.files{
   if l.files[i].Auto && l.files[i].quickName==d.Name {
    // Replace the pointer, leaving any earlier reader's slot valid.
    l.files[i].Quick=&d
   }
  }
 }
 return d
}
func (l *local) loadPack(dir string) {
	path := filepath.Join(dir, packName)
	info, err := os.Lstat(path)
	if err != nil || !info.Mode().IsRegular() {
		return
	}
	f, err := os.Open(path)
	if err != nil {
		return
	}
	rows, _, err := scanPack(f)
	f.Close()
	if err != nil {
		return
	}
	// Retain only the last complete version of each source or column order.
	last := make(map[packKey]int)
	for i, r := range rows {
		last[r.key()] = i
	}
	live := make([]record, 0, len(last))
	for i, r := range rows {
		if last[r.key()] == i {
			live = append(live, r)
		}
	}
	if len(live) < len(rows) {
		if replacement, err := compactPack(path, info, live); err == nil {
			info = replacement
			pos := int64(len(packMagic))
			for i := range live {
				live[i].offset = pos + recordSize
				pos = live[i].offset + live[i].size
			}
		}
	}
	// Make virtual accelerators available before exposing their tables.
 for _,quick:=range []bool{true,false}{
  for _,r:=range live{if (r.kind==quickKind)==quick{l.addRecord(info,dir,r)}}
 }
}

// Reclaim obsolete records only on restart, before handing any offsets out.
// A failed copy leaves the previous container usable, including on read-only media.
func compactPack(path string, info os.FileInfo, live []record) (os.FileInfo, error) {
	f, err := os.OpenFile(path, os.O_RDWR, 0)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	if err = lockPack(f); err != nil {
		return nil, err
	}
	if current, e := f.Stat(); e != nil || !os.SameFile(info, current) || info.Size() != current.Size() {
		return nil, badPack
	}
	tmp, err := os.CreateTemp(filepath.Dir(path), ".compact-*.part")
	if err != nil {
		return nil, err
	}
	defer os.Remove(tmp.Name())
	defer tmp.Close()
	if _, err = tmp.WriteString(packMagic); err != nil {
		return nil, err
	}
	for _, r := range live {
		if _, err = io.CopyN(tmp, io.NewSectionReader(f, r.offset-recordSize, r.size+recordSize), r.size+recordSize); err != nil {
			return nil, err
		}
	}
	if err = tmp.Sync(); err != nil {
		return nil, err
	}
	if err = tmp.Close(); err != nil {
		return nil, err
	}
	f.Close()
	if now, e := os.Lstat(path); e != nil || !os.SameFile(info, now) || now.Size() != info.Size() {
		return nil, badPack
	}
	if err = os.Rename(tmp.Name(), path); err != nil {
		return nil, err
	}
	return os.Stat(path)
}
func (l *local) appendIndex(dir string, tmp *os.File, kind, identity, key string, digest []byte, size int64, origin string) (entry, error) {
	l.packMu.Lock()
	defer l.packMu.Unlock()
	r := record{size: size, modified: time.Now().UnixMilli()}
	copy(r.digest[:], digest)
	switch kind {
	case "people":
		r.kind = 1
	case "order":
		r.kind = 2
	case "":
	default:
		return entry{}, badPack
	}
	id, e := hex.DecodeString(identity)
	if e != nil || len(id) != 32 {
		return entry{}, badPack
	}
	copy(r.identity[:], id)
	if key == "" {
		r.scope = r.digest
	} else {
		scope, e := hex.DecodeString(key)
		if e != nil || len(scope) != 32 {
			return entry{}, badPack
		}
		copy(r.scope[:], scope)
	}
	saved,info,err:=storeRecord(dir,tmp,r,origin,nil,false)
 if err!=nil{return entry{},err}
 return l.addRecord(info,dir,saved),nil
}

// Serialize through the pack's file lock, including startup imports.
// Importing never registers a live reader before compaction. A failed
// or incomplete append can only affect the tail, never earlier ranges.
func storeRecord(dir string,tmp *os.File,r record,origin string,parent *entry,importing bool)(record,os.FileInfo,error){
 size:=r.size
 path := filepath.Join(dir, packName)
	var f *os.File
	var err error
	if origin == "" && parent==nil {
		f, err = os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_RDWR, 0600)
	}
	fresh := f != nil
	if origin != "" || parent!=nil || os.IsExist(err) {
		info, e := os.Lstat(path)
		if e != nil || !info.Mode().IsRegular() {
			return record{},nil, badPack
		}
		f, err = os.OpenFile(path, os.O_RDWR, 0)
	}
	if err != nil {
		return record{},nil, err
	}
	defer f.Close()
	if err = lockPack(f); err != nil {
		return record{},nil, err
	}
	if fresh {
		if _, err = f.WriteString(packMagic); err != nil {
			return record{},nil, err
		}
	}
	rows, end, err := scanPack(f)
	if err != nil {
		return record{},nil, err
	}
	info, err := f.Stat()
	if err != nil {
		return record{},nil, err
	}
	if parent!=nil {
  if !os.SameFile(info,parent.info){return record{},nil,badPack}
  // A slim replacement can legitimately refer to the preceding source.
  found:=false
  for i:=len(rows)-1;i>=0;i--{
   prev:=rows[i]
   if prev.kind!=0||prev.scope!=parent.scope{continue}
   found=prev.name()==parent.Name
   if !found {
    var m struct{Origin string}
    found=pairHeader(io.NewSectionReader(f,prev.offset,prev.size),prev.size,128<<20,&m)&&m.Origin==parent.Name
   }
   break
  }
  if !found{return record{},nil,badPack}
 }
 matched := false
	for i := len(rows) - 1; i >= 0; i-- {
		old := rows[i]
if importing && old.kind==r.kind && old.size==size && old.digest==r.digest && old.key()!=r.key() && r.kind!=quickKind {
   live:=true
   for _,later:=range rows[i+1:]{if later.key()==old.key(){live=false;break}}
   if live && equalRange(f,old.offset,tmp,size){
    if err=f.Sync();err!=nil{return record{},nil,err}
    return old,info,nil
   }
  }
  if old.key()!=r.key() {
			continue
		}
		// An idle upgrade must not supersede a newer source or mapping.
		matched = true
		if origin != "" {
			if old.kind != 0 || old.name() != origin || old.identity != r.identity || old.size <= size {
				return record{},nil, badPack
			}
			// Verify even the posting pages copied without decoding.
			hash := sha256.New()
			if _, err = io.CopyN(hash, io.NewSectionReader(f, old.offset, old.size), old.size); err != nil || !bytes.Equal(hash.Sum(nil), old.digest[:]) {
				return record{},nil, badPack
			}
		}
		if importing && old.digest!=r.digest {return record{},nil,badPack}
  if old.digest == r.digest && old.size == size {
			// The stored bytes may have been damaged since creation.
			if equalRange(f, old.offset, tmp, size) {
				if importing {if err=f.Sync();err!=nil{return record{},nil,err}}
    return old,info,nil
			}
		}
		break
	}
	if origin != "" && !matched {
		return record{},nil, badPack
	}
	if info.Size() != end {
		if err = f.Truncate(end); err != nil {
			return record{},nil, err
		}
	}
	if _, err = f.Seek(end, io.SeekStart); err != nil {
		return record{},nil, err
	}
	r.offset = end + recordSize
	if _, err = f.Write(r.header()); err == nil {
		_, err = io.CopyN(f, io.NewSectionReader(tmp, 0, size), size)
	}
	if err == nil {
		err = f.Sync()
	}
	if err==nil && importing {
  var header [recordSize]byte
  if _,e:=f.ReadAt(header[:],end);e!=nil||!bytes.Equal(header[:],r.header())||!equalRange(f,r.offset,tmp,size){err=badPack}
 }
 if err != nil {
  _ = f.Truncate(end)
		return record{},nil, err
	}
	info, err = f.Stat()
	if err != nil {
		return record{},nil, err
	}
	return r,info,nil
}
func equalRange(f *os.File, offset int64, tmp *os.File, size int64) bool {
	var a, b [65536]byte
	for p := int64(0); p < size; {
		n := min(int64(len(a)), size-p)
		if _, err := f.ReadAt(a[:n], offset+p); err != nil {
			return false
		}
		if _, err := tmp.ReadAt(b[:n], p); err != nil || !bytes.Equal(a[:n], b[:n]) {
			return false
		}
		p += n
	}
	return true
}
