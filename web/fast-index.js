// Versioned, read-only companion index. The original file is never opened for writing.
// Each segment has independent dictionaries and inverted row lists, so RAM use during
// construction depends on one segment rather than the size of the database.
const idxEncoder=new TextEncoder(),idxDecoder=new TextDecoder('utf-8',{fatal:true});
const indexMagic='AGLOCAL8',idxVersion=1;
const idxFields=['first','last','person','city','street','house','booth','place','address','dest'];
let writingIndex=null;
function indexCheck(b){
  let value=-1;
  for(let i=0;i<b.length;i++)value=crcMap[(value^b[i])&255]^(value>>>8);
  return (value^-1)>>>0;
}
function indexError(){problem('קובץ האינדקס פגום או חלקי. בחרו אינדקס תקין או בנו אותו מחדש.')}
function checkIndex(ok){if(!ok)indexError()}
async function indexIdentity(t){
  const raw=t.dbFile||t.file;
  const meta=JSON.stringify([idxVersion,t.file.name,t.file.size,t.file.lastModified,t.label,t.cols,raw.size]);
  const parts=[meta];
  for(let i=0;i<=16;i++){
    const at=Math.floor(Math.max(0,raw.size-8192)*i/16);
    parts.push(raw.slice(at,at+8192));
    if(raw.size<8192)break;
  }
  if(raw.localBase)parts.splice(1,parts.length-1,raw.bytes(parts.slice(1)));
  const dig=await crypto.subtle.digest('SHA-256',await new Blob(parts).arrayBuffer());
  return Array.from(new Uint8Array(dig),x=>x.toString(16).padStart(2,'0')).join('');
}
const idxWordPattern=/[א-ת]+|[a-z]+/g;
function indexNormalize(x){
  if(!x)return '';
  return /^[א-ת0-9a-zA-Z ._:/@+-]+$/.test(x)&&!x.includes('  ')?x.toLowerCase():norm(x);
}
class PostingGroup{
  constructor(label,segment){
    this.label=label;this.segment=segment;this.keys=new Map();this.lists=[];this.entries=0;
  }
  add(key,row){
    if(this.skip)return;
    let list=this.keys.get(key);
    if(!list){
      if(this.label>=0&&this.keys.size>=85000){
        // Very high-cardinality fields can still be searched with the full-text index.
        this.skip=true;this.keys.clear();this.lists=[];return;
      }
      this.keys.set(key,list=[]);this.lists.push(list);
      this.segment.memory+=136+(typeof key==='string'?key.length*2:0);
    }
    if(list.length&&list[list.length-1]===row)return;
    list.push(row);this.entries++;this.segment.memory+=11;
  }
  async store(out,n){
    return storeCompact(this,out,n);
  }
}
class IndexSegment{
  constructor(start,ids,numeric,relations,linksOnly,phoneColumn){
    this.phoneColumn=phoneColumn;
    this.links=relations?new RelationBuilder(relations):null;
    this.linksOnly=linksOnly;
    this.start=start;this.n=0;this.memory=0;this.groups=new Map();
    if(linksOnly)return;
    this.words=new PostingGroup(-1,this);this.groups.set(-1,this.words);
    if(numeric){this.numbers=new PostingGroup(-2,this);this.groups.set(-2,this.numbers)}
    this.fields=[];
    for(const id of ids){const g=new PostingGroup(id,this);this.groups.set(id,g);this.fields[id]=g}
  }
  addDigits(v,i,join){
    let pair=-1,prev=-1;
    for(let k=0;k<v.length;k++){
      const d=v.charCodeAt(k)-48;
      if(d<0||d>9){
        if(!join&&d!==-3&&d!==-16)pair=-1;
        continue;
      }
      if(pair>=0){
        const code=pair*10+d;
        if(code!==prev)this.numbers.add(code,i);
        prev=code;pair=code%100;
      }else if(pair===-1)pair=-2-d;
      else pair=(-2-pair)*10+d;
    }
  }
  append(rows,nCols){
    for(const row of rows){
      const i=this.n++;
      if(this.links)this.links.addRow(row,i);
      if(this.linksOnly)continue;
      for(let j=0;j<nCols;j++){
        const raw=row[j]||'',v=indexNormalize(raw);
        this.fields[j]?.add(v,i);
        if(!v)continue;
        const words=v.match(idxWordPattern);
        if(words)for(const word of words)this.words.add(word,i);
        if(this.numbers&&v.length>=3){
          this.addDigits(v,i,j===this.phoneColumn);
          if(v!==raw&&typeof raw==='string')this.addDigits(raw,i,j===this.phoneColumn);
        }
      }
    }
  }
  async store(out){
    const desc={start:this.start,n:this.n,parts:{}};
    for(const [tag,g] of this.groups){
      const part=await g.store(out,this.n);
      if(part)desc.parts[tag]=part;
    }
    if(this.links)desc.links=await this.links.store(out);
    return desc;
  }
}
function checkBuild(job){
  if(job.cancelled)throw Error('!בניית האינדקס בוטלה.');
}
async function buildPersistent(msg){
  const t=collections[msg.s],job=writingIndex={cancelled:false,ack:null};
  let total=0,segment,stamp=0;
  const begin=performance.now();
  const out={size:0,lex:[],shared:new Map(),async write(data){
    checkBuild(job);this.size+=data.byteLength;
    await new Promise(resolve=>{
      job.ack=resolve;
      postMessage({tag:'indexBytes',data},[data.buffer]);
    });
    checkBuild(job);
  }};
  function report(force=false){
    const now=performance.now();
    if(force||now-stamp>180){
      stamp=now;
      postMessage({tag:'indexProgress',s:msg.s,total,size:out.size,seconds:(now-begin)/1000});
    }
  }
  try{
    if(!t?.file)problem('תחילה יש לטעון קובץ נתונים.');
    const identity=await indexIdentity(t);
    const ids=[...new Set(idxFields.map(k=>msg.mapping[k]).filter(x=>Number.isInteger(x)&&x>=0&&x<t.cols.length))];
    const relations=msg.relations===false?null:linkMapping(msg.mapping);
    const linksOnly=!!msg.linksOnly&&!!relations;
    const meta={version:2,identity,total:0,segments:[],keys:[],numeric:!!msg.numeric&&!linksOnly,ids:linksOnly?[]:ids,lex:out.lex,relations,linksOnly,phoneColumn:msg.mapping.phone??null};
    await out.write(idxEncoder.encode(indexMagic));
    let last=0;
    const raw={qs:{},custom:[],building:true};
    for await(const {data,pos} of searchBlocks(t,null,raw,{},true)){
      checkBuild(job);
      if(!data||pos!==total)problem('הקריאה נקטעה לפני סיום הטבלה.');
      if(!segment)segment=new IndexSegment(pos,meta.ids,meta.numeric,relations,linksOnly,meta.phoneColumn);
      segment.append(data,t.cols.length);total+=data.length;
      if(segment.n>=524288||segment.memory+(segment.links?.total||0)*8>121*1048576){
        meta.segments.push(await segment.store(out));segment=null;
      }
      if(performance.now()-last>75){report();await waitTick();last=performance.now()}
    }
    if(segment)meta.segments.push(await segment.store(out));
    if(t.count!=null&&total!==t.count||await indexIdentity(t)!==identity)problem('הקובץ השתנה במהלך ההכנה. פתחו אותו מחדש.');
    meta.total=total;
    if(t.keys)for(const [pos,id] of t.keys)if(pos%batchSize===0&&pos<total)meta.keys.push([pos,String(id)]);
    const doc=idxEncoder.encode(JSON.stringify(meta)),tail=new Uint8Array(16);
    const dv=new DataView(tail.buffer);dv.setUint32(0,doc.length,true);dv.setUint32(4,indexCheck(doc),true);
    tail.set(idxEncoder.encode(indexMagic),8);
    await out.write(doc);await out.write(tail);
    report(true);
    postMessage({tag:'indexBuilt',s:msg.s,total,size:out.size});
  }catch(e){
    postMessage({tag:'indexStopped',text:reason(e),cancelled:job.cancelled});
  }finally{writingIndex=null}
}

// Only directories and postings needed by the current query are read. CRCs detect
// truncated or damaged companion files; source metadata and sampled bytes prevent
// accidentally joining an index to a different edition of the source.
function indexSlice(file,start,n){
  checkIndex(Number.isSafeInteger(start)&&Number.isSafeInteger(n)&&n>=0&&start>=0&&start+n<=file.size);
  const b=readBytes(file,start,start+n);checkIndex(b.byteLength===n);return b;
}
function readIndex(file){
  checkIndex(file.size>=24);
  const tail=indexSlice(file,file.size-16,16),dv=new DataView(tail.buffer);
  checkIndex(idxDecoder.decode(tail.subarray(8))===indexMagic&&idxDecoder.decode(indexSlice(file,0,8))===indexMagic);
  const n=dv.getUint32(0,true),end=file.size-16-n;
  checkIndex(n>0&&n<128*1048576);
  const doc=indexSlice(file,end,n);
  checkIndex(indexCheck(doc)===dv.getUint32(4,true));
  const meta=JSON.parse(idxDecoder.decode(doc));
  checkIndex((meta.version===idxVersion||meta.version===2)&&Array.isArray(meta.segments)&&Array.isArray(meta.ids)&&Array.isArray(meta.keys));
  const blocks=[];
  if(meta.version===2){
    checkIndex(Array.isArray(meta.lex));
    for(const lex of meta.lex){
      checkIndex(Number.isSafeInteger(lex.len)&&lex.len>0&&lex.info==null);
      blocks.push(lex);
    }
  }
  let pos=0,at=8;
  for(const seg of meta.segments){
    checkIndex(seg.start===pos&&Number.isSafeInteger(seg.n)&&seg.n>0&&seg.n<=524288);
    pos+=seg.n;
    for(const p of Object.values(seg.parts)){
      checkIndex(Number.isInteger(p.size)&&p.size>0&&Number.isInteger(p.info)&&p.info>0&&(meta.version===2?Number.isInteger(p.plain)&&p.plain>=p.size&&p.plain<=536870912&&p.len<=p.plain:p.len>=p.size));
      if(meta.version===2)checkIndex(Number.isInteger(p.lex)&&!!meta.lex[p.lex]);
      else checkIndex(p.lex==null&&p.info>p.size*8);
      blocks.push(p);
    }
    if(seg.links){
      checkIndex(meta.version===2&&meta.relations&&Number.isInteger(seg.links.info)&&seg.links.info>0);
      blocks.push(seg.links);
    }
  }
  for(const part of blocks.sort((a,b)=>a.at-b.at)){
    checkIndex(part.at===at&&Number.isSafeInteger(part.len)&&part.len>0);
    at+=part.len+(part.info||0);
  }
  checkIndex(at===end&&pos===meta.total);
  return meta;
}
function describeIndex({file,meta,automatic,persistent,profile}){
  let relationsSize=0,numericSize=0;
  for(const segment of meta.segments){
    const numeric=segment.parts[-2],links=segment.links;
    if(links)relationsSize+=links.info+links.len;
    if(numeric)numericSize+=numeric.info+numeric.len;
  }
  return {size:file.size,name:file.name,numeric:meta.numeric,relations:meta.relations,automatic,persistent,profile,ids:meta.ids,phoneColumn:meta.phoneColumn,
    linksOnly:meta.linksOnly,version:meta.version,relationsSize,numericSize};
}
async function attachIndex(file,only=-1,extra={},identities=null){
  file=asFile(file);
  const meta=readIndex(file);
  for(let i=0;i<collections.length;i++){
    if(only>=0&&i!==only)continue;
    const t=collections[i];
    if(!t.file||t.count!=null&&t.count!==meta.total)continue;
    if(identities&&t.indexFile&&extra.automatic)continue;
    let identity=identities?.get(t);
    if(!identity){
      identity=await indexIdentity(t);
      identities?.set(t,identity);
    }
    if(identity!==meta.identity)continue;
    const keys=new Map();
    for(const [pos,k] of meta.keys){
      checkIndex(Number.isSafeInteger(pos)&&pos>=0&&pos<meta.total&&/^-?\d{1,20}$/.test(k));
      keys.set(pos,Number.isSafeInteger(+k)?+k:BigInt(k));
    }
    if(t.keys)for(const [pos,key] of keys)t.keys.set(pos,key);
    t.indexFile={file,meta,cache:new Map(),used:0,...extra};
    await learnCount(i,meta.total);
    resultCache.clear();
    return {s:i,count:meta.total,accelerated:describeIndex(t.indexFile)};
  }
  problem('האינדקס אינו תואם לטבלה או לגרסת הקובץ. בחרו את המאגר המקורי או בנו אינדקס חדש.');
}
function indexDirectory(idx,part){
  if(idx.cache.has(part)){
    const ref=idx.cache.get(part);
    idx.cache.delete(part);idx.cache.set(part,ref);
    return ref;
  }
  if(part.lex!=null)return keepDirectory(idx,part,loadCompactDirectory(idx,part));
  const b=indexSlice(idx.file,part.at,part.info);
  checkIndex(indexCheck(b)===part.crc);
  const count=part.size;
  const offsets=new Uint32Array(b.buffer,0,count+1),checks=new Uint32Array(b.buffer,4*(count+1),count);
  const names=JSON.parse(idxDecoder.decode(b.subarray((count*2+1)*4)));
  checkIndex(Array.isArray(names)&&names.length===count&&offsets[0]===0&&offsets[count]===part.len);
  const weight=b.length*2+count*40,ref={names,offsets,checks,weight};
  return keepDirectory(idx,part,ref);
}
function keepDirectory(idx,part,ref){
  const {weight}=ref;
  const budget=(navigator.deviceMemory>=8?144:72)*1048576;
  while(idx.used+weight>budget&&idx.cache.size){
    const oldest=idx.cache.keys().next().value;
    idx.used-=idx.cache.get(oldest).weight;idx.cache.delete(oldest);
  }
  if(weight<budget){idx.cache.set(part,ref);idx.used+=weight}
  return ref;
}
function includeList(bytes,mask,rows){
  const tag=bytes[0];
  if(tag>=3)return includeCompact(bytes,mask,rows);
  if(tag===2){mask.fill(-1);return}
  if(tag===1){
    checkIndex(bytes.length===1+Math.ceil(rows/8));
    const view=new Uint8Array(mask.buffer);
    for(let j=1;j<bytes.length;j++)view[j-1]|=bytes[j];
    return;
  }
  checkIndex(tag===0);
  let row=0;
  for(let i=1;i<bytes.length;){
    let code=bytes[i++];
    if(code&128){
      checkIndex(i<bytes.length);
      const d=bytes[i++];
      code=(code&127)|((d&127)<<7);
      if(d&128){checkIndex(i<bytes.length);code|=bytes[i++]<<14}
    }
    row+=code;checkIndex(row<rows);mask[row>>>5]|=1<<(row&31);
  }
}
function matchingTerms(cond,names){
  cond.cache??=new WeakMap();
  let selected=cond.cache.get(names);
  if(!selected){
    selected=[];
    for(let i=0;i<names.length;i++)if(cond.match(names[i]))selected.push(i);
    cond.cache.set(names,selected);
  }
  return selected;
}
function readMatching(idx,seg,cond){
  const part=seg.parts[cond.group];
  if(!part)return null;
  const dir=indexDirectory(idx,part),{names,offsets,checks}=dir;
  const selected=matchingTerms(cond,names);
  if(!selected.length)return null;
  const mask=new Uint32Array(Math.ceil(seg.n/32));
  if(cond.group>=0&&selected.length===names.length){mask.fill(-1);return mask}
  if(part.lex!=null)return readCompactTerms(idx,seg,part,dir,selected,mask);
  const base=part.at+part.info;
  let j=0;
  while(j<selected.length){
    const first=offsets[selected[j]];
    let last=j;
    while(last+1<selected.length&&offsets[selected[last+1]]-offsets[selected[last]+1]<32768&&offsets[selected[last+1]+1]-first<=4194304)last++;
    const bytes=indexSlice(idx.file,base+first,offsets[selected[last]+1]-first);
    for(;j<=last;j++){
      const id=selected[j],chunk=bytes.subarray(offsets[id]-first,offsets[id+1]-first);
      checkIndex(chunk.length&&indexCheck(chunk)===checks[id]);
      includeList(chunk,mask,seg.n);
    }
  }
  return mask;
}
function persistentPlan(t,msg,m){
  if(!t.indexFile||t.indexFile.meta.linksOnly||msg.link||msg.onlyFav||msg.building)return null;
  const {meta}=t.indexFile;
  const required=[],tests=[],seen=new Set();
  const fragments=(q,telephone=false)=>{
    const words=q.match(idxWordPattern)||[];
    for(const w of words)if(!seen.has(w)){
      seen.add(w);required.push({group:-1,match:key=>key.includes(w)});
    }
    const mapped=!telephone||m.phone==null||!('phoneColumn' in meta)||meta.phoneColumn===m.phone;
    const runs=telephone?[phone(q).replace(/^0/,'')]:q.split(/[^0-9 -]+/).map(digits);
    if(meta.numeric&&mapped)for(const d of runs)for(let j=0;j+3<=d.length&&seen.size<40;j++){
      const tri=+d.slice(j,j+3);
      if(!seen.has(tri)){seen.add(tri);required.push({group:-2,match:key=>key===tri})}
    }
    return words.length===1&&words[0]===q;
  };
  for(const [k,raw] of Object.entries(msg.qs)){
    const q=norm(raw);if(!q)continue;
    if(k==='all'){
      for(const w of splitWords(raw)){
        const numeric=/^\+?[0-9-]{5,}$/.test(w);
        if(!fragments(w,numeric))tests.push({verify:true});
      }
      continue;
    }
    const id=m[k];
    const simple=!['age','phone','number','booth','house'].includes(k)&&!(k==='person'&&(m.first!=null||m.last!=null));
    const regularHouse=k==='house'&&m.parity==null&&m.min==null&&m.max==null;
    if(meta.ids.includes(id)&&(simple||regularHouse||k==='booth')&&!'null'.includes(q)){
      const pred=simple?(msg.exact?x=>x===q:x=>x.includes(q)):x=>{
        const row=[];row[id]=x;
        if(regularHouse)return matchHouse(row,m,q);
        if(/^\d+$/.test(q)&&/^[\d\s-]+$/.test(x))return digits(x).replace(/^0+(?=\d)/,'')===q.replace(/^0+(?=\d)/,'');
        return x===q;
      };
      tests.push({group:id,match:pred,backup:simple?q:null});
    }else{
      tests.push({verify:true});
      if(simple)fragments(q);
      else if(k==='phone'&&phone(q))fragments(digits(q),true);
      else if(k==='number'||k==='booth')fragments(q.replace(/^0+/,''));
    }
  }
  for(const c of msg.custom){
    const q=norm(c.v);
    if(meta.ids.includes(c.index)){
      tests.push({group:c.index,match:x=>c.op==='blank'?!x:c.op==='exclude'?!x.includes(q):c.op==='equal'?x===q:c.op==='prefix'?x.startsWith(q):x.includes(q)});
    }else{
      tests.push({verify:true});if(c.op!=='blank'&&c.op!=='exclude')fragments(q);
    }
  }
  if(!required.length&&!tests.some(x=>!x.verify))return null;
  return {required,tests};
}
function intersectBatch(idx,segments,plan){
  const states=segments.map(seg=>({seg,verify:false,mask:null,none:false}));
  function filter(items,q){
    if(!items.length)return;
    primeTerms(idx,items.map(state=>state.seg),q);
    for(const state of items){
      const next=readMatching(idx,state.seg,q);
      if(!next){state.none=true;continue}
      if(!state.mask){state.mask=next;continue}
      const mask=state.mask;
      let any=0;
      for(let i=0;i<mask.length;i++)any|=mask[i]&=next[i];
      if(!any)state.none=true;
    }
  }
  for(const q of plan.required)filter(states.filter(s=>!s.none),q);
  for(const q of plan.tests){
    const available=[],fallback=[];
    for(const s of states){
      if(s.none)continue;
      if(q.verify){s.verify=true;continue}
      if(s.seg.parts[q.group])available.push(s);
      else{s.verify=true;fallback.push(s)}
    }
    filter(available,q);
    if(q.backup&&fallback.length)for(const w of q.backup.match(idxWordPattern)||[]){
      filter(fallback.filter(s=>!s.none),{group:-1,match:key=>key.includes(w)});
    }
  }
  return states;
}
// A portable range request can carry multiple disjoint blocks. Collect the
// lead predicate first, and only fetch other predicates for surviving segments.
// Small batches leave the worker available for cancellation and streaming rows.
function primeTerms(idx,segments,cond){
  idx.readAhead=null;
  if(!idx.file.localBase||!cond||cond.verify||idx.meta.version!==2)return;
  const dirs=new Map(),jobs=[],parts=[],pages=new Map();
  let bytes=0;
  function add(store,at,n){
    if(store.has(at)||bytes+n>2097152)return;
    store.set(at,null);bytes+=n;
    jobs.push({at,n,apply:data=>store.set(at,data)});
  }
  for(const seg of segments){
    const part=seg.parts[cond.group];
    if(!part||part.lex==null)continue;
    parts.push(part);
    if(idx.cache.has(part))continue;
    const lex=idx.meta.lex[part.lex];
    if(!idx.lex?.has(lex))add(dirs,lex.at,lex.len);
    add(dirs,part.at,part.info);
  }
  gatherRanges(idx.file,jobs);
  jobs.length=0;
  for(const part of parts){
    let dir=idx.cache.get(part);
    if(!dir){
      if(!dirs.has(part.at))continue;
      dir=keepDirectory(idx,part,loadCompactDirectory(idx,part,dirs));
    }
    const {names,offsets,physical}=dir;
    const selected=matchingTerms(cond,names);
    if(cond.group>=0&&selected.length===names.length)continue;
    let prev=-1;
    for(const id of selected){
      const last=Math.floor((offsets[id+1]-1)/listPageSize);
      for(let j=Math.max(prev+1,Math.floor(offsets[id]/listPageSize));j<=last;j++){
        const at=part.at+part.info+physical[j];
        if(!idx.pages?.has(at))add(pages,at,physical[j+1]-physical[j]);
      }
      prev=last;
    }
  }
  gatherRanges(idx.file,jobs);
  idx.readAhead=pages;
}
async function* indexedBlocks(t,plan){
  const idx=t.indexFile;
  const segments=idx.meta.segments;
  let until=0,batch,base;
  try{
    for(let k=0;k<segments.length;k++){
      if(k===until){
        base=k;
        until=Math.min(segments.length,k+(k?12:1));
        batch=intersectBatch(idx,segments.slice(k,until),plan);
      }
      const {seg,mask,verify,none}=batch[k-base];
      if(none){yield {pos:seg.start,length:seg.n,data:null,via:'diskIndex'};continue}
      // Offsets in a hit block are unsigned 16-bit values. Group exact
      // matches in larger blocks, keeping verification reads at SQLite page scale.
      const stride=verify?batchSize:8192;
      for(let from=0;from<seg.n;from+=stride){
        const pos=seg.start+from,length=Math.min(stride,seg.n-from);
        const chosen=[];
        if(mask){
          for(let w=0;w*32<length;w++){
            let bits=mask[(from>>>5)+w];
            while(bits){
              const bit=w*32+31-Math.clz32(bits&-bits);
              if(bit<length)chosen.push(bit);
              bits&=bits-1;
            }
          }
        }else for(let i=0;i<length;i++)chosen.push(i);
        if(!verify||!chosen.length){
          yield {pos,length,chosen,data:null,via:'diskIndex'};continue;
        }
        const start=chosen[0],n=chosen[chosen.length-1]-start+1;
        const all=await portion(t,pos+start,n),data=[];
        for(const i of chosen)data[i]=all[i-start];
        yield {pos,length,data,via:'diskCheck'};
      }
    }
  }finally{idx.readAhead=null}
}
