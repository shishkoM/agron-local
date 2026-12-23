// Optional, rebuildable shortcuts for large desktop indexes. Select words
// from posting sizes in the index, never from queries or search history.
// The immutable pack's content-derived name binds every page to one edition.
const quickLimit=256*1048576;
function quickEligible(file,total){
  return file?.localBase&&file.packed&&file.managed&&total>=750000&&file.size>=5*1048576;
}
function quickGroups(meta){return [...new Set([-1,-3,...meta.ids,...(meta.home?homeKeys:[])])]}
function quickColumn(p){
  // A normalized phone-only field is excluded from unaliased free text.
  return (p.width<=32||p.chars!=null)&&p.width<=128&&p.column!=='phone';
}
function quickWords(idx){
  const scores=new Map(),segs=idx.meta.segments;
  // Only the candidate selection is sampled. Each retained posting is
  // subsequently built over every dictionary of every segment.
  for(const k of new Set([0,segs.length>>>1,segs.length-1])){
    for(const id of nameGroups(idx.meta)){
      const part=segs[k].parts[id];
      if(!part||part.vector)continue;
      const {names,offsets}=indexDirectory(idx,part);
      for(let j=0;j<names.length;j++){
        const weight=offsets[j+1]-offsets[j];
        if(weight<32||!/^([א-תa-z]{2,20})( [א-תa-z]{2,20}){0,2}$/.test(names[j]))continue;
        for(const term of names[j].split(' '))scores.set(term,(scores.get(term)||0)+weight);
      }
    }
  }
  return [...scores].sort((a,b)=>b[1]-a[1]).slice(0,96).map(([word])=>word);
}
// Search all selected words in one pass over each dictionary. Following
// failure edges keeps overlapping fragments and suffixes, once per key.
function quickMatcher(words){
  const nodes=[];
  function node(){
    nodes.push({edges:new Int32Array(53),out:[],fail:0});
    return nodes.length-1;
  }
  const letter=c=>c>=1488&&c<=1514?c-1488:c>=97&&c<=122?c-70:-1;
  node();
  for(const [id,word] of words.entries()){
    let at=0;
    for(const c of word){
      const k=letter(c.charCodeAt(0));
      at=nodes[at].edges[k]||=node();
    }
    nodes[at].out.push(id);
  }
  const queue=Array.from(nodes[0].edges).filter(Boolean);
  for(const i of queue){
    const n=nodes[i],suffix=nodes[n.fail];
    n.out.push(...suffix.out);
    for(let j=0;j<53;j++){
      const child=n.edges[j];
      if(child){nodes[child].fail=suffix.edges[j];queue.push(child)}
      else n.edges[j]=suffix.edges[j];
    }
  }
  return names=>{
    const lists=words.map(()=>[]);
    for(let i=0;i<names.length;i++){
      const s=names[i];let cur=nodes[0];
      for(let j=0;j<s.length;j++){
        const k=letter(s.charCodeAt(j));
        cur=k<0?nodes[0]:nodes[cur.edges[k]];
        for(let x=0;x<cur.out.length;x++){
          const list=lists[cur.out[x]];
          if(!list.length||list[list.length-1]!==i)list.push(i);
        }
      }
    }
    return lists;
  };
}
// Include numeric fragments in word dictionaries too. Vector columns
// store one code per row, while ordinary columns store one list per code.
function dictionaryPairs(idx,seg,p,dir,bits,stride){
  const names=dir.names,lists=Array.from({length:100},()=>[]);
  for(let i=0;i<names.length;i++){
    const label=names[i];
    for(let j=1;j<label.length;j++){
      const a=label.charCodeAt(j-1)-48,b=label.charCodeAt(j)-48;
      if((a>>>0)>=10||(b>>>0)>=10)continue;
      const list=lists[10*a+b];
      if(!list.length||list[list.length-1]!==i)list.push(i);
    }
  }
  if(!p.vector){
    for(const [id,selected] of lists.entries())if(selected.length)
      readCompactTerms(idx,seg,p,dir,selected,bits.subarray(id*stride,(id+1)*stride));
  }else{
    const hits=new Map();
    for(const [id,list] of lists.entries())for(const code of list){
      if(!hits.has(code))hits.set(code,[]);
      hits.get(code).push(id*stride);
    }
    if(!hits.size)return;
    const codes=dir.codes;
    for(let j=0;j<codes.length;j++){
      const found=hits.get(codes[j]);
      if(found)for(const start of found)bits[start+(j>>>5)]|=1<<(j&31);
    }
  }
}
// Store a ten-bit alphabet for each position, e.g. the hyphens in a
// date prevent a run of five digits. This is a necessary condition only.
function digitPlaces(bytes,rows,width){
  const result=[];
  for(let j=0;j<width;j++){
    let digits=0;
    for(let i=j*rows,end=i+rows;i<end&&digits!==1023;i++){
      const d=bytes[i]-48;
      if((d>>>0)<10)digits|=1<<d;
    }
    result.push(digits);
  }
  return result;
}
function quickDigits(idx,seg,skip,places=[],pairs=true,address=null){
  const stride=Math.ceil(seg.n/32),bits=pairs?new Uint32Array(100*stride):null,jobs=[];
  for(const [column,part] of seg.digits.entries()){
    places[column]=null;
    if(!quickColumn(part)&&part.column!=='phone'||part.width>128)continue;
    jobs.push({at:part.at,n:part.len,apply:bytes=>{
      checkIndex(indexCheck(bytes)===part.crc&&part.plain===part.width*seg.n);
      const b=digitBytes(bytes,part,seg.n);
      places[column]=digitPlaces(b,seg.n,part.width);
      // Normalized phone aliases participate in longer phone searches only.
      // Keep their position hints, but use the same pair scope as the launcher.
      if(part.column==='phone')return;
      const target=skip.has(part.column)?address:bits;
      if(!target)return;
      for(let j=seg.n;j<b.length;j+=seg.n)for(let i=0;i<seg.n;i++){
        const a=b[j-seg.n+i]-48,d=b[j+i]-48;
        if((a>>>0)<10&&(d>>>0)<10)target[(10*a+d)*stride+(i>>>5)]|=1<<(i&31);
      }
    }});
  }
  if(pairs)for(const group of [seg,...seg.routes||[]])for(const p of group.numbers||[]){
    jobs.push({at:p.at,n:p.len,view:!!p.count,apply:bytes=>{
      const write=(key,row)=>{
        checkIndex(row<seg.n);
        for(let v=key;v>=100;v=v/10|0)bits[(v%100)*stride+(row>>>5)]|=1<<(row&31);
      };
      const old=decodeNumbers(p,bytes,write);
      if(old)for(const v of old)write(Math.floor(v/idStride),v%idStride);
    }});
  }
  gatherRanges(idx.file,jobs);
  return bits;
}
async function buildQuick(input,excluded=[],previous=0,available=quickLimit){
  const file=asFile(input),meta=readIndex(file);
  checkIndex(quickEligible(file,meta.total)&&meta.compact>=2);
  const idx={file,meta,cache:new Map(),used:0,limit:32*1048576};
  const initial=meta.sourceSize||file.size;
  const cap=Math.min(quickLimit,Math.floor(initial/2))-2*1048576;
  const words=quickWords(idx),groups=quickGroups(meta),parts=[],blocks=[];
  const match=quickMatcher(words),skip=new Set(meta.home?[]:excluded);
  let size=8;
  const write=(key,bytes,extra={})=>{
    if(size+bytes.length>cap)return false;
    blocks.push({key,at:size,len:bytes.length,crc:indexCheck(bytes),...extra});
    parts.push(bytes);size+=bytes.length;
    return true;
  };
  const stride=meta.segments.reduce((n,seg)=>n+Math.ceil(seg.n/32),0);
  // Build the numeric accelerator only when the cost of the original
  // column scan justifies the space. Store each pair contiguously.
  const numeric=meta.segments.reduce((n,s)=>n+s.digits.filter(quickColumn).reduce((m,p)=>m+p.len,0),0);
  const allowPairs=stride*400<=cap&&stride*400<=(navigator.deviceMemory>=8?256:96)*1048576&&
    (previous||numeric>=stride*200)&&meta.segments.every(s=>
    s.digits.every(p=>p.column==='phone'||quickColumn(p))&&
    (s.routes||[]).every(g=>!g.prefix||/^[a-z]+$/.test(g.prefix)));
  // When updating an existing accelerator, retain its fast pair path
  // if this machine cannot allocate a full replacement.
  const split=allowPairs&&stride*400<=available&&meta.segments.every(seg=>
    [seg,...seg.routes||[]].every(g=>(g.numbers||[]).every(b=>b.count>0&&b.count<=4096&&b.plain>=b.len)));
  if(previous&&!split)return postMessage({tag:'quickKept',name:file.name});
  const bins=allowPairs?Array.from({length:100},()=>new Uint32Array(stride)):null;
  // Keep superseded address fields separate. A compact page for these
  // fields lets a merged search apply visibility with just a bitmap AND.
  const homes=split&&skip.size&&stride*800<=(navigator.deviceMemory>=8?256:96)*1048576?
    Array.from({length:100},()=>new Uint32Array(stride)):null;
  const budget=Math.min(cap,Math.floor(initial/16),24*1048576);
  let offset=0,stored=0;
  const places=[],replay=[];
  const terms=words.map(text=>({text,chunks:[],rows:[],size:0,plain:0}));
  for(const [k,seg] of meta.segments.entries()){
    const width=Math.ceil(seg.n/32),home=homes?new Uint32Array(100*width):null;
    const pairs=quickDigits(idx,seg,skip,places[k]=[],!!bins,home);
    // Only the dictionary contribution belongs on disk. The launcher
    // must reproduce the numeric bits exactly before serving any of them.
    if(split){replay.push(indexCheck(new Uint8Array(pairs.buffer)));pairs.fill(0)}
    if(!bins&&(!terms.length||budget<=0)){await waitTick();continue}
    // One read per segment for all lexical terms, with a bounded page cache.
    const jobs=[],data=new Map(),add=rangeCollector(jobs,16*1048576);
    for(const group of groups){
      const p=seg.parts[group];if(!p)continue;
      const lex=meta.lex[p.lex];
      if(!idx.lex?.has(lex))add(data,lex.at,lex.len);
      if(p.info)add(data,p.at,p.info);
      add(data,p.at+p.info,p.len);
    }
    gatherRanges(file,jobs);idx.packed=new Map();
    for(const group of groups){
      const p=seg.parts[group],bytes=p&&data.get(p.at+p.info);
      if(bytes)idx.packed.set(p,bytes);
    }
    for(const group of groups){
      const p=seg.parts[group];if(!p)continue;
      const dir=loadCompactDirectory(idx,p,data);
      const dest=skip.has(group)?home:pairs;
      if(dest)dictionaryPairs(idx,seg,p,dir,dest,width);
      // Drop lower-ranked words first under pressure. Never persist a
      // partially populated word even when a later group exceeds budget.
      while(terms.length&&stored>budget*2)stored-=terms.pop().size;
      if(!terms.length)continue;
      const found=match(dir.names);
      for(const [j,selected] of found.entries()){
        const term=terms[j];
        if(!term||!selected.length||term.size>budget||term.plain>64*1048576)continue;
        const mask=readCompactTerms(idx,seg,p,dir,selected,new Uint32Array(width));
        if(!anyWords(mask))continue;
        const [bytes]=compactBytes(new Uint8Array(mask.buffer));
        term.chunks.push(bytes);term.rows.push([k,group,bytes.length]);
        term.size+=bytes.length;term.plain+=mask.byteLength;stored+=bytes.length;
      }
    }
    if(bins){
      for(let i=0;i<100;i++)bins[i].set(pairs.subarray(i*width,(i+1)*width),offset);
      if(homes)for(let i=0;i<100;i++)homes[i].set(home.subarray(i*width,(i+1)*width),offset);
      offset+=width;
    }
    idx.packed=null;await waitTick();
  }
  if(bins)for(let i=0;i<100;i++){
    const raw=new Uint8Array(bins[i].buffer);
    let [bytes]=compactBytes(raw),address=0;
    if(homes){
      const [extra]=compactBytes(new Uint8Array(homes[i].buffer));
      homes[i]=null;
      // Only accept cheap pages. Reserve full space for remaining pairs.
      if(extra.length<=Math.min(131072,raw.length/8)&&size+bytes.length+extra.length+(99-i)*raw.length<=cap){
        const both=new Uint8Array(bytes.length+extra.length);
        both.set(bytes);both.set(extra,bytes.length);
        address=extra.length;bytes=both;
      }
    }
    write(String(i).padStart(2,'0'),bytes,{numeric:true,address:address||undefined});bins[i]=null;
    if(!(i&7))await waitTick();
  }
  const hints=JSON.stringify(places).length<524288?places:null;
  let metadata=65536+JSON.stringify(hints).length,remaining=Math.min(cap-size,budget);
  for(const {text,chunks,rows,size:n,plain} of terms){
    if(plain>64*1048576)continue;
    const entryBytes=JSON.stringify(rows).length+256;
    if(!n||n>remaining||metadata+entryBytes>=2*1048576)continue;
    metadata+=entryBytes;
    const data=new Uint8Array(n);let pos=0;
    for(const chunk of chunks){data.set(chunk,pos);pos+=chunk.length}
    if(write(text,data,{rows}))remaining-=n;
  }
  const doc=idxEncoder.encode(JSON.stringify({version:1,format:split?4:3,replay,hints,skip:[...skip],source:file.name,identity:meta.identity,blocks}));
  checkIndex(doc.length+16<=2*1048576);
  const tail=new DataView(new ArrayBuffer(16));
  tail.setUint32(0,doc.length,true);tail.setUint32(4,indexCheck(doc),true);
  const body=new Blob([indexMagic,...parts,doc,tail.buffer.slice(0,8),indexMagic]);
  if(previous&&body.size>=previous)return postMessage({tag:'quickKept',name:file.name});
  const res=await fetch(file.localBase+'quick?i='+file.slot,{method:'POST',body,headers:{'X-Index':'agron-v10'}});
  checkIndex(res.ok);
  postMessage({tag:'quickDone',name:file.name,pairBytes:split?stride*400:0,quick:await res.json()});
}
function quickDirectory(idx,record){
  const file=asFile({...record,localBase:idx.file.localBase});
  checkIndex(file.size>=24&&file.size<=quickLimit&&file.size<=(idx.meta.sourceSize||idx.file.size)/2);
  const {meta,end}=indexHeader(file);
  checkIndex(meta.version===1&&(meta.format===3||meta.format===4)&&Array.isArray(meta.skip)&&meta.skip.every(Number.isInteger)&&meta.identity===idx.meta.identity&&(meta.source===idx.file.name||idx.meta.origin&&meta.source===idx.meta.origin)&&
    Array.isArray(meta.blocks)&&meta.blocks.length<=196);
  const map=new Map();
  let pos=8;
  for(const p of meta.blocks){
    checkIndex(Number.isInteger(p.len)&&p.len>0&&p.at===pos&&p.len<=24*1048576&&!map.has(p.key));
    pos+=p.len;
    checkIndex(p.numeric?/^\d{2}$/.test(p.key):/^[א-תa-z]{2,20}$/.test(p.key)&&Array.isArray(p.rows));
    map.set(p.key,p);
  }
  checkIndex(pos===end);
  if(meta.hints){
    const segs=idx.meta.segments;
    checkIndex(Array.isArray(meta.hints)&&meta.hints.length===segs.length);
    for(const [k,row] of meta.hints.entries()){
      checkIndex(Array.isArray(row)&&row.length===segs[k].digits.length);
      for(const [j,hint] of row.entries())if(hint!=null)checkIndex(Array.isArray(hint)&&
        hint.length===segs[k].digits[j].width&&hint.every(v=>Number.isInteger(v)&&v>=0&&v<1024));
    }
    for(const [k,row] of meta.hints.entries())for(const [j,hint] of row.entries())
      segs[k].digits[j].places=hint;
  }
  const split=meta.format===4&&meta.blocks.some(p=>p.numeric);
  if(split)checkIndex(Array.isArray(meta.replay)&&meta.replay.length===idx.meta.segments.length);
  return {file,map,skip:new Set(meta.skip),split,upgrade:meta.format===3&&meta.blocks.some(p=>p.numeric)};
}
function quickData(idx,p,input){
  const cached=idx.cache.get(p);
  if(cached)return cached.dirs;
  const bytes=input||indexSlice(idx.quick.file,p.at,p.len);
  checkIndex(indexCheck(bytes)===p.crc);
  const segments=idx.meta.segments,dirs=new Map();
  let at=0;
  if(p.numeric){
    const n=segments.reduce((sum,s)=>sum+Math.ceil(s.n/32),0);
    const extra=p.address||0,len=bytes.length-extra;
    checkIndex(n*400<=quickLimit&&Number.isInteger(extra)&&extra>=0&&extra<=131072&&
      (!extra||idx.quick.split)&&len>0&&len<=n*4);
    const home=extra?unpackBytes(bytes.subarray(len),n*4):null;
    if(home)dirs.home=new Map();
    const data=len===n*4?bytes.slice(0,len):unpackBytes(bytes.subarray(0,len),n*4);
    if(idx.quick.split){
      // A partial page is never a result. Fail over to the regular index
      // if the native cache is unavailable or still preparing this table.
      const x=new XMLHttpRequest();
      x.open('GET',idx.file.localBase+'pairs?i='+idx.quick.file.slot+'&k='+p.key,false);
      x.responseType='arraybuffer';x.send();
      checkIndex(x.status===200&&x.response?.byteLength===data.length);
      requestedBytes+=data.length;
      const d=new Uint32Array(data.buffer,data.byteOffset,n),bits=new Uint32Array(x.response);
      for(let i=0;i<n;i++)d[i]|=bits[i];
    }
    for(const seg of segments){
      const len=Math.ceil(seg.n/32);
      if(home)dirs.home.set(seg,new Uint32Array(home.buffer,at,len));
      dirs.set(seg,new Uint32Array(data.buffer,data.byteOffset+at,len));at+=len*4;
    }
    return keepDirectory(idx,p,{dirs,weight:data.byteLength+(home?.byteLength||0)+segments.length*128}).dirs;
  }
  let used=0;
  for(const [k,group,len] of p.rows){
    const seg=segments[k];
    checkIndex(Number.isInteger(k)&&Number.isInteger(group)&&seg?.parts[group]&&
      Number.isInteger(len)&&len>0&&at+len<=bytes.length);
    const n=Math.ceil(seg.n/32)*4;
    used+=n;checkIndex(used<=64*1048576&&len<=n);
    const raw=bytes.subarray(at,at+len);
    const data=len===n?raw.slice():unpackBytes(raw,n);
    if(!dirs.has(seg))dirs.set(seg,new Map());
    checkIndex(!dirs.get(seg).has(group));
    dirs.get(seg).set(group,new Uint32Array(data.buffer));
    at+=len;
  }
  checkIndex(at===bytes.length);
  return keepDirectory(idx,p,{dirs,weight:used+p.rows.length*192}).dirs;
}
// Decode the costliest common words in idle slots during merge restore.
// Limit both disk traffic and retained bytes within the regular LRU.
async function warmQuick(idx){
  if(!idx.quick||idx.quick.warming)return;
  const quick=idx.quick;
  quick.warming=true;
  let room=16*1048576;
  const pages=[...quick.map.values()].filter(p=>!p.numeric).sort((a,b)=>b.len-a.len);
  for(const p of pages.slice(0,4)){
    if(streaming||idx.quick!==quick||!collections.some(t=>t.indexFile===idx))return;
    if(p.len>1048576||idx.cache.has(p))continue;
    const size=p.rows.reduce((n,[k])=>n+4*Math.ceil(idx.meta.segments[k].n/32),0);
    if(size>room)continue;
    const bytes=new Uint8Array(await quick.file.slice(p.at,p.at+p.len).arrayBuffer());
    if(streaming||quick!==idx.quick)return;
    quickData(idx,p,bytes);room-=size;
    await waitTick();
  }
}
function quickPlan(idx,plan){
  if(!idx.quick||plan.ranges)return;
  const loaded=new Map();
  for(const q of [...plan.required,...plan.tests]){
    const text=q.nameTerm||q.raw||q.chars,p=idx.quick.map.get(text);
    if(!p||!q.free&&q.group==null||q.exact||q.verify||q.edge||q.special||q.field!=null||q.anchor||q.phoneOnly||
      q.alias||q.blank||q.invert||q.any)continue;
    if(p.numeric&&(!q.free||!q.raw||q.groups||q.hidden&&[...q.hidden.skip].some(id=>!idx.quick.skip.has(id))))continue;
    if(!p.numeric&&(!/^[א-ת]+$/.test(text)&&q.free&&!q.groups))continue;
    if(!loaded.has(p)){
      if(loaded.size>=3)continue;
      try{loaded.set(p,quickData(idx,p))}
      catch{if(!p.numeric||!idx.quick.split)idx.quick.map.delete(text);continue}
    }
    const dirs=loaded.get(p);
    if(p.numeric){
      const skip=idx.quick.skip;
      if(!skip.size)q.quickMask=seg=>dirs.get(seg).slice();
      else if(dirs.home&&(!q.hidden||q.hidden.skip.size===skip.size)){
        q.quickMask=seg=>{
          const mask=dirs.get(seg).slice(),home=dirs.home.get(seg);
          if(q.hidden?.blocked)mergeVisible(mask,home,seg,q.hidden.blocked);
          else for(let i=0;i<mask.length;i++)mask[i]|=home[i];
          return mask;
        };
      }else{
        q.quickPair=dirs;q.quickSkip=skip;
        q.groups=quickGroups(idx.meta).filter(id=>skip.has(id));
      }
      continue;
    }
    const groups=q.free?q.groups||quickGroups(idx.meta):[q.group];
    q.quickMask=seg=>{
      const fields=dirs.get(seg);
      if(groups.length===1&&!q.hidden?.skip.has(groups[0])){
        const match=fields?.get(groups[0]);
        if(match)return match.slice();
      }
      const mask=new Uint32Array(Math.ceil(seg.n/32));
      for(const group of groups){
        const found=fields?.get(group);
        if(!found)continue;
        if(q.hidden?.skip.has(group))mergeVisible(mask,found,seg,q.hidden.blocked);
        else for(let j=0;j<mask.length;j++)mask[j]|=found[j];
      }
      return mask;
    };
  }
  if(plan.numeric){
    plan.digitTerms=plan.digitTerms.filter(q=>!q.quickMask);
    plan.numeric=!!plan.digitTerms.length;
  }
}
