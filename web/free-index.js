// Free search uses complete whitespace-delimited tokens. Plain numeric cells
// are kept by column; indexing every overlapping triple is expensive and can
// require checking most rows again for a short search.
const numericCell=/^[0-9+./:() -]{1,32}$/;
function addFreeText(segment,row,i,column,text){
  const m=segment.mapping;
  if(column===m.number&&/^\d{1,9}$/.test(text))return; // sorted identity pages
  if(segment.routes?.get(column)?.last===i)return;
  if(column===m.phone){
    const normalized=phone(value(row,m,'phone'));
    if(normalized){
      if(normalized===text&&!segment.fields[column]&&numericCell.test(text)){
        addDigitsColumn(segment,'both',text,i);return;
      }
      addDigitsColumn(segment,'phone',normalized,i);
    }
  }
  if(segment.fields[column])return;
  if(numericCell.test(text)||text.length<=128&&/^[a-z0-9_+;.,|:/() -]+$/.test(text)&&/\d{5}/.test(text)){
    addDigitsColumn(segment,column,text,i);return;
  }
  // A single full-name field is already tokenized for name lookups.
  if(column===m.person&&hasCellValue(value(row,m,'person')))return;
  for(const word of text.split(' '))if(word)segment.words.add(word,i);
}
function addDigitsColumn(segment,column,text,row){
  let c=segment.digits.get(column);
  if(!c)segment.digits.set(column,c={column,values:[],width:0});
  c.values[row]=text;
  if(text.length>c.width)c.width=text.length;
  segment.memory+=16+text.length*2;
}
async function storeDigitColumns(segment,out){
  const list=[];
  for(const {column,values,width} of segment.digits.values()){
    // Transpose before compression: repeated country codes, year digits and
    // runs of consecutive row numbers stay next to one another on disk.
    const n=segment.n;
    let raw;
    if(width<=128){
      raw=new Uint8Array(width*n);
      for(let row=0;row<values.length;row++){
        const s=values[row];if(!s)continue;
        for(let j=0;j<s.length;j++)raw[j*n+row]=s.charCodeAt(j);
      }
    }else raw=idxEncoder.encode(JSON.stringify(values));
    const [data]=compactBytes(raw);
    const part={at:out.size,len:data.length,plain:raw.length,width,column,crc:indexCheck(data)};
    if(width<=128){
      const present=new Uint8Array(128);
      for(let i=0;i<raw.length;i++)present[raw[i]]=1;
      part.chars='';
      for(let i=1;i<present.length;i++)if(present[i])part.chars+=String.fromCharCode(i);
    }
    list.push(part);
    await out.write(data);
  }
  return list;
}
// Separate bounded, non-evicting prefix for substring scans. A sequential
// walk over a table larger than the LRU used to flush every useful entry.
// Count one byte per ASCII character and the actual typed-array allocation.
function numericCache(idx,part,ref){
  if(!idx.resident)return keepDirectory(idx,part,ref);
  if(idx.room>=ref.weight&&!idx.resident.has(part)){
    idx.resident.set(part,ref);idx.room-=ref.weight;
  }
  return ref;
}
function cachedNumber(idx,key){
  return idx.resident?.get(key)||idx.cache.get(key);
}
// Use an optional WebAssembly SIMD loop for the large, frequently searched
// ASCII columns. Keep one representation per column, including row remapping.
let vectorModule,numericKernel;
function newVectorKernel(){
  if(!vectorModule)vectorModule=new WebAssembly.Module(Uint8Array.from(atob(DIGITSB64),c=>c.charCodeAt(0)));
  return new WebAssembly.Instance(vectorModule).exports;
}
function asciiColumn(buf,width,positions,planes=false){
  const extra=positions?.byteLength||0;
  if(buf.length>=262144&&typeof DIGITSB64==='string'&&vectorModule!==null){
    try{
      // Retaining a WebAssembly.Memory per numeric column can exhaust
      // the address space before the SQLite reader can open. Keep plain
      // bytes in the column cache and share one workspace per worker.
      const {memory,match,planes:scanPlanes}=numericKernel??=newVectorKernel();
      const size=buf.length,out=(size+287)&~3,n=Math.ceil(size/width/32);
      const pages=Math.ceil((out+4*n)/65536);
      if(pages>memory.buffer.byteLength/65536)memory.grow(pages-memory.buffer.byteLength/65536);
      return {weight:size+extra,scan(q,mask){
        if(!q.length||q.length>(planes?width:width-1))return;
        const pattern=new Uint8Array(memory.buffer,0,128),bits=new Uint32Array(memory.buffer,out,n);
        const data=new Uint8Array(memory.buffer,128,out-128);
        data.set(buf);data.fill(0,size);
        for(let i=0;i<q.length;i++)pattern[i]=q.charCodeAt(i);
        if(planes){
          const rows=size/width;
          scanPlanes(rows,width,q.length,out);
          if(rows&31)bits[n-1]&=0xffffffff>>>(32-(rows&31));
        }else{
          bits.fill(0);
          match(size,width,q.length,out);
        }
        if(!positions){
          for(let w=0;w<n;w++)mask[w]|=bits[w];
        }else{
          for(let w=0;w<n;w++)for(let b=bits[w];b;b&=b-1){
            const i=positions[w*32+31-Math.clz32(b&-b)];
            mask[i>>>5]|=1<<(i&31);
          }
        }
      }};
    }catch{vectorModule=null}
  }
  if(!planes)return {text:idxDecoder.decode(buf),width,positions,weight:buf.length+extra};
}
function digitColumn(idx,seg,part,bytes){
  checkIndex(indexCheck(bytes)===part.crc);
  return decodedColumn(idx,seg,part,part.len===part.plain?bytes:unpackBytes(bytes,part.plain));
}
function decodedColumn(idx,seg,part,raw){
  let ref;
  if(part.width<=32||part.chars!=null){
    checkIndex(part.width<=128&&raw.length===seg.n*part.width);
    const width=part.width+1;
    let count=0;
    for(let i=0;i<seg.n;i++)if(raw[i])count++;
    const rows=count*(width+4)<seg.n*width?new Uint32Array(count):null;
    if(!rows){
      ref=asciiColumn(raw,part.width,null,true);
      if(ref)return numericCache(idx,part,ref);
    }
    const buf=new Uint8Array((rows?count:seg.n)*width);
    for(let i=0,k=0;i<seg.n;i++){
      if(!raw[i])continue;
      const dest=(rows?k:i)*width;
      if(rows)rows[k++]=i;
      for(let j=0;j<part.width;j++)buf[dest+j]=raw[j*seg.n+i];
    }
    ref=asciiColumn(buf,width,rows);
  }else{
    const rows=JSON.parse(idxDecoder.decode(raw));
    checkIndex(Array.isArray(rows)&&rows.length<=seg.n);
    ref={rows,weight:raw.length*2+rows.length*8};
  }
  return numericCache(idx,part,ref);
}
function addColumnMatches(ref,q,mask){
  if(ref.scan)return ref.scan(q,mask);
  if(ref.rows){
    ref.rows.forEach((v,i)=>{if(v?.includes(q))mask[i>>>5]|=1<<(i&31)});
    return;
  }
  const {text,width}=ref;
  for(let p=text.indexOf(q);p>=0;){
    const k=Math.floor(p/width),i=ref.positions?ref.positions[k]:k;
    mask[i>>>5]|=1<<(i&31);
    p=text.indexOf(q,(k+1)*width);
  }
}
function decodeNumbers(part,bytes,emit){
  checkIndex(indexCheck(bytes)===part.crc);
  if(!part.count)return new Float64Array(bytes.buffer);
  const raw=part.plain===part.len?bytes:unpackBytes(bytes,part.plain);
  const values=emit?null:new Float64Array(part.count);
  if(part.delta){
    const r={p:0};
    let key=0,row=0;
    for(let i=0;i<part.count;i++){
      key+=getV(raw,r);
      const d=getV(raw,r);
      row+=(d>>>1)^-(d&1);
      checkIndex(key>=10&&key<2000000000&&row>=0&&row<idStride);
      if(emit)emit(key,row);
      else values[i]=key*idStride+row;
    }
    checkIndex(r.p===raw.length);
    return values;
  }
  const codes=unpackVector(raw,part.count*2);
  for(let j=0;j<part.count;j++){
    const row=codes[part.count+j],key=codes[j];
    checkIndex(key>=10&&key<2000000000&&row<idStride);
    if(emit)emit(key,row);
    else values[j]=key*idStride+row;
  }
  return values;
}
// Sorted pages also support substring search. Decode frequently searched
// columns to fixed-pitch ASCII once and use SIMD or String.indexOf.
// The NUL separator prevents hits spanning two different records.
let decimalPairs;
function numericText(idx,seg,group,jobs,add){
  const parts=group.numbers;
  const cached=cachedNumber(idx,parts);
  if(cached){add(cached);return}
  const prefix=group.prefix||'',width=prefix.length+String(parts.at(-1).max).length;
  const count=parts.reduce((n,p)=>n+p.count,0);
  checkIndex(width>=2&&width<=18&&count<=seg.n);
  const positions=count*(width+4)<seg.n*width?new Uint32Array(count):null;
  const buf=new Uint8Array((positions?count:seg.n)*width);
  decimalPairs??=Uint16Array.from({length:100},(_,i)=>((48+Math.floor(i/10))<<8)|(48+i%10));
  let remaining=parts.length,k=0;
  function write(code,row){
    checkIndex(row<seg.n);
    const dest=positions?k:row;
    if(positions)positions[k++]=row;
    let at=(dest+1)*width-1;
    while(code>=100){
      const pair=decimalPairs[code%100];
      buf[--at]=pair&255;buf[--at]=pair>>>8;code=(code/100)|0;
    }
    if(code>1)buf[--at]=48+code%10;
    checkIndex(at>=dest*width+prefix.length);
    for(let j=prefix.length-1;j>=0;j--)buf[--at]=prefix.charCodeAt(j);
  }
  function accept(values){
    // A cold substring scan streams pairs into the final buffer. Only
    // cached pages and legacy indexes already have packed Float64 values.
    if(values)for(let i=0;i<values.length;i++){
      const v=values[i],key=Math.floor(v/idStride);
      write(key,v-key*idStride);
    }
    if(!--remaining)add(numericCache(idx,parts,asciiColumn(buf,width,positions)));
  }
  for(const part of parts){
    if(idx.cache.has(part))accept(idx.cache.get(part).values);
    else jobs.push({at:part.at,n:part.len,view:!!part.count,apply:b=>accept(decodeNumbers(part,b,write))});
  }
}
// A long numeric substring corresponds to a small union of intervals in
// the existing sorted ID pages. Enumerate only the possible leading digits.
// The sentinel digit is never included in the pattern, even for leading zeros.
function substringRanges(q,width){
  const ranges=[];
  for(let len=q.length;len<=width;len++){
    for(let left=0;left<=len-q.length;left++){
      const count=10**left,scale=10**(len-left-q.length);
      for(let i=0;i<count;i++){
        const start=10**len+(i*10**q.length+Number(q))*scale;
        ranges.push([start,start+scale-1]);
      }
    }
  }
  return ranges.sort((a,b)=>a[0]-b[0]);
}
function freeNumbers(idx,states,q,masks,stale){
  const jobs=[],decode=[];
  let remaining=8*1048576;
  for(const state of states){
    const {seg}=state,mask=masks.get(state);
    for(const part of seg.digits){
      if(q.field!=null&&part.column!==q.field)continue;
      let terms;
      if(q.phoneOnly){
        if(part.column!=='both'&&part.column!=='phone')continue;
        const verify=part.column==='phone'&&(q.checkPhone??verifyPhone(idx.meta,seg));
        terms=[verify?q.alias.replace(/^0+(?=\d)/,''):q.alias];
      }else terms=part.column==='both'&&q.alias!==q.raw?[q.raw,q.alias]:[part.column==='phone'?q.alias:q.raw];
      const valid=terms.filter(term=>term&&term.length<=part.width&&
        (!part.chars||[...term].every(c=>part.chars.includes(c))));
      if(!valid.length)continue;
      const add=ref=>{
        const hide=q.hidden?.skip.has(part.column);
        const dest=!hide?mask:q.hidden.blocked?new Uint32Array(mask.length):
          (q.hidden.address??=new Uint32Array(mask.length));
        for(const term of valid)addColumnMatches(ref,term,dest);
        if(hide&&q.hidden.blocked)mergeVisible(mask,dest,state.seg,q.hidden.blocked);
      };
      const cached=cachedNumber(idx,part);
      if(cached)add(cached);
      else if(stale&&typeof DecompressionStream==='function'&&part.plain>=262144&&
        part.plain<=remaining&&part.plain>part.len&&(part.width<=32||part.chars!=null)){
        remaining-=part.plain;
        jobs.push({at:part.at,n:part.len,apply:b=>{
          checkIndex(indexCheck(b)===part.crc);
          decode.push(async()=>{
            const raw=await inflateKeys(b,part.plain);
            if(!stale())add(decodedColumn(idx,seg,part,raw));
          });
        }});
      }else jobs.push({at:part.at,n:part.len,apply:b=>add(digitColumn(idx,seg,part,b))});
    }
    if(!q.raw||q.field!=null)continue;
    for(const group of [seg,...seg.routes||[]]){
      const prefix=group.prefix||'';
      if(!group.numbers?.length||q.raw.length>9+prefix.length||
        ![...q.raw].every(c=>'0123456789'.includes(c)||prefix.includes(c)))continue;
      const digitsOnly=/^\d+$/.test(q.raw),maxWidth=String(group.numbers.at(-1).max).length-1;
      if(digitsOnly&&q.raw.length>maxWidth)continue;
      const cached=cachedNumber(idx,group.numbers);
      // If the possible prefixes cover most of the sorted pages, decode
      // once into the worker cache instead of doing the same work twice.
      if(!cached&&digitsOnly&&maxWidth-q.raw.length<=3&&
         (maxWidth===q.raw.length||10**(maxWidth-q.raw.length)<group.numbers.length)){
        q.ranges??=new Map();
        if(!q.ranges.has(maxWidth))q.ranges.set(maxWidth,substringRanges(q.raw,maxWidth));
        lookupNumbers(idx,[{seg,pages:group.numbers,mask}],q.ranges.get(maxWidth));
        continue;
      }
      numericText(idx,seg,group,jobs,ref=>addColumnMatches(ref,q.raw,mask));
    }
    if(jobs.length>=128)gatherRanges(idx.file,jobs.splice(0));
  }
  gatherRanges(idx.file,jobs);
  if(decode.length)return Promise.all(decode.map(run=>run()));
}
function mergeVisible(mask,found,seg,blocked){
  // Segment boundaries normally align to full words. Manual imports may
  // have a shorter final block, so also handle non-aligned starts.
  const first=seg.start>>>5,shift=seg.start&31;
  for(let i=0;i<mask.length;i++){
    const hidden=shift?(blocked[first+i]>>>shift)|(blocked[first+i+1]<<(32-shift)):blocked[first+i];
    mask[i]|=found[i]&~hidden;
  }
}
function wordMaskKey(q){
  if(q.nameTerm)return 'name:'+JSON.stringify([q.nameTerm,q.groups])+':';
  return q.raw&&q.field==null?(q.hidden?'home:':'word:')+JSON.stringify([q.raw,q.alias])+':':null;
}
function freeMatches(idx,states,q){
  const masks=new Map(states.map(s=>[s,new Uint32Array(Math.ceil(s.seg.n/32))]));
  // A search such as "first last" can reuse the complete mask for "first".
  // The intersection mutates its inputs, so return copies on cache hits.
  const key=wordMaskKey(q);
  const prepared=states.length===1&&q.prepared?.seg===states[0].seg;
  if(key&&!prepared){
    states=states.filter(state=>{
      const entry=idx.cache.get(key+state.seg.start);
      if(!entry||entry.scope!==q.hidden?.blocked)return true;
      masks.set(state,entry.mask.slice());
      return false;
    });
    if(!states.length)return masks;
  }
  if(prepared){
    // Worker dictionaries cover text. Numeric terms must still include
    // column scans and ID pages before their masks can enter the cache.
    masks.set(states[0],q.prepared.mask);
    if(q.prepared.complete)return masks;
  }else{
    const groups=q.groups||[-1,-3,...idx.meta.ids,...(idx.meta.home?homeKeys:[])];
    const segments=states.map(s=>s.seg);
    q.groups=groups;
    q.cache??=new WeakMap();
    primeTerms(idx,segments,q);
    for(const group of groups){
      for(const state of states){
        const found=readMatching(idx,state.seg,{group,match:q.match,cache:q.cache,chars:q.chars});
        if(!found)continue;
        if(q.field!=null)state.verify=true;
        const mask=masks.get(state);
        if(q.hidden?.skip.has(group))mergeVisible(mask,found,state.seg,q.hidden.blocked);
        else for(let i=0;i<mask.length;i++)mask[i]|=found[i];
      }
    }
  }
  if(q.parallel){
    for(const s of states){
      const mask=masks.get(s),extra=q.parallel.get(s.seg);
      if(extra)for(let i=0;i<mask.length;i++)mask[i]|=extra[i];
      else freeNumbers(idx,[s],q,masks);
    }
  }else if(q.alias||q.raw&&/^[a-z0-9_+;.,|:/() -]+$/.test(q.raw))freeNumbers(idx,states,q,masks);
  if(key)for(const state of states){
    const {seg}=state;
    const mask=masks.get(state).slice();
    keepDirectory(idx,key+seg.start,{weight:mask.byteLength+96,mask,scope:q.hidden?.blocked});
  }
  return masks;
}

// Prepare frequently used index columns one at a time during idle periods.
// Keep a global budget across databases, and leave room in each LRU for
// word dictionaries. No records or extra index files are written to disk.
let warmCycle=0,lastDigitRequest=-Infinity,warmPaused=false;
// Idle reads belong to the same lane as the subsequent word search. Never
// decode a large dictionary synchronously on the UI's SQLite reader.
async function warmDictionary(idx,lex,cycle){
  const size=lex.raw||lex.len;
  if(idx.keyBytes.has(lex)||size>idx.keyRoom||size>maxWordBytes)return;
  checkIndex(lex.at>=0&&lex.len>0&&lex.at+lex.len<=idx.file.size);
  const input=new Uint8Array(await idx.file.slice(lex.at,lex.at+lex.len).arrayBuffer());
  if(warmPaused||cycle!==warmCycle||idx.keyBytes.has(lex))return;
  const bytes=await dictionaryBytes(input,lex);
  if(warmPaused||cycle!==warmCycle||idx.keyBytes.has(lex)||size>idx.keyRoom)return;
  idx.keyBytes.set(lex,bytes);idx.keyRoom-=size;
}
function laneBudget(lanes){
  return (navigator.deviceMemory>=8?1152:navigator.deviceMemory>=4?416:128)*1048576/lanes;
}
function warmDigits(lanes=1,reserved=0){
  const cycle=++warmCycle,steps=[];
  const budget=laneBudget(lanes)-reserved;
  const sources=collections.map(t=>t.indexFile).filter(i=>i?.meta.compact&&i.file.localBase);
  const total=sources.reduce((sum,idx)=>sum+idx.meta.total,0);
  if(!total)return;
  for(const idx of sources)if(idx.keyRoom&&typeof DecompressionStream==='function'){
    const seen=new Set();
    for(const seg of idx.meta.segments)for(const part of Object.values(seg.parts)){
      const lex=idx.meta.lex[part.lex];
      if(seen.has(lex)||!directDictionary(part,lex))continue;
      seen.add(lex);
      steps.push(()=>warmDictionary(idx,lex,cycle));
    }
  }
  for(const idx of sources){
    idx.resident??=new Map();
    idx.room=Math.floor(budget*idx.meta.total/total);
    for(const [key,ref] of idx.resident){
      if(ref.weight>idx.room)idx.resident.delete(key);
      else idx.room-=ref.weight;
    }
    for(const seg of idx.meta.segments){
      const include=(size,key,work)=>{
        if(!cachedNumber(idx,key))steps.push(()=>{
          if(idx.room>=Math.min(size,1048576)&&!cachedNumber(idx,key))work();
        });
      };
      for(const part of seg.digits){
        if(part.width<=32||part.chars!=null)
          include((part.width+1)*seg.n,part,()=>digitColumn(idx,seg,part,indexSlice(idx.file,part.at,part.len)));
      }
      for(const group of [seg,...seg.routes||[]]){
        if(!group.numbers?.length)continue;
        include((10+(group.prefix?.length||0))*seg.n,group.numbers,()=>{
          const jobs=[];
          numericText(idx,seg,group,jobs,()=>{});
          gatherRanges(idx.file,jobs);
        });
      }
      if(idx.room<1024)break;
    }
  }
  let at=0;
  const next=async()=>{
    if(cycle!==warmCycle||at===steps.length)return;
    if(warmPaused||performance.now()-lastDigitRequest<100){setTimeout(next,100);return}
    if(!streaming&&!readingLinks&&!writingIndex){
      try{await steps[at++]()}catch{} // A foreground read will report corrupt pages.
    }
    setTimeout(next,streaming||readingLinks||writingIndex?200:4);
  };
  if(steps.length)setTimeout(next,8);
}
// Prefetch dictionaries and compressed postings in bounded batches between
// searches. Keep the decoded page cache separate and charge each lexicon once.
function warmWords(){
  const pool=prepareNumberPool();
  if(!pool)warmDigits();
  else pauseBackgroundReads(false);
  let budget=(navigator.deviceMemory>=8?24:8)*1048576;
  const jobs=[];
  for(const t of collections){
    const idx=t.indexFile;
    if(!idx?.meta.compact||!idx.file.localBase)continue;
    if(pool?.owners.has(idx.meta.segments[0])&&idx.meta.lex.some(lex=>(lex.raw||lex.len)>=262144))continue;
    budget-=idx.warmCost||0;
    if(idx.warmed)continue;
    const lexicons=new Set();
    for(const seg of idx.meta.segments){
      let bytes=0;
      for(const part of Object.values(seg.parts)){
        const lex=idx.meta.lex[part.lex];
        if(!lexicons.has(lex)){
          lexicons.add(lex);bytes+=lex.raw||lex.len;
        }
        bytes+=part.info+(part.len<=262144?part.len:0);
      }
      if(bytes>budget)break;
      budget-=bytes;
      idx.warmCost=(idx.warmCost||0)+bytes;
      jobs.push([t,idx,seg]);
    }
    idx.warmed=true;
  }
  let next=0;
  const tick=()=>{
    if(next>=jobs.length)return;
    if(streaming||readingLinks||writingIndex){setTimeout(tick,100);return}
    const [t,idx,seg]=jobs[next++];
    if(t.indexFile===idx&&collections.includes(t)){
      try{
        primeTerms(idx,[seg],{groups:[-1,-3,...idx.meta.ids,...(idx.meta.home?homeKeys:[])],warm:true});
        idx.warmPages??=new Map();
        for(const [at,page] of idx.readAhead||[])idx.warmPages.set(at,page);
      }catch{}finally{idx.readAhead=null}
    }
    setTimeout(tick,5);
  };
  if(jobs.length)setTimeout(tick,1);
}

async function storeIdentityPages(desc,values,out){
  const chunks=[];
  desc.numbers=[];
  let size=0;
  for(let i=0;i<values.length;i+=idPageSize){
    const count=Math.min(idPageSize,values.length-i),codes=new Uint32Array(count*2);
    for(let j=0;j<count;j++){
      codes[j]=Math.floor(values[i+j]/idStride);
      codes[count+j]=values[i+j]%idStride;
    }
    let raw=packVector(codes),[p]=compactBytes(raw),delta;
    // Compare after compression. Byte-aligned gaps expose repeated key
    // and row strides to DEFLATE while random positions favor bit packing.
    const gaps=new Uint8Array(count*8);
    let at=0,prev=0,row=0;
    for(let j=0;j<count;j++){
      at=putV(gaps,at,codes[j]-prev);
      const d=codes[count+j]-row;
      at=putV(gaps,at,(d<<1)^(d>>31));
      prev=codes[j];row=codes[count+j];
    }
    const candidate=gaps.subarray(0,at),[z]=compactBytes(candidate);
    if(z.length<p.length){raw=candidate;p=z;delta=1}
    desc.numbers.push({at:out.size+size,len:p.length,crc:indexCheck(p),count,plain:raw.length,delta,
      min:codes[0],max:codes[count-1]});
    chunks.push(p);size+=p.length;
  }
  if(size){
    const data=new Uint8Array(size);
    let p=0;
    for(const chunk of chunks){data.set(chunk,p);p+=chunk.length}
    await out.write(data);
  }
}
