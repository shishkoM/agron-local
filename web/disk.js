// Read-only SQLite virtual filesystem. File references stay inside this worker.
let engine,opening;
const reader=new FileReaderSync();
let requestedBytes=0,pointLookup=false;
function readBytes(blob,start,end){
  const part=blob.slice(start,end);
  const data=part.localBase?part.bytes():new Uint8Array(reader.readAsArrayBuffer(part));
  requestedBytes+=data.byteLength;
  return data;
}
const quote=s=>'"'+s.replace(/"/g,'""')+'"';
function progress(name,pct){
  postMessage({tag:'progress',name:name+(pct==null?'':' · '+Math.min(100,Math.floor(pct))+'%')});
}
const pause=()=>new Promise(resolve=>setTimeout(resolve,0));
// One bounded read-ahead window. SQLite can still seek anywhere, including in fragmented files.
let pipeline=null,leafWindow=null;
const aheadBytes=4*1024*1024;
function scheduleAhead(pipe,start){
  if(pipe!==pipeline||start>=pipe.file.size||pipe.future)return;
  const next={start,data:null};
  requestedBytes+=Math.min(aheadBytes,pipe.file.size-start);
  next.ready=pipe.file.slice(start,start+aheadBytes).arrayBuffer().then(buf=>{
    next.data=new Uint8Array(buf);
  },()=>{next.data=null});
  pipe.future=next;
}
async function yieldAhead(){
  const p=pipeline;
  if(p?.future&&p.end+1048576>=p.future.start&&!p.future.data)await p.future.ready;
}
function forwardBytes(file,start,amount,seq){
  if(leafWindow?.file===file){
    const part=leafWindow.getWindow(start);
    if(part?.bytes&&part.end-start>=Math.min(131072,file.size-start))
      return part.bytes.subarray(start-part.start,start-part.start+amount);
  }
  const p=pipeline;
  if(!p||p.file!==file)return readBytes(file,start,start+amount);
  const has=(b)=>b?.data&&b.start<=start&&start<b.start+b.data.length;
  if(has(p.future)){
    p.current=p.future;p.future=null;
  }
  if(has(p.current)){
    const b=p.current,after=b.start+b.data.length;
    scheduleAhead(p,after);
    const end=Math.min(start+amount,after);
    p.end=end;
    return b.data.subarray(start-b.start,end-b.start);
  }
  if(seq>=3){
    const end=Math.min(file.size,start+amount);
    if(p.future&&p.future.start+aheadBytes<=start)p.future=null;
    scheduleAhead(p,end);
    p.end=end;
  }
  return readBytes(file,start,start+amount);
}

class LocalFiles extends VFS.Base{
  name='picked';
  files=new Map();cache=new Map();
  xOpen(path,id,flags,out){
    if(!(flags&VFS.SQLITE_OPEN_MAIN_DB)||!opening)return VFS.SQLITE_CANTOPEN;
    this.files.set(id,{file:opening,next:-1,streak:0});
    out.setInt32(0,VFS.SQLITE_OPEN_READONLY,true);return 0;
  }
  xFileSize(id,out){out.setBigInt64(0,BigInt(this.files.get(id).file.size),true);return 0}
  xClose(id){this.files.delete(id);this.cache.clear();return 0}
  xDeviceCharacteristics(){return VFS.SQLITE_IOCAP_IMMUTABLE}
  xAccess(path,flags,out){out.setInt32(0,0,true);return 0}
  xRead(id,buf,offset){
    try{
      const unit=131072,stream=this.files.get(id),file=stream.file;
      let done=0;
      while(done<buf.length&&offset<file.size){
        const start=offset-offset%unit,key=id+':'+start;
        let block=this.cache.get(key);
        if(!block&&sparseRead?.file===file){
          const bytes=sparseRead.pages.get(offset);
          if(bytes&&bytes.length===buf.length-done){
            buf.set(bytes,done);done+=bytes.length;break;
          }
        }
        if(!block&&pointLookup&&buf.length<=65536){
          // A keyed lookup generally needs only one leaf and a few B-tree
          // pages. Let SQLite retain them instead of reading 128 KiB per seek.
          const bytes=readBytes(file,offset,offset+buf.length-done);
          buf.set(bytes,done);done+=bytes.length;break;
        }
        if(!block){
          // Short reads for the schema. Coalesce reads only after a sequential scan starts.
          stream.streak=start===stream.next?stream.streak+1:0;
          const amount=stream.streak>=3?8*unit:unit;
          const all=forwardBytes(file,start,amount,stream.streak);
          stream.next=start+all.length;
          for(let p=0;p<all.length;p+=unit){
            if(this.cache.size>=96)this.cache.delete(this.cache.keys().next().value);
            this.cache.set(id+':'+(start+p),all.subarray(p,p+unit));
          }
          block=all.subarray(0,unit);
        }
        const len=Math.min(buf.length-done,block.length-(offset-start));
        if(len<=0)return VFS.SQLITE_IOERR;
        buf.set(block.subarray(offset-start,offset-start+len),done);done+=len;offset+=len;
      }
      if(done!==buf.length){buf.fill(0,done);return VFS.SQLITE_IOERR_SHORT_READ}
      return 0;
    }catch{return VFS.SQLITE_IOERR}
  }
}
async function query(db,sql,args=[]){
  const data=[];
  for await(const st of engine.statements(db,sql)){
    engine.bind_collection(st,args);
    while((await engine.step(st))===SQLite.SQLITE_ROW)data.push(engine.row(st));
  }
  return data;
}
const batchSize=1024;
function sqlProjection(t,indices){
  return (indices||t.indices).map(i=>t.expr[i]).join(',');
}
function dbRow(st,t,indices,bias=0){
  const row=[];
  if(!indices)return engine.row(st).slice(bias).map(str);
  for(let j=0;j<indices.length;j++)row[indices[j]]=str(engine.column(st,j+bias));
  return row;
}
async function* dbChunks(t,indices,start=0){
  const sql='SELECT '+(t.keySQL?t.keySQL+',':'')+sqlProjection(t,indices)+t.from+(start?' LIMIT -1 OFFSET '+start:'');
  for await(const st of engine.statements(t.db,sql)){
    let page=[],pos=start;
    while(await engine.step(st)===SQLite.SQLITE_ROW){
      if(t.keySQL&&!page.length)t.keys.set(pos,engine.column(st,0));
      page.push(dbRow(st,t,indices,t.keySQL?1:0));
      if(page.length>=batchSize){yield {pos,data:page};pos+=page.length;page=[]}
    }
    if(page.length)yield {pos,data:page};
  }
}
// A sparse viewport can otherwise require dozens of synchronous round trips.
// Only use keys in a proven gap-free interval. SQLite still reads every cell,
// verifies the projection, and handles unusual keys and overflow pages.
let sparseRead=null;
function pointKey(t,pos){
  const start=pos-pos%batchSize,key=t.keys.get(start);
  if(!Number.isSafeInteger(key)||key<0)return;
  if(start===pos)return key;
  const end=Math.min(start+batchSize,t.count-1),next=t.keys.get(end);
  if(Number.isSafeInteger(next)&&next-key===end-start)return key+pos-start;
}
function prefetchLeaves(t,keys){
  const {size,pages,rootPage}=t.tree,file=t.dbFile;
  const branches=t.tree.branches??=new Map(),loaded=new Map();
  let level=new Map([[rootPage,keys]]);
  for(let depth=0;level.size&&depth<12;depth++){
    const jobs=[],next=new Map();
    for(const pg of level.keys()){
      if(!Number.isSafeInteger(pg)||pg<2||pg>pages)return;
      if(branches.has(pg))loaded.set((pg-1)*size,branches.get(pg));
      else jobs.push({at:(pg-1)*size,n:size,apply:b=>loaded.set((pg-1)*size,b)});
    }
    gatherRanges(file,jobs);
    for(const [pg,ids] of level){
      const bytes=loaded.get((pg-1)*size);
      if(bytes[0]===13)continue;
      const n=readShort(bytes,3);
      if(bytes[0]!==5||12+2*n>size)return;
      if(branches.size*size>=2097152)branches.delete(branches.keys().next().value);
      branches.set(pg,bytes);
      for(const id of ids){
        let lo=0,hi=n;
        while(lo<hi){
          const mid=(lo+hi)>>>1,cell=readShort(bytes,12+mid*2);
          if(cell<12+2*n||cell+5>size)return;
          let key=0;
          for(let j=cell+4;;j++){
            if(j>=size||j>=cell+12)return;
            const b=bytes[j];key=key*128+(b&127);
            if(b<128)break;
          }
          if(key<id)lo=mid+1;else hi=mid;
        }
        const child=readLong(bytes,lo===n?8:readShort(bytes,12+2*lo));
        if(!next.has(child))next.set(child,[]);
        next.get(child).push(id);
      }
    }
    level=next;
  }
  return {file,pages:loaded};
}
// Verification needs only the columns referenced by the predicates.
// Restore their original offsets for makeTest; the viewport still gets full rows.
function restoreProjection(row,indices,bias=0){
  if(!indices)return (bias?row.slice(bias):row).map(str);
  const result=[];
  for(let i=0;i<indices.length;i++)result[indices[i]]=str(row[i+bias]);
  return result;
}
async function sparseRows(t,positions,indices){
  if(!t.tree||!t.indexFile||!t.dbFile?.localBase||positions.length<3||positions.length>128||
      positions.at(-1)-positions[0]<positions.length*2)return;
  const keys=positions.map(i=>pointKey(t,i));
  if(keys.some(k=>k==null))return;
  const previous=pointLookup;
  try{
    sparseRead=prefetchLeaves(t,keys);
    pointLookup=true;
    const sql='SELECT '+t.keySQL+','+sqlProjection(t,indices)+t.from+' WHERE '+t.keySQL+
      ' IN ('+keys.map(()=>'?').join(',')+') ORDER BY '+t.keySQL;
    const rows=await query(t.db,sql,keys);
    if(rows.length===keys.length&&rows.every((r,i)=>r[0]===keys[i]))return rows.map(r=>restoreProjection(r,indices,1));
  }finally{sparseRead=null;pointLookup=previous}
}
async function dbPage(t,pos,n,indices){
  // Resume from the closest known rowid. Never assume consecutive or positive keys.
  let start=pos-pos%batchSize;
  if(!t.keys.has(start))start=pos-pos%checkpointRows;
  if(!t.keys.has(start)&&t.indexFile?.meta.omit?.length){
    const keys=t.indexFile.meta.keys;
    let lo=0,hi=keys.length;
    while(lo<hi){
      const mid=(lo+hi)>>>1;
      if(keys[mid][0]<=pos)lo=mid+1;else hi=mid;
    }
    if(lo)start=keys[lo-1][0];
  }
  let key=t.keys.get(start);
  // With unique integer rowids, this boundary difference proves that the
  // entire interval is gap-free. Otherwise retain the explicit offset.
  if(t.keySQL&&key!=null&&pos>start&&pos<start+batchSize){
    const end=Math.min(start+batchSize,t.count==null?Infinity:t.count-1);
    const next=t.keys.get(end);
    if(Number.isSafeInteger(next)&&Number.isSafeInteger(key)&&next-key===end-start){
      key+=pos-start;start=pos;
    }else if(typeof key==='bigint'&&typeof next==='bigint'&&next-key===BigInt(end-start)){
      key+=BigInt(pos-start);start=pos;
    }
  }
  const suffix=key==null?'':' WHERE '+t.keySQL+'>=? ORDER BY '+t.keySQL;
  const previous=pointLookup;
  pointLookup=!!t.indexFile&&key!=null&&pos===start&&n<=8;
  try{
    const rows=await query(t.db,'SELECT '+sqlProjection(t,indices)+t.from+suffix+' LIMIT ? OFFSET ?',key==null?[n,pos]:[key,n,pos-start]);
    return rows.map(r=>restoreProjection(r,indices));
  }finally{pointLookup=previous}
}
async function initSQLite(){
  if(engine)return;
  let binary;const encoded=WASMB64;
  if(Uint8Array.fromBase64)binary=Uint8Array.fromBase64(encoded);
  else{
    const s=atob(encoded);
    binary=new Uint8Array(s.length);
    for(let i=0;i<s.length;i++)binary[i]=s.charCodeAt(i);
  }
  engine=SQLite.Factory(await SQLiteFactory({wasmBinary:binary,locateFile:()=>''}));
  engine.vfs_register(new LocalFiles(),false);
}
async function openSQLite(file){
  await initSQLite();
  let db;
  try{opening=file;db=await engine.open_v2('local.db',SQLite.SQLITE_OPEN_READONLY,'picked')}
  finally{opening=null}
  try{
    await engine.exec(db,'PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; PRAGMA temp_store=MEMORY; PRAGMA cache_size=-4096;');
    return db;
  }catch(e){await engine.close(db);throw e}
}
// Executed only by the independently cancellable counting worker.
async function countTables(items){
  for(const t of items)t.file=asFile(t.file);
  let db,last;
  try{
    for(const {file,tableName,index,key,from} of items){
      if(last!==file){
        if(db){await engine.close(db);db=null}
        db=await openSQLite(file);last=file;
      }
      let count;
      if(key){
        try{count=await countForScrolling(db,file,index,tableName,key,from)}catch{}
      }
      if(count==null)count=Number((await query(db,'SELECT count(*)'+(from||' FROM '+quote(tableName))))[0][0]);
      postMessage({tag:'counted',index,count});
    }
    postMessage({tag:'countDone'});
  }finally{if(db)await engine.close(db)}
}
// Keep counting, anchors, search, relationship and sort positions in the same
// logical projection. SQLite can still push the rowid range into the subquery.
function visibleSource(table,key,column){
  const source=' FROM '+quote(table)+' NOT INDEXED';
  if(column==null)return source;
  const id=quote(column);
  return ' FROM (SELECT '+(key?key+' AS '+key+',':'')+'*'+source+
    ' WHERE CASE WHEN typeof('+id+")='text' AND length("+id+')>='+creditMarker.length+
    " THEN instr(lower("+id+"),'"+creditMarker+"')=0 ELSE 1 END)";
}
async function sqlite(label,file){
  const db=await openSQLite(file);
  try{
    const geometry=fileInfo(file);
    const tables=await query(db,"SELECT name,sql,rootpage FROM sqlite_master WHERE type='table' AND name NOT GLOB 'sqlite_*' AND name!='android_metadata' ORDER BY rowid");
    if(!tables.length)problem('לא נמצאו טבלאות רגילות במסד.');
    const tableNames=new Set(tables.map(([n])=>n));
    const fts=tables.filter(([,sql])=>/\bUSING\s+fts[345]\s*\(/i.test(sql)).map(([n])=>n);
    const skip=new Set(fts.flatMap(n=>['content','segments','segdir','stat','docsize','idx','config','data'].map(a=>n+'_'+a)));
    let primary=true;
    for(const [name,sql,rootPage] of tables){
      if(skip.has(name))continue;
      const title=label+' / '+name;
      progress(title);
      try{
        let table=name,columnNames=null;
        if(fts.includes(name)){
          const match=sql.match(/\bcontent\s*=\s*(?:'([^']+)'|"([^"]+)"|([\w]+))/i);
          const target=match?.[1]||match?.[2]||match?.[3];
          if(target&&tableNames.has(target))continue;
          if(!tableNames.has(name+'_content')){warnings.push(title+' — אינדקס ללא טבלת תוכן זמינה.');continue}
          table=name+'_content';
          if(/\bUSING\s+fts5\s*\(/i.test(sql)){
            const raw=sql.slice(sql.search(/\bUSING\s+fts5\s*\(/i)).replace(/^.*?\(/,'').replace(/\)\s*$/,'');
            columnNames=(raw.match(/(?:"(?:[^"]|"")*"|'(?:[^']|'')*'|\[[^\]]*\]|`[^`]*`|[^,"'\[`])+/g)||[]).filter(c=>!c.includes('=')).map(c=>c.trim().replace(/\s+UNINDEXED$/i,'').replace(/^["'`\[]|["'`\]]$/g,'').replace(/""/g,'"'));
          }
        }else if(/CREATE\s+VIRTUAL\s+TABLE/i.test(sql)){
          warnings.push(title+' — מודול הטבלה הווירטואלית אינו זמין ביישום.');continue;
        }
        let info=await query(db,'SELECT name,type,pk,hidden,dflt_value FROM pragma_table_xinfo(?) WHERE hidden<>1 ORDER BY cid',[table]);
        if(table!==name)info=info.filter(([k])=>!['id','docid'].includes(k));
        if(!info.length)continue;
        const actual=info.map(row=>row[0]);
        const cols=table===name?actual:actual.map((c,i)=>columnNames?.[i]||c.replace(/^c\d+/,'')||c);
        const lower=actual.map(c=>c.toLowerCase());
        const keySQL=/\bWITHOUT\s+ROWID\b/i.test(sql)?null:['rowid','_rowid_','oid'].find(c=>!lower.includes(c));
        const number=infer(cols).number;
        let from=visibleSource(table,keySQL,actual[number]);
        const expr=actual.map(c=>'CASE WHEN typeof('+quote(c)+")='blob' THEN NULL ELSE CAST("+quote(c)+' AS TEXT) END');
        const first=(await query(db,'SELECT '+(keySQL?keySQL+',':'')+expr.join(',')+from+' LIMIT 1'))[0];
        const sample=first?first.slice(keySQL?1:0).map(str):[];
        const leadingHeader=repeatedHeader(cols,sample);
        if(leadingHeader){
          // All consumers, including count, bookmarks, keyset paging and
          // indexing, must see the very same sequence. No writes to SQLite.
          if(keySQL){
            const id=first[0];
            if(!Number.isSafeInteger(id)&&typeof id!=='bigint')throw Error('rowid');
            from=' FROM (SELECT '+keySQL+' AS '+keySQL+',*'+from+' WHERE '+keySQL+'<>'+id+')';
          }else from=' FROM (SELECT *'+from+' LIMIT -1 OFFSET 1)';
        }
        // A quick search displays at most 200 matches. Read one extra row to detect more.
        const large=file.size>4*1024*1024;
        const countQuery=large?'SELECT count(*) FROM (SELECT 1'+from+' LIMIT 201)':'SELECT count(*)'+from;
        const n=Number((await query(db,countQuery))[0][0]);
        const count=large&&n===201?null:n;
        const item={db,from,expr,leadingHeader,tableName:table,dbFile:file,indices:cols.map((_,i)=>i),label:title,cols,count,mode:'SQLite',primary};
        item.keySQL=keySQL;
        if(geometry&&keySQL&&rootPage>1&&table===name)item.tree={...geometry,rootPage};
        if(!leadingHeader&&number==null&&geometry&&item.keySQL&&rootPage>1&&table===name&&info.every(([,,,hidden,d])=>!hidden&&(d==null||/^(?:null|''|""|[-+]?\d+(?:\.\d+)?)$/i.test(String(d).trim())))){
          item.rootPage=rootPage;item.geometry=geometry;
        }
        item.keys=new Map();item.lanes=new Map();item.quoted=actual.map(quote);
        item.sample=leadingHeader?(await dbPage(item,0,1))[0]||[]:sample;
        collections.push(item);primary=false;
      }catch(e){warnings.push(title+' — '+reason(e))}
    }
  }finally{if(!collections.some(t=>t.db===db))await engine.close(db)}
}
function csvEncoding(blob){
  const b=readBytes(blob,0,Math.min(262144,blob.size));
  if(b[0]===255&&b[1]===254)return 'utf-16le';
  if(b[0]===254&&b[1]===255)return 'utf-16be';
  try{new TextDecoder('utf-8',{fatal:true}).decode(b,{stream:b.length<blob.size});return 'utf-8'}
  catch{return 'windows-1255'}
}
let csvCache;
function csvRows(t,part){
  if(csvCache?.chunk===part.file)return csvCache.rows;
  const rows=JSON.parse(reader.readAsText(part.file));
  csvCache={chunk:part.file,rows};return rows;
}
async function csvFile(label,file,ext){
  const format=csvEncoding(file);
  const decoder=new TextDecoder(format);
  let start=0,pending='',header=null,leadingHeader=false,number,options,parser,n=0,count=0,sample,tick=0;
  const parts=[],unit=512*1024;
  while(start<file.size){
    const end=Math.min(file.size,start+unit),last=end===file.size;
    let s=pending+decoder.decode(readBytes(file,start,end),{stream:!last});
    start=end;
    if(s.includes('\0'))problem('קובץ הטקסט מכיל תווים בינאריים.');
    if(!options){
      const sep=s.match(/^sep=(.)\r?\n/i);if(sep)s=s.slice(sep[0].length);
      options={delimiter:sep?.[1]||(ext==='tsv'?'\t':''),skipEmptyLines:'greedy',delimitersToGuess:[',','\t',';','|']};
      parser=new Papa.ParserHandle(options);
    }
    let tail='';
    if(!last&&s.endsWith('\r')){tail='\r';s=s.slice(0,-1)}
    const parsed=parser.parse(s,0,!last);
    if(parsed.errors.some(er=>er.type==='Quotes'&&(last||er.code!=='MissingQuotes')))problem('שגיאת מירכאות בקובץ.');
    let rows=parsed.data;pending=last?'':s.slice(parsed.meta.cursor||0)+tail;
    if(!header&&rows.length){header=rows.shift();n=header.length;number=infer(header).number}
    if(number!=null)rows=rows.filter(row=>!creditRow(row,number));
    if(!count&&!leadingHeader&&rows.length&&repeatedHeader(header,rows[0])){
      leadingHeader=true;rows.shift();
    }
    if(rows.length){
      for(const row of rows){
        if(row.length>n)n=row.length;
        for(let i=0;i<row.length;i++)row[i]=str(row[i]);
      }
      sample??=rows[0];
      parts.push({start:count,end:count+rows.length,file:new Blob([JSON.stringify(rows)])});
      count+=rows.length;
    }
    if(performance.now()-tick>80){progress(label,start/file.size*100);await pause();tick=performance.now()}
  }
  if(!count)problem('לא נמצאו רשומות בקובץ.');
  const used=new Set(),cols=Array.from({length:n},(_,i)=>{
    const v=clean(header[i])||'עמודה '+(i+1);let name=v,num=2;
    while(used.has(name))name=v+' ('+(num++)+')';
    used.add(name);return name;
  });
  collections.push({label,cols,count,sample,parts,leadingHeader,mode:'CSV'});
}
async function* chunks(t,indices){
  if(t.db){yield* dbChunks(t,indices?.length?indices:null);return}
  if(t.parts){
    for(const part of t.parts){
      const src=csvRows(t,part);
      for(let i=0;i<src.length;i+=batchSize)yield {pos:part.start+i,data:src.slice(i,i+batchSize)};
    }
  }else for(let i=0;i<t.count;i+=batchSize)yield {pos:i,data:t.rows.slice(i,i+batchSize)};
}
async function portion(t,pos,n,indices){
  if(t.db)return dbPage(t,pos,n,indices);
  if(t.rows)return t.rows.slice(pos,pos+n);
  const data=[];
  for(const part of t.parts){
    if(pos+n<=part.start)break;
    if(part.end<=pos)continue;
    data.push(...csvRows(t,part).slice(Math.max(0,pos-part.start),pos+n-part.start));
  }
  return data;
}

// Collect sparse rowid checkpoints while counting. A distant viewport can then be
// fetched with a keyset query instead of walking the entire prefix on every scroll.
const checkpointRows=4096;
async function countForScrolling(db,file,index,tableName,key,from){
  const source=from||' FROM '+quote(tableName)+' NOT INDEXED';
  let last,total=0,points=[],tick=performance.now();
  function flush(){
    if(!points.length)return;
    postMessage({tag:'anchors',index,points,total});
    points=[];tick=performance.now();
  }
  pipeline={file,end:0};
  try{
    for(;;){
      const after=total?' WHERE '+key+'>?':'';
      await yieldAhead();
      const [[low,high,n]]=await query(db,'SELECT min(r),max(r),count(*) FROM (SELECT '+key+' AS r'+source+after+' ORDER BY '+key+' LIMIT '+checkpointRows+')',total?[last]:[]);
      if(!n)break;
      if(total&&high<=last)throw Error('order');
      points.push([total,low]);last=high;total+=n;
      if(total===checkpointRows||performance.now()-tick>100)flush();
      if(n<checkpointRows)break;
    }
    flush();return total;
  }finally{pipeline=null}
}
// A viewport can span multiple sources. Only request the section already counted.
async function browseWindow(msg,guard){
  const data=[];
  let skip=msg.start;
  for(let s=0;s<collections.length&&data.length<msg.limit;s++){
    if(!inSourceScope(msg,s))continue;
    const t=collections[s];
    const index=msg.people&&msg.src<0?people:null;
    const count=t.count==null?null:t.count-(index?.removed[s]||0);
    if(count!=null&&skip>=count){skip-=count;continue}
    const length=msg.limit-data.length;
    if(index?.direct[s]){
      const list=await peopleWindow(index,s,skip+length,guard);
      if(!list)return [];
      data.push(...await page(list,skip,length,guard));
    }else{
      const rows=await portion(t,skip,count==null?length:Math.min(length,count-skip));
      const items=rows.map((row,i)=>({s,i:skip+i,row}));
      if(index)await expandPeople(items,index,guard);
      data.push(...items);
    }
    if(t.count==null)break;
    skip=0;
  }
  return data;
}
