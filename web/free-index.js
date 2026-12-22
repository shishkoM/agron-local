// Free search uses complete whitespace-delimited tokens. Plain numeric cells
// are kept by column; indexing every overlapping triple is expensive and can
// require checking most rows again for a short search.
const numericCell=/^[0-9+./:() -]{1,32}$/;
function addFreeText(segment,row,i,column,text){
  const m=segment.mapping;
  if(column===m.number&&/^\d{1,9}$/.test(text))return; // sorted identity pages
  if(column===m.phone){
    const normalized=phone(value(row,m,'phone'));
    if(normalized)addDigitsColumn(segment,'phone',normalized,i);
  }
  if(segment.fields[column])return;
  if(numericCell.test(text)){
    addDigitsColumn(segment,column,text,i);return;
  }
  // A single full-name field is already tokenized for name lookups.
  if(column===m.person&&value(row,m,'person'))return;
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
    if(width<=32){
      raw=new Uint8Array(width*n);
      for(let row=0;row<values.length;row++){
        const s=values[row];if(!s)continue;
        for(let j=0;j<s.length;j++)raw[j*n+row]=s.charCodeAt(j);
      }
    }else raw=idxEncoder.encode(JSON.stringify(values));
    const [data]=compactBytes(raw);
    list.push({at:out.size,len:data.length,plain:raw.length,width,column,crc:indexCheck(data)});
    await out.write(data);
  }
  return list;
}
function digitColumn(idx,seg,part,bytes){
  checkIndex(indexCheck(bytes)===part.crc);
  const raw=part.len===part.plain?bytes:unpackBytes(bytes,part.plain);
  let ref;
  if(part.width<=32){
    const width=part.width+1,buf=new Uint8Array(seg.n*width);
    for(let j=0;j<part.width;j++)
      for(let row=0;row<seg.n;row++)buf[row*width+j]=raw[j*seg.n+row];
    ref={text:idxDecoder.decode(buf),width,weight:buf.length*2};
  }else{
    const rows=JSON.parse(idxDecoder.decode(raw));
    checkIndex(Array.isArray(rows)&&rows.length<=seg.n);
    ref={rows,weight:raw.length*2+rows.length*8};
  }
  return keepDirectory(idx,part,ref);
}
function addColumnMatches(ref,q,mask){
  if(ref.rows){
    ref.rows.forEach((v,i)=>{if(v?.includes(q))mask[i>>>5]|=1<<(i&31)});
    return;
  }
  const {text,width}=ref;
  for(let p=text.indexOf(q);p>=0;){
    const i=Math.floor(p/width);
    mask[i>>>5]|=1<<(i&31);
    p=text.indexOf(q,(i+1)*width);
  }
}
function decodeNumbers(part,bytes){
  checkIndex(indexCheck(bytes)===part.crc);
  if(!part.count)return new Float64Array(bytes.buffer);
  const raw=part.plain===part.len?bytes:unpackBytes(bytes,part.plain);
  const codes=unpackVector(raw,part.count*2),values=new Float64Array(part.count);
  for(let j=0;j<part.count;j++){
    const row=codes[part.count+j],key=codes[j];
    checkIndex(key>=10&&key<2000000000&&row<idStride);
    values[j]=key*idStride+row;
  }
  return values;
}
function freeNumbers(idx,states,q,masks){
  const jobs=[];
  for(const state of states){
    const {seg}=state,mask=masks.get(state);
    for(const part of seg.digits){
      const term=part.column==='phone'?q.alias:q.raw;
      if(!term||term.length>part.width)continue;
      const add=ref=>addColumnMatches(ref,term,mask);
      if(idx.cache.has(part))add(idx.cache.get(part));
      else jobs.push({at:part.at,n:part.len,apply:b=>add(digitColumn(idx,seg,part,b))});
    }
    if(!/^\d{1,9}$/.test(q.raw)||!seg.numbers?.length)continue;
    if(q.raw.length===9&&!idx.cache.has(seg.numbers)){
      const key=Number('1'+q.raw),single={seg};
      lookupNumbers(idx,[single],[[key,key]]);
      if(single.mask)for(let i=0;i<mask.length;i++)mask[i]|=single.mask[i];
      continue;
    }
    const cached=idx.cache.get(seg.numbers);
    if(cached){addColumnMatches(cached,q.raw,mask);continue}
    const buf=new Uint8Array(seg.n*10);
    let remaining=seg.numbers.length;
    for(const part of seg.numbers){
      const add=values=>{
        for(const v of values){
          const row=v%idStride;
          checkIndex(row<seg.n);
          let code=Math.floor(v/idStride),at=row*10+9;
          while(code>1){
            buf[--at]=48+code%10;
            code=Math.floor(code/10);
          }
        }
        if(!--remaining){
          const ref=keepDirectory(idx,seg.numbers,{text:idxDecoder.decode(buf),width:10,weight:buf.length*2});
          addColumnMatches(ref,q.raw,mask);
        }
      };
      if(idx.cache.has(part))add(idx.cache.get(part).values);
      else jobs.push({at:part.at,n:part.len,apply:b=>add(decodeNumbers(part,b))});
    }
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
  primeTerms(idx,segments,q);
  for(const group of groups){
    for(const state of states){
      const found=readMatching(idx,state.seg,{group,match:q.match,cache:q.cache});
      if(!found)continue;
      const mask=masks.get(state);
      for(let i=0;i<mask.length;i++)mask[i]|=found[i];
    }
  }
  if(q.alias||q.raw&&numericCell.test(q.raw))freeNumbers(idx,states,q,masks);
  if(key)for(const state of states){
    const {seg}=state;
    const mask=masks.get(state).slice();
    keepDirectory(idx,key+':'+seg.start,{weight:mask.byteLength+96,mask});
  }
  return masks;
}

// Warm only the first dictionaries and small posting pages after the initial
// viewport has loaded. Do not enumerate the database or preload digit columns.
function warmWords(){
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
    const raw=packVector(codes),[p]=compactBytes(raw);
    desc.numbers.push({at:out.size+size,len:p.length,crc:indexCheck(p),count,plain:raw.length,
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
