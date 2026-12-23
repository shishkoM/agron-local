package main

import (
 "crypto/sha256"
 "encoding/binary"
 "encoding/hex"
 "hash/crc32"
 "io"
 "os"
 "path/filepath"
 "regexp"
 "strings"
)

var acceleratorName=regexp.MustCompile("^agron-([0-9a-f]{32})[.]agfast$")

func hasMagic(f *os.File)bool{
 var head [8]byte
 _,err:=f.ReadAt(head[:],0)
 return err==nil && string(head[:])=="AGLOCAL8"
}

// Do not infer ownership from a file extension alone. Check both the
// metadata checksum and every compressed block, without decompressing it.
func oldAccelerator(f *os.File,size int64,key string)(record,bool){
 var m struct{
  Version, Format int
  Source,Identity string
  Skip []int
  Blocks []struct{At,Len int64;CRC uint32;Key string}
 }
 if size>256<<20 || !pairHeader(f,size,4<<20,&m)||m.Version!=1||m.Format<3||m.Format>5||
  m.Skip==nil||m.Blocks==nil||len(m.Blocks)>196|| !strings.HasPrefix(m.Source,"agron-auto-")||!legacyName.MatchString(m.Source){
  return record{},false
 }
 id,err:=hex.DecodeString(m.Identity)
 if err!=nil||len(id)!=32{return record{},false}
 pos:=int64(8)
 seen:=map[string]bool{}
 for _,block:=range m.Blocks{
  if block.Key==""||seen[block.Key]||block.At!=pos||block.Len<=0||block.Len>24<<20||pos+block.Len>size-16{return record{},false}
  seen[block.Key]=true
  h:=crc32.NewIEEE()
  if _,err:=io.CopyN(h,io.NewSectionReader(f,pos,block.Len),block.Len);err!=nil||h.Sum32()!=block.CRC{return record{},false}
  pos+=block.Len
 }
 var n [4]byte
 if _,err=f.ReadAt(n[:],size-16);err!=nil||pos+int64(binary.LittleEndian.Uint32(n[:]))!=size-16{return record{},false}
 r:=record{kind:quickKind,size:size}
 prefix,err:=hex.DecodeString(key)
 if err!=nil || len(prefix)!=16{return record{},false}
 copy(r.scope[:],prefix)
 return r,true
}

// Only import generated, content-addressed .agidx companions directly in
// Indexes. Manual exports and files beside the executable are untouched.
func oldIndex(f *os.File,size int64)(record,bool){
 var m struct{Kind,Identity string;Version int; Total int64}
 if !pairHeader(f,size,128<<20,&m)||m.Total<0||m.Version<2||m.Version>5{return record{},false}
 id,err:=hex.DecodeString(m.Identity)
 if err!=nil||len(id)!=32{return record{},false}
 r:=record{size:size}
 copy(r.identity[:],id)
 switch m.Kind{
 case "people":r.kind=1
 case "order":r.kind=2
 case "":
 default:return record{},false
 }
 return r,true
}

func migrateCompanions(dir string){
 entries,err:=os.ReadDir(dir)
 if err!=nil{return}
 for _,d:=range entries{
  name:=d.Name()
  if !d.Type().IsRegular()||!acceleratorName.MatchString(name)&&!legacyName.MatchString(name){continue}
  migrateOne(dir,name)
 }
}

// A restart after Sync but before removal reuses the verified record.
// Do not remove a source if it or the destination was replaced meanwhile.
func migrateOne(dir,name string)bool{
 quick:=acceleratorName.FindStringSubmatch(name)
 if quick==nil&&!legacyName.MatchString(name){return false}
 path:=filepath.Join(dir,name)
 info,err:=os.Lstat(path)
 if err!=nil||!info.Mode().IsRegular()||info.Size()<24{return false}
 same:=func(current os.FileInfo)bool{return current.Mode().IsRegular()&&os.SameFile(current,info)&&current.Size()==info.Size()&&current.ModTime().Equal(info.ModTime())}
 f,err:=os.Open(path)
 if err!=nil{return false}
 defer f.Close()
 if now,e:=f.Stat();e!=nil||!same(now)||!hasMagic(f){return false}
 var rec record
 var ok bool
 if quick!=nil{rec,ok=oldAccelerator(f,info.Size(),quick[1])}else{rec,ok=oldIndex(f,info.Size())}
 if !ok{return false}
 h:=sha256.New()
 if n,e:=io.Copy(h,io.NewSectionReader(f,0,rec.size));e!=nil||n!=rec.size{return false}
 copy(rec.digest[:],h.Sum(nil))
 if quick==nil{rec.scope=rec.digest}
 if rec.name()!=name{return false}
 rec.modified=info.ModTime().UnixMilli()
 saved,pack,e:=storeRecord(dir,f,rec,"",nil,true)
 if e!=nil||saved.digest!=rec.digest||saved.size!=rec.size||f.Close()!=nil{return false}
 current,e:=os.Lstat(filepath.Join(dir,packName))
 if e!=nil||!current.Mode().IsRegular()||!os.SameFile(current,pack)||current.Size()<saved.offset+saved.size{return false}
 if now,e:=os.Lstat(path);e!=nil||!same(now){return false}
 return os.Remove(path)==nil
}
