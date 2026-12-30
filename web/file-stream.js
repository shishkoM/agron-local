// Inspect only the ZIP directory and the SQLite magic for this decision.
// File objects stay read-only. The destination handle stays on the main thread.
async function inspectArchives(files){
  const archives=[];
  for(const [index,file] of files.entries()){
    try{
      if(!zipHeader(readBytes(file,0,4)))continue;
      const entries=zipEntries(file);
      if(entries.some(e=>e.name==='xl/workbook.xml')&&entries.some(e=>e.name==='[Content_Types].xml'))continue;
      const db=[],skipped=[];
      for(const e of entries){
        if(/[\\/]$/.test(e.name)||/(?:^|[\\/])(?:__MACOSX[\\/]|\._)/i.test(e.name))continue;
        try{
          if(await hasDBHeader(file,e)){db.push(e);continue}
        }catch{}
        skipped.push(e.name);
      }
      if(db.length)archives.push({index,db,skipped});
    }catch{} // The regular importer reports invalid or unsupported archives.
  }
  postMessage({tag:'inspected',archives});
}
let blockWritten;
const writeBlock=data=>new Promise(resolve=>{
  blockWritten=resolve;
  postMessage({tag:'bytes',data},[data.buffer]);
});
async function streamDB(file,entry,compare){
  const {at,compressed,size,crc,method}=entry;
  if(!Number.isSafeInteger(size)||size<16)problem('גודל לא תקין בכותרת הארכיון.');
  let source=file;
  if(!compare){
    const h=readBytes(file,at,at+30);
    if(h.length!==30||u32(h,0)!==0x04034b50||u16(h,8)!==method||((entry.flags|u16(h,6))&1))problem('כותרת ZIP לא תקינה או קובץ מוגן בסיסמה.');
    const start=at+30+u16(h,26)+u16(h,28);
    if(start+compressed>file.size||![0,8].includes(method))problem('הנתונים בארכיון חסרים או לא נתמכים.');
    source=file.slice(start,start+compressed);
  }
  const capacity=4*1024*1024;
  let buffer=compare?null:new Uint8Array(capacity),used=0,sum=-1,count=0,t=0;
  const notify=()=>{postMessage({tag:'writing',count,compare});t=performance.now()};
  async function accept(b){
    if(count+b.length>size)problem('הנתונים שחולצו ארוכים מהגודל שנרשם בארכיון.');
    for(let i=0;i<b.length;i++)sum=crcMap[(sum^b[i])&255]^(sum>>>8);
    count+=b.length;
    if(!compare){
      for(let p=0;p<b.length;){
        const take=Math.min(capacity-used,b.length-p);
        buffer.set(b.subarray(p,p+take),used);used+=take;p+=take;
        if(used===capacity){
          await writeBlock(buffer);
          used=0;buffer=new Uint8Array(capacity);
        }
      }
    }
    if(performance.now()-t>125)notify();
  }
  if(compare||method===0){
    for(let p=0;p<source.size;p+=capacity)await accept(readBytes(source,p,p+capacity));
  }else{
    let codec;
    try{codec=new DecompressionStream('deflate-raw')}catch{}
    if(codec){
      let offset=0;
      const input=new ReadableStream({
        pull(ctrl){
          if(offset>=source.size){ctrl.close();return}
          const end=Math.min(source.size,offset+65536);
          ctrl.enqueue(readBytes(source,offset,end));offset=end;
        }
      });
      const reader=input.pipeThrough(codec).getReader();
      try{
        for(;;){
          const part=await reader.read();if(part.done)break;
          await accept(part.value);
        }
      }catch(e){await reader.cancel().catch(()=>{});throw e}
    }else{
      const pending=[];
      const inflater=new Inflate(chunk=>pending.push(chunk));
      for(let p=0;p<source.size;p+=16384){
        const end=Math.min(source.size,p+16384);
        inflater.push(readBytes(source,p,end),end===source.size);
        for(const b of pending)await accept(b);
        pending.length=0;
      }
    }
  }
  const valid=count===size&&((sum^-1)>>>0)===crc;
  if(!compare&&!valid)problem('בדיקת תקינות ZIP נכשלה. הקובץ לא נשמר.');
  if(!compare&&used)await writeBlock(buffer.subarray(0,used));
  notify();
  postMessage({tag:'streamEnd',valid,count});
}
