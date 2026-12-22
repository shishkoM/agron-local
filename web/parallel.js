// Each numeric segment belongs to exactly one worker. Only masks cross back.
// Prefetch a bounded window in parallel and consume it in table order so
// partial results never move around as workers finish at different times.
let numberPool=null,parallelUnavailable=false,numberTicket=0;
function cancelNumbers(){
  if(!numberPool)return;
  for(const resolve of numberPool.pending.values())resolve(null);
  numberPool.pending.clear();
}
function closeNumberPool(){
  if(!numberPool)return;
  for(const lane of numberPool.lanes)lane.terminate();
  cancelNumbers();numberPool=null;
}
function prepareNumberPool(){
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
      const lanes=groups.map(()=>({file:idx.file,segments:[],total:0}));
      for(const seg of idx.meta.segments){
        const owner=next++%count,lane=lanes[owner];
        lane.total+=seg.n;
        const {start,n,digits,numbers,routes}=seg;
        lane.segments.push({start,n,digits,numbers,routes});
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
      lane.postMessage({op:'digitInit',group,count});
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
let laneIndexes;
function numericMessage(msg){
  if(msg.op==='digitInit'){
    laneIndexes=new Map();
    collections=msg.group.map(({file,segments,total})=>{
      const idx={file:asFile(file),meta:{compact:true,total,segments},byStart:new Map(segments.map(s=>[s.start,s])),
        used:0,limit:Math.floor(24*1048576/msg.count/msg.group.length),cache:new Map()};
      laneIndexes.set(file.slot,idx);
      return {indexFile:idx};
    });
    warmDigits(msg.count);
    return;
  }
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
