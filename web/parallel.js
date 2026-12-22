// Each index segment belongs to exactly one worker. Only masks cross back.
// Prefetch a bounded window in parallel and consume it in table order so
// partial results never move around as workers finish at different times.
let numberPool=null,parallelUnavailable=false,numberTicket=0;
function cancelNumbers(){
  if(!numberPool?.pending.size)return;
  // A later keystroke replaces every queued segment of the old search.
  for(const lane of numberPool.lanes)lane.postMessage({op:'cancelTickets',through:numberTicket});
  for(const resolve of numberPool.pending.values())resolve(null);
  numberPool.pending.clear();
}
// Idle numeric reads run in separate workers. A text-only query may never
// dispatch numeric work, so explicitly yield the disk to the active search.
function pauseBackgroundReads(paused){
  for(const lane of numberPool?.lanes||[])lane.postMessage({op:'pauseWarm',paused});
}
function closeNumberPool(){
  if(!numberPool)return;
  cancelNumbers();
  for(const lane of numberPool.lanes)lane.terminate();
  numberPool=null;
}
function prepareNumberPool(paused=false){
  if(numberPool||parallelUnavailable||typeof Worker==='undefined')return numberPool;
  const indexes=collections.map(t=>t.indexFile).filter(i=>i?.meta.compact&&i.file.localBase);
  const total=indexes.reduce((n,i)=>n+i.meta.total,0);
  const count=Math.min(navigator.deviceMemory>=8?7:3,Math.max(1,(navigator.hardwareConcurrency||2)-1),
    indexes.reduce((n,i)=>n+i.meta.segments.length,0));
  if(total<750000||count<1)return null;
  const pool=numberPool={lanes:[],pending:new Map(),owners:new Map()};
  const fail=()=>{
    if(numberPool!==pool)return;
    parallelUnavailable=true;closeNumberPool();
  };
  try{
    const groups=Array.from({length:count},()=>[]);
    let next=0;
    for(const idx of indexes){
      const {version,compact,ids,home,lex}=idx.meta;
      const lanes=groups.map(()=>({file:idx.file,segments:[],total:0,
        text:{version,compact,ids,home,lex}}));
      for(const seg of idx.meta.segments){
        const owner=next++%count,lane=lanes[owner];
        lane.total+=seg.n;
        const {start,n,digits,numbers,routes,parts}=seg;
        lane.segments.push({start,n,digits,numbers,routes,parts});
        pool.owners.set(seg,{owner,slot:idx.file.slot});
      }
      lanes.forEach((lane,j)=>{if(lane.total)groups[j].push(lane)});
    }
    for(const group of groups){
      const lane=new Worker(self.location.href);
      pool.lanes.push(lane);
      lane.onmessageerror=fail;
      lane.onerror=e=>{e.preventDefault();fail()};
      lane.onmessage=({data})=>{
        const done=pool.pending.get(data.ticket);
        if(!done)return;
        pool.pending.delete(data.ticket);
        done(data);
      };
      lane.postMessage({op:'digitInit',group,count,paused:paused||!!streaming});
    }
    return pool;
  }catch{fail();return null}
}
function parallelNumbers(idx,plan){
  if(!plan.numeric||!idx.file.localBase||plan.ranges)return;
  // Reuse the resident columns for multiple numeric terms. Limit queued
  // masks even for unusually long queries. Extra terms use the main reader.
  const pool=prepareNumberPool(),segments=idx.meta.segments;
  if(!pool||!pool.owners.has(segments[0]))return;
  plan.lanes=pool.lanes.length;
  const future=new Map();
  const terms=plan.digitTerms.slice(0,4),keys=terms.map(wordMaskKey);
  let next=0;
  return async k=>{
    while(next<segments.length&&next<k+(k?2:1)*pool.lanes.length&&pool===numberPool){
      const seg=segments[next++],{owner,slot}=pool.owners.get(seg);
      const requests=[];
      terms.forEach((q,i)=>{
        const entry=keys[i]&&idx.cache.get(keys[i]+seg.start);
        if(entry&&entry.scope===q.hidden?.blocked)return;
        requests.push({i,raw:q.raw,alias:q.alias,field:q.field,phoneOnly:q.phoneOnly,
          checkPhone:q.phoneOnly&&verifyPhone(idx.meta,seg),skip:q.hidden?.skip});
      });
      if(!requests.length)continue;
      const ticket=++numberTicket;
      const result=new Promise(resolve=>pool.pending.set(ticket,resolve));
      future.set(seg,result);
      pool.lanes[owner].postMessage({op:'digitSearch',ticket,slot,start:seg.start,requests});
    }
    const seg=segments[k],result=await future.get(seg);
    future.delete(seg);
    for(const q of terms)q.parallel=null;
    if(!result)return;
    requestedBytes+=result.bytes;
    for(const {i,mask,address} of result.matches||[]){
      const q=terms[i];
      if(address)mergeVisible(mask,address,seg,q.hidden.blocked);
      q.parallel=new Map([[seg,mask]]);
    }
  };
}
// Child workers never open a database or receive rows. They share the global
// memory budget and receive only the metadata for their disjoint segments.
let laneIndexes,cancelledThrough=0;
async function numericMessage(msg){
  if(msg.ticket<=cancelledThrough)return;
  if(msg.op==='digitInit'){
    laneIndexes=new Map();
    collections=msg.group.map(({file,segments,total,text})=>{
      const idx={file:asFile(file),meta:{...text,total,segments},byStart:new Map(segments.map(s=>[s.start,s])),
        used:0,limit:Math.floor(24*1048576/msg.count/msg.group.length),cache:new Map()};
      laneIndexes.set(file.slot,idx);
      return {indexFile:idx};
    });
    warmPaused=msg.paused;
    // Reserve part of the existing idle-read allowance for hot dictionaries.
    // Keep a stable prefix per source so a full scan can't evict the previous
    // scan just before the same bytes are needed again.
    const budget=laneBudget(msg.count);
    let textBytes=0,digits=0;
    for(const idx of laneIndexes.values()){
      const unique=new Set();
      let headers=0;
      for(const seg of idx.meta.segments){
        for(const part of Object.values(seg.parts)){
          const lex=idx.meta.lex[part.lex];
          if(!directDictionary(part,lex)||(lex.raw||lex.len)>8*1048576)continue;
          unique.add(lex);
          if(!part.vector)headers+=part.info;
        }
        for(const part of seg.digits)digits+=seg.n*(part.width+1);
        for(const group of [seg,...seg.routes||[]])if(group.numbers?.length)
          digits+=seg.n*(10+(group.prefix?.length||0));
      }
      const size=Array.from(unique).reduce((n,lex)=>n+(lex.raw||lex.len),headers);
      idx.keyRoom=size>=1048576?size:0;
      textBytes+=idx.keyRoom;
      idx.keyBytes=new Map();
    }
    // Share spare numeric space in proportion to the actual dictionary
    // sizes. Leave at least half the original budget for numeric columns.
    const room=Math.min(textBytes,budget/2,Math.max(budget/5,budget-digits));
    if(room<textBytes)for(const idx of laneIndexes.values())
      idx.keyRoom=Math.floor(idx.keyRoom*room/textBytes);
    warmDigits(msg.count,room);
    return;
  }
  if(msg.op==='wordSearch')return wordMessage(msg);
  const {ticket,slot,start}=msg;
  lastDigitRequest=performance.now();
  const before=requestedBytes;
  try{
    const idx=laneIndexes.get(slot),seg=idx.byStart.get(start);
    const state={seg},buffers=[];
    // Send only the address hits separately. The parent owns the current
    // source selection and applies its conflict mask before unioning hits.
    const matches=[],stale=()=>ticket<=cancelledThrough;
    for(const q of msg.requests){
      const hidden=q.skip?{skip:q.skip}:null,mask=new Uint32Array(Math.ceil(seg.n/32));
      const work=freeNumbers(idx,[state],{...q,hidden},new Map([[state,mask]]),stale);
      if(work)await work;
      if(stale())return;
      buffers.push(mask.buffer);
      if(hidden?.address)buffers.push(hidden.address.buffer);
      matches.push({i:q.i,mask,address:hidden?.address});
    }
    postMessage({ticket,bytes:requestedBytes-before,matches},buffers);
  }catch{
    // Retry in the main reader so errors use its normal reporting path.
    postMessage({ticket,bytes:requestedBytes-before});
  }finally{lastDigitRequest=performance.now()}
}

// Only offload predicates whose entire text result is conclusive. Keep
// verification, mixed queries and intersection order in the original planner.
function wordRequest(meta,q){
  if(!meta.compact||q.verify)return;
  if(!q.free){
    if(!q.chars||!meta.segments.every(seg=>seg.parts[q.group]))return;
    return {text:q.chars,exact:q.exact,groups:[q.group]};
  }
  if(!q.raw||q.field!=null||q.groups)return;
  return {text:q.raw,skip:q.hidden?.skip};
}
function parallelWords(idx,plan){
  const {meta}=idx,segs=meta.segments;
  if(!idx.file.localBase||!meta.compact||segs.length<3||plan.ranges)return;
  const terms=[];
  for(const q of [...plan.tests,...plan.required]){
    const request=wordRequest(meta,q);
    if(request)terms.push({q,request,key:wordMaskKey(q)});
    if(terms.length===4)break;
  }
  if(!terms.length)return;
  const seen=new Set(),groups=[-1,-3,...meta.ids,...(meta.home?homeKeys:[])];
  let cold=0;
  for(const {request} of terms)for(const seg of segs)for(const group of request.groups||groups){
    const part=seg.parts[group];
    if(!part||seen.has(part.lex)||idx.cache.has(part)||skipTerms(idx,part,{chars:request.text}))continue;
    const lex=meta.lex[part.lex];seen.add(part.lex);
    if(!idx.lex?.has(lex))cold+=lex.raw||lex.len;
  }
  if(cold<4*1048576)return;
  const pool=prepareNumberPool();
  if(!pool||!pool.owners.has(segs[0]))return;
  plan.lanes=pool.lanes.length;
  const future=new Map(),limit=pool.lanes.length*2;
  let next=0;
  function start(seg){
    const queries=[],cached=[];
    terms.forEach(({q,key,request},i)=>{
      const entry=key&&idx.cache.get(key+seg.start);
      if(entry&&entry.scope===q.hidden?.blocked)cached.push({i,mask:entry.mask.slice(),complete:true});
      else queries.push({i,...request});
    });
    if(!queries.length)return {matches:cached};
    const {owner,slot}=pool.owners.get(seg);
    const ticket=++numberTicket;
    const pending=new Promise(resolve=>pool.pending.set(ticket,resolve));
    pool.lanes[owner].postMessage({op:'wordSearch',ticket,slot,start:seg.start,queries});
    return pending.then(result=>{
      if(result?.matches)result.matches.push(...cached);
      return result;
    });
  }
  return async k=>{
    while(pool===numberPool&&next<segs.length&&next<k+(k?limit:pool.lanes.length)){
      const seg=segs[next++];
      future.set(seg,start(seg));
    }
    const seg=segs[k],result=await future.get(seg);
    future.delete(seg);
    for(const {q} of terms)q.prepared=null;
    if(!result)return;
    requestedBytes+=result.bytes||0;
    for(const {i,mask,home,complete} of result.matches||[]){
      const {q}=terms[i];
      if(home)mergeVisible(mask,home,seg,q.hidden.blocked);
      q.prepared={seg,mask,complete};
    }
  };
}
function wordCondition(idx,{text,exact,groups}){
  const key=JSON.stringify([text,exact]);
  idx.words??=new Map();
  let cond=idx.words.get(key);
  if(!cond){
    if(idx.words.size>=4)idx.words.delete(idx.words.keys().next().value);
    cond={chars:text,exact,cache:new WeakMap(),match:exact?v=>v===text:v=>v.includes(text)};
    idx.words.set(key,cond);
  }
  return {...cond,scan:true,groups:groups||[-1,-3,...idx.meta.ids,...(idx.meta.home?homeKeys:[])]};
}
// Each ticket owns its I/O, even when the following read completes first.
// Cancellation interrupts fetch as well as any reads queued behind it.
const wordReads=new Map();
function stopWordReads(through){
  for(const [ticket,controller] of wordReads)if(ticket<=through){
    controller.abort();wordReads.delete(ticket);
  }
}
async function readWordAhead({slot,start,queries,ticket}){
  const idx=laneIndexes?.get(slot);
  if(!idx?.file.readRanges||ticket<=cancelledThrough)return;
  const seg=idx.byStart.get(start),dirs=new Map(),jobs=[];
  const add=rangeCollector(jobs,8*1048576);
  const conditions=queries.map(q=>wordCondition(idx,q));
  const batches=conditions.map(cond=>termRanges(idx,[seg],cond,dirs,add));
  const controller=typeof AbortController==='function'?new AbortController():null;
  if(controller)wordReads.set(ticket,controller);
  try{
    let total=0;
    for(const {slices,start,end} of rangeBatches(idx.file,jobs)){
      if(ticket<=cancelledThrough)return;
      const data=new Uint8Array(await idx.file.readRanges(slices,controller?.signal));
      applyRanges(jobs,start,end,data);
      total+=data.length;
    }
    // Keep a reference for this ticket even if the cache is full. Several
    // predicates can use the same decoded dictionary independently.
    // Start native decoding while this lane is still working on the previous
    // segment. Limit speculative output independently of compressed I/O.
    const decoded=new Map(),posting=new Map(),work=[];
    let room=8*1048576;
    for(const [i,batch] of batches.entries()){
      batch.decoded=decoded;batch.posting=posting;batch.bytes=0;
      if(typeof DecompressionStream!=='function')continue;
      for(const [part] of batch.parts){
        const lex=idx.meta.lex[part.lex],input=dirs.get(lex.at);
        if(!input||!lex.raw||lex.raw>room||decoded.has(lex)||idx.keyBytes?.has(lex)||
           !directKeys(part,lex,conditions[i]))continue;
        room-=lex.raw;
        decoded.set(lex,null);
        work.push(inflateKeys(input,lex.raw).then(bytes=>{
          if(ticket<=cancelledThrough)return;
          checkIndex(indexCheck(bytes)===lex.crc);
          decoded.set(lex,bytes);
        }));
      }
    }
    if(work.length)await Promise.all(work);
    batches[0].bytes=total;
    return batches;
  }finally{if(controller)wordReads.delete(ticket)}
}
async function wordMessage({slot,start,ticket,queries,ahead}){
  const before=requestedBytes;
  lastDigitRequest=performance.now();
  const idx=laneIndexes.get(slot);
  try{
    const seg=idx.byStart.get(start),matches=[],buffers=[];
    const stale=()=>ticket<=cancelledThrough;
    const batches=ahead&&await ahead;
    for(const [j,query] of queries.entries()){
      if(stale())return;
      const {skip,i}=query,cond=wordCondition(idx,query);
      await primeTerms(idx,[seg],{...cond,stale,batch:batches?.[j]});
      if(stale())return;
      const mask=new Uint32Array(Math.ceil(seg.n/32));
      let home;
      for(const group of cond.groups){
        const found=readMatching(idx,seg,{...cond,group});
        if(!found)continue;
        const dest=skip?.has(group)?(home??=new Uint32Array(mask.length)):mask;
        for(let k=0;k<dest.length;k++)dest[k]|=found[k];
      }
      buffers.push(mask.buffer);
      if(home)buffers.push(home.buffer);
      matches.push({i,mask,home});
    }
    postMessage({ticket,matches,bytes:requestedBytes-before},buffers);
  }catch{
    if(ticket>cancelledThrough)postMessage({ticket,bytes:requestedBytes-before});
  }finally{
    if(idx)idx.readAhead=null;
    lastDigitRequest=performance.now();
  }
}
