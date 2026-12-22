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
  const count=Math.min(navigator.deviceMemory>=8?5:3,Math.max(1,(navigator.hardwareConcurrency||2)-1),
    indexes.reduce((n,i)=>n+i.meta.segments.length,0));
  if(total<750000||count<2)return null;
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
  const future=new Map();
  const terms=plan.digitTerms.slice(0,4),keys=terms.map(wordMaskKey);
  let next=0;
  return async k=>{
    while(next<segments.length&&next<k+2*pool.lanes.length&&pool===numberPool){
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
function numericMessage(msg){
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
    warmDigits(msg.count);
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
    const matches=msg.requests.map(q=>{
      const hidden=q.skip?{skip:q.skip}:null,mask=new Uint32Array(Math.ceil(seg.n/32));
      freeNumbers(idx,[state],{...q,hidden},new Map([[state,mask]]));
      buffers.push(mask.buffer);
      if(hidden?.address)buffers.push(hidden.address.buffer);
      return {i:q.i,mask,address:hidden?.address};
    });
    postMessage({ticket,bytes:requestedBytes-before,matches},buffers);
  }catch{
    // Retry in the main reader so errors use its normal reporting path.
    postMessage({ticket,bytes:requestedBytes-before});
  }finally{lastDigitRequest=performance.now()}
}

// A plain field or a free word needs only a union of exact posting lists.
// Offload only complete segments. Phrases, candidates requiring verification
// and combined predicates continue through the ordinary intersection planner.
function wordRequest(meta,plan){
  if(!meta.compact||plan.ranges||plan.numeric||plan.tests.length+plan.required.length!==1)return;
  const field=plan.tests[0],term=plan.required[0];
  if(field){
    if(!field.chars||field.verify||!meta.segments.every(seg=>seg.parts[field.group]))return;
    return {text:field.chars,exact:field.exact,groups:[field.group]};
  }
  if(!term.free||!term.raw||term.alias||term.field!=null)return;
  return {text:term.raw,skip:term.hidden?.skip};
}
function parallelWords(idx,plan){
  if(!idx.file.localBase||!idx.meta.compact||idx.meta.segments.length<3)return;
  const query=wordRequest(idx.meta,plan);
  if(!query)return;
  const {meta}=idx,segs=meta.segments;
  const groups=query.groups||[-1,-3,...meta.ids,...(meta.home?homeKeys:[])];
  // Repeated dictionaries are very cheap on a single reader. Count each
  // cold dictionary only once, excluding columns ruled out by their alphabet.
  const seen=new Set();
  let cold=0;
  for(const seg of segs)for(const group of groups){
    const part=seg.parts[group];
    if(!part||seen.has(part.lex)||idx.cache.has(part)||skipTerms(idx,part,{chars:query.text}))continue;
    const lex=meta.lex[part.lex];seen.add(part.lex);
    if(!idx.lex?.has(lex))cold+=lex.raw||lex.len;
  }
  if(cold<8*1048576)return;
  const pool=prepareNumberPool();
  if(!pool||!pool.owners.has(segs[0]))return;
  const term=plan.required[0],key=term&&wordMaskKey(term);
  const future=new Map(),limit=pool.lanes.length*2;
  // The foreground reader usually has the start of the table already.
  // Render it immediately while the workers fetch the next segments.
  let next=1;
  function start(seg){
    const entry=key&&idx.cache.get(key+seg.start);
    if(entry&&entry.scope===term.hidden?.blocked)return {mask:entry.mask.slice()};
    const {owner,slot}=pool.owners.get(seg);
    const ticket=++numberTicket;
    const pending=new Promise(resolve=>pool.pending.set(ticket,resolve));
    pool.lanes[owner].postMessage({op:'wordSearch',ticket,slot,start:seg.start,query});
    return pending;
  }
  return async k=>{
    // Consume results in the original source order even if a later disk
    // read finishes first. Keep the queue short when typing cancels a query.
    while(pool===numberPool&&next<segs.length&&next<k+limit){
      const seg=segs[next++];
      future.set(seg,start(seg));
    }
    const seg=segs[k],result=await future.get(seg);
    future.delete(seg);
    if(!result?.mask)return;
    const {mask,home,bytes}=result;
    if(home)mergeVisible(mask,home,seg,term.hidden.blocked);
    if(bytes!=null){
      requestedBytes+=bytes;
      if(key)keepDirectory(idx,key+seg.start,{weight:mask.byteLength+96,mask:mask.slice(),scope:term.hidden?.blocked});
    }
    return {seg,mask,none:!anyWords(mask),verify:false};
  };
}
function wordCondition(idx,{text,exact,groups}){
  let cond=idx.wordCondition;
  if(!cond||cond.chars!==text||cond.exact!==exact){
    cond=idx.wordCondition={chars:text,exact,cache:new WeakMap(),match:exact?v=>v===text:v=>v.includes(text)};
  }
  return {...cond,scan:true,groups:groups||[-1,-3,...idx.meta.ids,...(idx.meta.home?homeKeys:[])]};
}
// Start just the dictionary read while the preceding ticket is decoding.
// Each lane has at most two outstanding segments per search. The data
// is private to the ticket until the ordered queue consumes it.
async function readWordAhead({slot,start,query}){
  const idx=laneIndexes?.get(slot);
  if(!idx?.file.readRanges)return;
  const seg=idx.byStart.get(start);
  const batch=termRanges(idx,[seg],wordCondition(idx,query));
  const {jobs}=batch;
  if(!jobs.length||jobs.length>64)return;
  const slices=jobs.sort((a,b)=>a.at-b.at).map(({at,n})=>{
    checkIndex(at>=0&&n>0&&at+n<=idx.file.size);
    return idx.file.slice(at,at+n);
  });
  const bytes=new Uint8Array(await idx.file.readRanges(slices));
  let at=0;
  for(const job of jobs){
    job.apply(bytes.slice(at,at+job.n));at+=job.n;
  }
  batch.bytes=bytes.length;
  return batch;
}
async function wordMessage({slot,start,ticket,query,ahead}){
  const before=requestedBytes;
  lastDigitRequest=performance.now();
  const idx=laneIndexes.get(slot);
  try{
    const seg=idx.byStart.get(start);
    const {skip}=query,cond=wordCondition(idx,query),{groups}=cond;
    const stale=()=>ticket<=cancelledThrough;
    const batch=ahead&&await ahead;
    if(stale())return;
    const pending=primeTerms(idx,[seg],{...cond,stale,batch});
    if(pending)await pending;
    if(stale())return;
    const mask=new Uint32Array(Math.ceil(seg.n/32));
    let home;
    for(const group of groups){
      const found=readMatching(idx,seg,{...cond,group});
      if(!found)continue;
      const dest=skip?.has(group)?(home??=new Uint32Array(mask.length)):mask;
      for(let i=0;i<dest.length;i++)dest[i]|=found[i];
    }
    postMessage({ticket,mask,home,bytes:requestedBytes-before},home?[mask.buffer,home.buffer]:[mask.buffer]);
  }catch{
    // The caller repeats this segment on the main reader, including the
    // normal integrity checks, instead of returning an incomplete answer.
    postMessage({ticket});
  }finally{
    if(idx)idx.readAhead=null;
    lastDigitRequest=performance.now();
  }
}
