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
function digitColumn(idx,seg,part,bytes){
  checkIndex(indexCheck(bytes)===part.crc);
  const raw=part.len===part.plain?bytes:unpackBytes(bytes,part.plain);
  let ref;
  if(part.width<=32||part.chars!=null){
    checkIndex(part.width<=128&&raw.length===seg.n*part.width);
    const width=part.width+1;
    let count=0;
    for(let i=0;i<seg.n;i++)if(raw[i])count++;
    const rows=count*(width+4)<seg.n*width?new Uint32Array(count):null;
    const buf=new Uint8Array((rows?count:seg.n)*width);
    for(let i=0,k=0;i<seg.n;i++){
      if(!raw[i])continue;
      const dest=(rows?k:i)*width;
      if(rows)rows[k++]=i;
      for(let j=0;j<part.width;j++)buf[dest+j]=raw[j*seg.n+i];
    }
    ref={text:idxDecoder.decode(buf),width,positions:rows,weight:buf.length+(rows?.byteLength||0)};
  }else{
    const rows=JSON.parse(idxDecoder.decode(raw));
    checkIndex(Array.isArray(rows)&&rows.length<=seg.n);
    ref={rows,weight:raw.length*2+rows.length*8};
  }
  return numericCache(idx,part,ref);
}
function addColumnMatches(ref,q,mask){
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
function decodeNumbers(part,bytes){
  checkIndex(indexCheck(bytes)===part.crc);
  if(!part.count)return new Float64Array(bytes.buffer);
  const raw=part.plain===part.len?bytes:unpackBytes(bytes,part.plain);
  const values=new Float64Array(part.count);
  if(part.delta){
    const r={p:0};
    let key=0,row=0;
    for(let i=0;i<part.count;i++){
      key+=getV(raw,r);
      const d=getV(raw,r);
      row+=(d>>>1)^-(d&1);
      checkIndex(key>=10&&key<2000000000&&row>=0&&row<idStride);
      values[i]=key*idStride+row;
    }
    checkIndex(r.p===raw.length);
    return values;
  }
  const codes=unpackVector(raw,part.count*2);
  for(let j=0;j<part.count;j++){
    const row=codes[part.count+j],key=codes[j];
    checkIndex(key>=10&&key<2000000000&&row<idStride);
    values[j]=key*idStride+row;
  }
  return values;
}
// Sorted pages are also the source for substring search. Decode into
// fixed-pitch ASCII once, and let the runtime scan it with String.indexOf.
// The NUL separator prevents hits spanning two different records.
function numericText(idx,seg,group,jobs,add){
  const parts=group.numbers;
  const cached=cachedNumber(idx,parts);
  if(cached){add(cached);return}
  const prefix=group.prefix||'',width=prefix.length+String(parts.at(-1).max).length;
  const count=parts.reduce((n,p)=>n+p.count,0);
  checkIndex(width>=2&&width<=18&&count<=seg.n);
  const positions=count*(width+4)<seg.n*width?new Uint32Array(count):null;
  const buf=new Uint8Array((positions?count:seg.n)*width);
  let remaining=parts.length,k=0;
  for(const part of parts){
    const accept=values=>{
      for(let i=0;i<values.length;i++){
        const v=values[i],row=v%idStride;
        checkIndex(row<seg.n);
        const dest=positions?k:row;
        if(positions)positions[k++]=row;
        let code=Math.floor(v/idStride),at=(dest+1)*width-1;
        while(code>1){buf[--at]=48+code%10;code=(code/10)|0}
        checkIndex(at>=dest*width+prefix.length);
        for(let j=prefix.length-1;j>=0;j--)buf[--at]=prefix.charCodeAt(j);
      }
      if(!--remaining)add(numericCache(idx,parts,{text:idxDecoder.decode(buf),width,positions,
        weight:buf.length+(positions?.byteLength||0)}));
    };
    if(idx.cache.has(part))accept(idx.cache.get(part).values);
    else jobs.push({at:part.at,n:part.len,apply:b=>accept(decodeNumbers(part,b))});
  }
}
function freeNumbers(idx,states,q,masks){
  const jobs=[];
  for(const state of states){
    const {seg}=state,mask=masks.get(state);
    for(const part of seg.digits){
      const terms=part.column==='both'&&q.alias!==q.raw?[q.raw,q.alias]:[part.column==='phone'?q.alias:q.raw];
      const valid=terms.filter(term=>term&&term.length<=part.width&&
        (!part.chars||[...term].every(c=>part.chars.includes(c))));
      if(!valid.length)continue;
      const add=ref=>{for(const term of valid)addColumnMatches(ref,term,mask)};
      const cached=cachedNumber(idx,part);
      if(cached)add(cached);
      else jobs.push({at:part.at,n:part.len,apply:b=>add(digitColumn(idx,seg,part,b))});
    }
    if(!q.raw)continue;
    for(const group of [seg,...seg.routes||[]]){
      const prefix=group.prefix||'';
      if(!group.numbers?.length||q.raw.length>9+prefix.length||
        ![...q.raw].every(c=>'0123456789'.includes(c)||prefix.includes(c)))continue;
      const digitsOnly=/^\d+$/.test(q.raw),maxWidth=String(group.numbers.at(-1).max).length-1;
      if(digitsOnly&&q.raw.length>maxWidth)continue;
      if(digitsOnly&&q.raw.length===maxWidth&&!cachedNumber(idx,group.numbers)){
        const key=Number('1'+q.raw),single={seg,pages:group.numbers};
        lookupNumbers(idx,[single],[[key,key]]);
        if(single.mask)for(let i=0;i<mask.length;i++)mask[i]|=single.mask[i];
        continue;
      }
      numericText(idx,seg,group,jobs,ref=>addColumnMatches(ref,q.raw,mask));
    }
    if(jobs.length>=128)gatherRanges(idx.file,jobs.splice(0));
  }
  gatherRanges(idx.file,jobs);
}
function freeMatches(idx,states,q){
  const masks=new Map(states.map(s=>[s,new Uint32Array(Math.ceil(s.seg.n/32))]));
  // A search such as "first last" can reuse the complete mask for "first".
  // The intersection mutates its inputs, so return copies on cache hits.
  const key=q.raw?'word:'+JSON.stringify([q.raw,q.alias]):null;
  if(key){
    states=states.filter(state=>{
      const entry=idx.cache.get(key+':'+state.seg.start);
      if(entry)masks.set(state,entry.mask.slice());
      return !entry;
    });
    if(!states.length)return masks;
  }
  const groups=q.groups||[-1,-3,...idx.meta.ids];
  const segments=states.map(s=>s.seg);
  q.groups=groups;
  q.cache??=new WeakMap();
  primeTerms(idx,segments,q);
  for(const group of groups){
    for(const state of states){
      const found=readMatching(idx,state.seg,{group,match:q.match,cache:q.cache,chars:q.chars});
      if(!found)continue;
      const mask=masks.get(state);
      for(let i=0;i<mask.length;i++)mask[i]|=found[i];
    }
  }
  if(q.alias||q.raw&&/^[a-z0-9_+;.,|:/() -]+$/.test(q.raw))freeNumbers(idx,states,q,masks);
  if(key)for(const state of states){
    const {seg}=state;
    const mask=masks.get(state).slice();
    keepDirectory(idx,key+':'+seg.start,{weight:mask.byteLength+96,mask});
  }
  return masks;
}

// Prepare frequently used index columns one at a time during idle periods.
// Keep a global budget across databases, and leave room in each LRU for
// word dictionaries. No records or extra index files are written to disk.
let warmCycle=0;
function warmDigits(){
  const cycle=++warmCycle,steps=[];
  const budget=(navigator.deviceMemory>=8?1152:navigator.deviceMemory>=4?416:128)*1048576;
  const sources=collections.map(t=>t.indexFile).filter(i=>i?.meta.compact&&i.file.localBase);
  const total=sources.reduce((sum,idx)=>sum+idx.meta.total,0);
  if(!total)return;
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
  const next=()=>{
    if(cycle!==warmCycle||at===steps.length)return;
    if(!streaming&&!readingLinks&&!writingIndex){
      try{steps[at++]()}catch{} // A foreground read will report corrupt pages.
    }
    setTimeout(next,streaming||readingLinks||writingIndex?200:4);
  };
  if(steps.length)setTimeout(next,8);
}
// Warm small dictionaries and postings after the first viewport.
function warmWords(){
  warmDigits();
  let budget=4*1048576;
  for(const t of collections){
    const idx=t.indexFile;
    if(!idx?.meta.compact||!idx.file.localBase||idx.warmed)continue;
    const segments=[];
    for(const seg of idx.meta.segments){
      let bytes=0;
      for(const part of Object.values(seg.parts)){
        const lex=idx.meta.lex[part.lex];
        bytes+=part.info+(lex.raw||lex.len)+(part.len<=65536?part.len:0);
      }
      if(bytes>budget||segments.length>=6)break;
      budget-=bytes;segments.push(seg);
    }
    if(!segments.length)continue;
    idx.warmed=true;
    try{
      primeTerms(idx,segments,{groups:[-1,-3,...idx.meta.ids],warm:true});
      idx.warmPages=idx.readAhead;
    }catch{}finally{idx.readAhead=null}
  }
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
