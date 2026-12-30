// ZIP directory access and bounded reads.
const dv=b=>new DataView(b.buffer,b.byteOffset,b.byteLength);
const u16=(b,i)=>dv(b).getUint16(i,true),u32=(b,i)=>dv(b).getUint32(i,true);
function u64(b,p){
  const v=Number(dv(b).getBigUint64(p,true));
  if(!Number.isSafeInteger(v))problem('היישום אינו יכול לייצג את ההיסט בקובץ זה.');
  return v;
}
function* zipDir(file){
  const end=readBytes(file,Math.max(0,file.size-65557),file.size);
  let p=end.length-22;
  while(p>=0&&(u32(end,p)!==0x06054b50||p+22+u16(end,p+20)!==end.length))p--;
  if(p<0)problem('מבנה ארכיון ZIP לא תקין.');
  if(u16(end,p+4)||u16(end,p+6))problem('יש לאחד את חלקי הארכיון לפני הפתיחה.');
  let pos=u32(end,p+16),total=u16(end,p+10);
  if(pos===0xffffffff||total===0xffff||u32(end,p+12)===0xffffffff){
    const at=file.size-end.length+p;
    const locator=readBytes(file,at-20,at);
    if(u32(locator,0)!==0x07064b50)problem('לא נמצאה ספריית ZIP64.');
    const first=u64(locator,8),record=readBytes(file,first,first+56);
    if(u32(record,0)!==0x06064b50)problem('ארכיון ZIP64 לא תקין.');
    pos=u64(record,48);total=u64(record,32);
  }
  let page,base=-1;
  for(let i=0;i<total;i++){
    if(!page||base+page.length-pos<196660&&base+page.length<file.size){
      page=readBytes(file,pos,pos+524288);base=pos;
    }
    const posIn=pos-base;
    if(pos+46>file.size||u32(page,posIn)!==0x02014b50)problem('ספריית הארכיון נפגמה.');
    const h=page.subarray(posIn),flags=u16(h,8),method=u16(h,10),crc=u32(h,16);
    let compressed=u32(h,20),size=u32(h,24),at=u32(h,42);
    const nameEnd=46+u16(h,28),extraEnd=nameEnd+u16(h,30);
    let name=text(h.subarray(46,nameEnd));
    for(let k=nameEnd;k+4<=extraEnd;){
      const tag=u16(h,k),length=u16(h,k+2);let start=k+4;
      if(start+length>extraEnd)problem('מבנה ZIP אינו שלם.');
      if(tag===1){
        if(size===0xffffffff){size=u64(h,start);start+=8}
        if(compressed===0xffffffff){compressed=u64(h,start);start+=8}
        if(at===0xffffffff)at=u64(h,start);
      }else if(tag===0x7075&&length>5)name=text(h.subarray(start+5,start+length));
      k+=4+length;
    }
    pos+=extraEnd+u16(h,32);
    yield {flags,method,crc,compressed,size,at,name};
  }
}
const crcMap=Uint32Array.from({length:256},(_,i)=>{
  let a=i;
  for(let k=0;k<8;k++)a=(a>>>1)^((a&1)?0xedb88320:0);
  return a>>>0;
});
async function unwrap(file,entry){
  const {flags,method,crc,compressed,size,at,name}=entry;
  if(flags&1)problem('הפריט מוגן בסיסמה.');
  const h=readBytes(file,at,at+30);
  if(u32(h,0)!==0x04034b50||u16(h,8)!==method)problem('רשומת קובץ לא תקינה בארכיון.');
  const start=at+30+u16(h,26)+u16(h,28);
  if(start+compressed>file.size)problem('חסרים נתונים בארכיון.');
  const src=file.slice(start,start+compressed);
  if(method!==0&&method!==8)problem('שיטת הדחיסה אינה נתמכת. נסו לפתוח את הקובץ אחרי חילוץ מקומי.');
  let sum=-1,n=0,t=0,chunks=[],parts=[],pendingBytes=0;
  function flush(){
    if(chunks.length)parts.push(new Blob(chunks));chunks=[];pendingBytes=0;
  }
  function collect(buf){
    n+=buf.length;
    if(n>size)problem('גודל הקובץ אינו תואם למידע בארכיון.');
    for(let k=0;k<buf.length;k++)sum=crcMap[(sum^buf[k])&255]^(sum>>>8);
    if(method===8){
      chunks.push(buf);pendingBytes+=buf.length;
      if(pendingBytes>=4*1024*1024)flush();
    }
    if(performance.now()-t>130){progress('חילוץ '+name,size?n/size*100:100);t=performance.now()}
  }
  let stream;
  if(method===8&&typeof DecompressionStream!=='undefined'){
    try{stream=src.stream().pipeThrough(new DecompressionStream('deflate-raw'))}catch{}
  }
  if(method===0||stream){
    const r=(stream||src.stream()).getReader();
    try{for(;;){const part=await r.read();if(part.done)break;collect(part.value)}}
    catch(e){await r.cancel().catch(()=>{});throw e}
  }else{
    const inflater=new Inflate(buf=>collect(buf));
    for(let p=0;p<src.size;p+=16384){
      inflater.push(readBytes(src,p,p+16384),p+16384>=src.size);
      if(p%1048576===0)await pause();
    }
  }
  if(n!==size||((sum^-1)>>>0)!==crc)problem('בדיקת תקינות הקובץ בארכיון נכשלה.');
  if(method===0)return src;
  flush();return new Blob(parts);
}
const sqlMagic='SQLite format 3\0';
function sqliteHeader(b){
  if(b.length<16)return false;
  for(let i=0;i<16;i++)if(b[i]!==sqlMagic.charCodeAt(i))return false;
  return true;
}
function zipHeader(b){return b.length>=4&&[0x04034b50,0x06054b50].includes(u32(b,0))}
function archiveEnd(file){
  const buf=readBytes(file,Math.max(0,file.size-65557),file.size);
  for(let i=buf.length-22;i>=0;i--)if(buf[i]===80&&u32(buf,i)===0x06054b50&&i+22+u16(buf,i+20)===buf.length)return true;
  return false;
}
// A sequential ZIP reader can consume local entries with no central directory.
function dataDescriptor(file,start,wide){
  const len=wide?20:12;
  for(let base=start;base<file.size;base+=1048576){
    const b=readBytes(file,base,Math.min(file.size,base+1048576+len+8));
    for(let k=0;k<1048576&&k+len<=b.length;k++){
      const abs=base+k;
      const signed=u32(b,k)===0x08074b50;
      const p=k+(signed?4:0),next=p+len;
      if(next>b.length)break;
      if(!signed&&(base+next!==file.size&&(next+4>b.length||b[next]!==80||![0x04034b50,0x02014b50].includes(u32(b,next)))))continue;
      if(u32(b,p+4)!==((abs-start)>>>0))continue;
      const compressed=wide?u64(b,p+4):u32(b,p+4);
      if(compressed!==abs-start)continue;
      return {crc:u32(b,p),size:wide?u64(b,p+12):u32(b,p+8),compressed,next:base+next};
    }
  }
  problem('חסר תיאור אורך לפריט דחוס בארכיון.');
}
function* localEntries(file){
  let at=0;
  while(at+30<=file.size){
    const h=readBytes(file,at,at+30);
    if(u32(h,0)!==0x04034b50)return;
    const flags=u16(h,6),method=u16(h,8),nameLen=u16(h,26),extraLen=u16(h,28);
    const start=at+30+nameLen+extraLen;
    if(start>file.size)problem('כותרת לא שלמה בארכיון.');
    const name=text(readBytes(file,at+30,at+30+nameLen));
    let crc=u32(h,14),compressed=u32(h,18),size=u32(h,22),next;
    const wide=compressed===0xffffffff||size===0xffffffff;
    if(flags&8){
      ({crc,compressed,size,next}=dataDescriptor(file,start,wide));
    }else{
      if(wide){
        const extra=readBytes(file,at+30+nameLen,start);
        for(let q=0;q+4<=extra.length;q+=4+u16(extra,q+2)){
          if(u16(extra,q)!==1)continue;
          let pos=q+4;
          if(size===0xffffffff){size=u64(extra,pos);pos+=8}
          if(compressed===0xffffffff)compressed=u64(extra,pos);
          break;
        }
      }
      next=start+compressed;
    }
    if(next>file.size||next<=at)problem('הפריט בארכיון אינו שלם.');
    yield {flags,method,crc,compressed,size,at,name};
    at=next;
  }
}
function zipEntries(file){
  if(archiveEnd(file)){
    try{return Array.from(zipDir(file))}
    catch(e){
      // The Android stream reader can still read intact local headers.
      if(u32(readBytes(file,0,4),0)!==0x04034b50)throw e;
    }
  }
  return Array.from(localEntries(file));
}
async function hasDBHeader(file,entry){
  if(entry.size<16||entry.flags&1||![0,8].includes(entry.method))return false;
  const h=readBytes(file,entry.at,entry.at+30);
  const start=entry.at+30+u16(h,26)+u16(h,28);
  if(!entry.method)return sqliteHeader(readBytes(file,start,start+16));
  const probe=new Uint8Array(16);let n=0;
  const inflater=new Inflate(bytes=>{
    const len=Math.min(16-n,bytes.length);
    if(len>0){probe.set(bytes.subarray(0,len),n);n+=len}
  });
  for(let p=0;p<entry.compressed&&n<16;p+=512){
    inflater.push(readBytes(file,start+p,start+Math.min(entry.compressed,p+512)),p+512>=entry.compressed);
  }
  return sqliteHeader(probe);
}
async function load(label,file,archive=true){
  if(!file.size)problem('הקובץ ריק.');
  let ext=label.split('.').pop().toLowerCase();
  const header=readBytes(file,0,16);
  if(sqliteHeader(header))return sqlite(label,file);
  if(archive&&zipHeader(header)){
    const entries=zipEntries(file);
    if(entries.some(e=>e.name==='xl/workbook.xml')&&entries.some(e=>e.name==='[Content_Types].xml'))ext='xlsx';
    else{
      let matched=false;
      const names=new Map();
      for(const e of entries){
        const n=e.name.split(/[\\/]/).pop();
        names.set(n,(names.get(n)||0)+1);
      }
      for(const e of entries){
        if(/[\\/]$/.test(e.name)||/(?:^|[\\/])(?:__MACOSX[\\/]|\._)/i.test(e.name))continue;
        const base=e.name.split(/[\\/]/).pop();
        if(file.skip?.includes(base.toLowerCase()))continue;
        const sub=names.get(base)>1?e.name:base;
        try{
          if(!allowed.test(base)&&!await hasDBHeader(file,e))continue;
          matched=true;
          await load(sub,await unwrap(file,e),false);
        }catch(err){warnings.push(sub+' — '+reason(err))}
      }
      if(!matched)problem('לא נמצאו בארכיון קובצי נתונים נתמכים.');
      return;
    }
  }
  if(['db','db3','sqlite','sqlite3'].includes(ext))problem('אין בקובץ כותרת SQLite תקינה. ודאו שזה מסד רגיל ולא מוצפן.');
  if(['csv','txt','tsv'].includes(ext))return csvFile(label,file,ext);
  if(ext!=='xlsx'&&!allowed.test(label))problem('סוג הקובץ אינו נתמך.');
  const b=new Uint8Array(await file.arrayBuffer());
  if(ext==='xlsx'||ext==='xls'){
    if(ext==='xlsx'&&(b[0]!==80||b[1]!==75))problem('יש לבחור חוברת Excel תקינה.');
    const book=XLSX.read(b,{type:'array',dense:true,cellText:true,cellHTML:false,cellFormula:false,dateNF:'dd/mm/yyyy'});
    for(const name of book.SheetNames){
      const sh=book.Sheets[name];if(!sh?.['!ref'])continue;
      const title=label+(book.SheetNames.length>1?' • '+name:'');
      guarded(title,()=>matrix(title,XLSX.utils.sheet_to_json(sh,{header:1,raw:false,blankrows:false,defval:''})));
    }
    return;
  }
  const s=text(b);
  if(ext==='json')json(label,s);else vcard(label,s);
}
async function signatureFor(file,t,edges){
  const meta=JSON.stringify([file.name,file.size,file.lastModified,t.label,t.count,t.cols,...(t.leadingHeader?['header-1']:[]),...(infer(t.cols).number==null?[]:['visible-1'])]);
  const id=await crypto.subtle.digest('SHA-256',await new Blob([meta,edges]).arrayBuffer());
  return Array.from(new Uint8Array(id),x=>x.toString(16).padStart(2,'0')).join('');
}
async function stamp(file,offset){
  if(!self.crypto?.subtle)return;
  try{
    const head=readBytes(file,0,4096),tail=readBytes(file,Math.max(0,file.size-4096),file.size);
    const edges=new Blob([head,tail]);
    for(const t of collections.slice(offset)){
      if(t.count==null)t.sigEdges=edges;
      t.signature=await signatureFor(file,t,edges);
      if(t.leadingHeader)t.previousSignature=await signatureFor(file,{...t,leadingHeader:false,
        count:t.count==null?null:t.count+1},edges);
    }
  }catch{}
}
let fileSerial=0;
async function importFiles(files){
  const side=[];
  for(const input of files){
    const file=asFile(input);
    if(/\.agidx$/i.test(file.name)){if(!/^agron-(?:people|order)-/i.test(file.name))side.push(file);continue}
    progress(file.name);
    const offset=collections.length;
    try{await load(file.name,file);await stamp(file,offset)}
    catch(e){warnings.push(file.name+' — '+reason(e))}
    finally{
      const fileId=++fileSerial;
      for(let i=offset;i<collections.length;i++)Object.assign(collections[i],{origin:file.name,file,fileId});
    }
  }
  const identities=new Map();
  for(const file of side.sort((a,b)=>Number(!!a.managed)-Number(!!b.managed)||Number(!!b.packed)-Number(!!a.packed)||b.lastModified-a.lastModified)){
    try{await attachIndex(file,-1,file.managed?{automatic:true,persistent:true}:{},identities)}
    catch(e){if(!file.managed)warnings.push(file.name+' — '+reason(e))}
  }
  ready();
}
function ready(){
  postMessage({tag:'complete',warnings,items:collections.map(t=>({label:t.label,cols:t.cols,count:t.count,sample:t.sample,mode:t.mode||'',primary:!!t.primary,origin:t.origin,slot:t.file?.localBase?t.file.slot:null,saved:t.file?.type==='application/x-agron-local-copy',fileSize:t.file?.size,fileId:t.fileId,signature:t.signature,previousSignature:t.previousSignature,countFile:t.count==null?t.dbFile:undefined,tableName:t.tableName,from:t.from,keySQL:t.keySQL,accelerated:t.indexFile?describeIndex(t.indexFile):null}))});
}
