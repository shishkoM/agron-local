// Each index segment belongs to exactly one worker. Only masks cross back.
// The bounded full pass always consumes segments in source order. A
// separately marked sample of name matches may precede the first block.
let numberPool=null,parallelUnavailable=false,numberTicket=0;
function cancelNumbers(){
  if(typeof abortBatches==='function')abortBatches();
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
  // Reserve most logical CPUs for the UI, other processes and system I/O.
  const cores=navigator.hardwareConcurrency||4;
  const count=Math.min(indexes.every(i=>i.file.nativeBatch)?1:navigator.deviceMemory>=8?3:2,Math.max(1,Math.floor(cores/3)),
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
        text:{version,compact,ids,home,lex,quickPairs:idx.quick?.map.get('00')?.numeric}}));
      for(const seg of idx.meta.segments){
        const owner=next++%count,lane=lanes[owner];
        lane.total+=seg.n;
        const {start,n,digits,numbers,routes,parts}=seg;
        lane.segments.push({start,n,digits,numbers,routes,parts,fixedAges:seg.fixedAges});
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
function parallelNumbers(idx,plan,begin=0){
  if(!plan.numeric||!idx.file.localBase||plan.ranges)return;
  // Reuse the resident columns for multiple numeric terms. Limit queued
  // masks even for unusually long queries. Extra terms use the main reader.
  const pool=prepareNumberPool(),segments=idx.meta.segments;
  if(!pool||!pool.owners.has(segments[0]))return;
  plan.lanes=pool.lanes.length;
  const future=new Map();
  const terms=plan.digitTerms.slice(0,4),keys=terms.map(wordMaskKey);
  let next=begin;
  return async k=>{
    while(next<segments.length&&next<k+(k?2:1)*pool.lanes.length&&pool===numberPool){
      const seg=segments[next++],{owner,slot}=pool.owners.get(seg);
      const requests=[];
      terms.forEach((q,i)=>{
        const entry=keys[i]&&idx.cache.get(keys[i]+seg.start);
        if(entry&&entry.scope===q.hidden?.blocked)return;
        requests.push({i,quickPair:!!q.quickPair,quickSkip:q.quickSkip,raw:q.raw,alias:q.alias,field:q.field,phoneOnly:q.phoneOnly,anchor:q.anchor,age:q.age,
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
    for(const {i,mask,address,dense} of result.matches||[]){
      const q=terms[i];
      if(address)mergeVisible(mask,address,seg,q.hidden.blocked);
      const saved=q.quickPair?.get(seg);
      if(saved)for(let j=0;j<mask.length;j++)mask[j]|=saved[j];
      q.parallel=new Map([[seg,mask]]);
      q.denseSegment=dense?seg:null;
    }
  };
}
// Child workers never open a database or receive rows. They share the global
// memory budget and receive only the metadata for their disjoint segments.
// The launcher owns the packed numeric columns. A worker only receives
// the requested masks. An incomplete response must use the ordinary reader.
async function nativeNumbers(idx,seg,msg,stale){
  if(!idx.file.nativeDigits)return;
  const requests=msg.requests.filter(q=>!q.quickPair&&!q.age&&q.field==null&&
    (!q.anchor||q.phoneOnly&&q.anchor==='equal')&&
    (q.phoneOnly?/^\d{1,12}$/.test(q.alias):(!q.alias||q.alias===q.raw)&&/^\d{1,12}$/.test(q.raw)));
  if(!requests.length)return;
  const controller=new AbortController();
  // The other columns of this same request may read their own ranges
  // concurrently. Both keys are cancelled by the same integer ticket.
  const key=msg.ticket-.5;
  wordReads.set(key,controller);
  for(const q of requests)q.nativePending=true;
  try{
    const body=JSON.stringify(requests.map(q=>({terms:[q.phoneOnly?q.alias:q.raw],phone:!!q.phoneOnly,exact:q.anchor==='equal',skip:Array.from(q.skip||[]).filter(x=>x>=0)})));
    const response=await fetch(idx.file.localBase+'digits?i='+idx.file.slot+'&s='+seg.start,{
      method:'POST',headers:{'X-Index':'agron-v10'},body,signal:controller.signal});
    if(!response.ok||stale())return;
    const data=await response.arrayBuffer(),size=Math.ceil(seg.n/32);
    if(stale()||data.byteLength!==requests.length*size*4)return;
    msg.io=(msg.io||0)+data.byteLength;
    requests.forEach((q,i)=>{q.nativeMask=new Uint32Array(data,i*size*4,size)});
  }catch{}finally{wordReads.delete(key)}
}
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
          if((lex.raw||lex.len)>maxWordBytes)continue;
          unique.add(lex);
          if(!part.vector&&!nativeList(idx,part))headers+=part.info;
        }
        for(const part of seg.digits)digits+=seg.n*(part.width+1);
        for(const group of [seg,...seg.routes||[]])if(group.numbers?.length)
          digits+=seg.n*(10+(group.prefix?.length||0));
      }
      const size=Array.from(unique).reduce((n,lex)=>n+(lex.basis?lex.len:lex.raw||lex.len),headers);
      idx.keyRoom=size;
      textBytes+=idx.keyRoom;
      idx.keyBytes=new Map();idx.smallBytes=new Map();
    }
    // Share spare numeric space in proportion to the actual dictionary
    // sizes. Leave at least half the original budget for numeric columns.
    const room=Math.min(textBytes,budget*.30,Math.max(budget*.245,budget-digits));
    if(room<textBytes)for(const idx of laneIndexes.values())
      idx.keyRoom=Math.floor(idx.keyRoom*room/textBytes);
    // Keep compressed posting lists only with a large memory allowance.
    // They share the worker ceiling with numbers and dictionary bytes.
    let pageRoom=0;
    if(navigator.deviceMemory>=8&&msg.count>1){
      for(const idx of laneIndexes.values()){
        const bytes=idx.meta.segments.reduce((n,seg)=>n+Object.values(seg.parts)
          .reduce((sum,p)=>sum+(nativeList(idx,p)?0:p.len),0),0);
        idx.packed=new Map();
        idx.pageRoom=Math.min(bytes,Math.floor(budget*.35)-pageRoom);
        pageRoom+=idx.pageRoom;
      }
    }
    if(!collections.every(t=>t.indexFile.file.nativeBatch))warmDigits(msg.count,room+pageRoom);
    return;
  }
  if(msg.op==='wordSearch')return wordMessage(msg);
  const {ticket,slot,start}=msg;
  lastDigitRequest=performance.now();
  let syncBytes=0;
  try{
    const idx=laneIndexes.get(slot),seg=idx.byStart.get(start);
    const state={seg},buffers=[];
    // Send only the address hits separately. The parent owns the current
    // source selection and applies its conflict mask before unioning hits.
    const matches=[],stale=()=>ticket<=cancelledThrough;
    const native=idx.file.nativeDigits&&nativeNumbers(idx,seg,msg,stale);
    if(stale())return;
    for(const q of msg.requests){
      const hidden=q.skip?{skip:q.skip}:null,mask=new Uint32Array(Math.ceil(seg.n/32));
      state.denseField=false;
      // Count synchronous lookups before yielding to a word ticket.
      // The asynchronous batches report their own bytes on this request.
      const before=requestedBytes;
      const work=freeNumbers(idx,[state],{...q,hidden},new Map([[state,mask]]),stale,
        idx.file.readRanges?msg:null);
      syncBytes+=requestedBytes-before;
      if(work)await work;
      if(q.nativePending){
        await native;
        if(stale())return;
        if(q.nativeMask){
          for(let i=0;i<mask.length;i++)mask[i]|=q.nativeMask[i];
        }else{
          // A missing native page must cause a complete ordinary scan.
          q.nativePending=false;
          mask.fill(0);
          const extra=requestedBytes;
          const retry=freeNumbers(idx,[state],{...q,hidden},new Map([[state,mask]]),stale,msg);
          syncBytes+=requestedBytes-extra;
          if(retry)await retry;
        }
      }
      if(stale())return;
      buffers.push(mask.buffer);
      if(hidden?.address)buffers.push(hidden.address.buffer);
      matches.push({i:q.i,mask,address:hidden?.address,dense:state.denseField});
    }
    postMessage({ticket,bytes:syncBytes+(msg.io||0),matches},buffers);
  }catch{
    // Retry in the main reader so errors use its normal reporting path.
    if(ticket>cancelledThrough)postMessage({ticket,bytes:syncBytes+(msg.io||0)});
  }finally{lastDigitRequest=performance.now()}
}

// Only offload predicates whose entire text result is conclusive. Keep
// verification, mixed queries and intersection order in the original planner.
function wordRequest(meta,q){
  if(!meta.compact||q.verify)return;
  if(q.free&&(!q.raw||q.quickPair)&&q.chars&&q.groups?.length&&!q.nameTerm)return {text:q.chars,groups:q.groups,skip:q.hidden?.skip};
  if(q.nameTerm&&q.groups?.length)return {text:q.nameTerm,groups:q.groups};
  if(!q.free){
    if(q.special&&meta.segments.every(seg=>seg.parts[q.group]))
      return {text:q.typed,special:q.special,groups:[q.group]};
    if(!q.chars&&q.edge!=='missing'&&q.edge!=='blank'||!meta.segments.every(seg=>seg.parts[q.group]))return;
    return {text:q.chars,exact:q.exact,edge:q.edge,groups:[q.group]};
  }
  if(!q.raw||q.field!=null||q.groups)return;
  return {text:q.raw,skip:q.hidden?.skip};
}
function wordTicket(pool,seg,queries){
  const {owner,slot}=pool.owners.get(seg),ticket=++numberTicket;
  const pending=new Promise(resolve=>pool.pending.set(ticket,resolve));
  pool.lanes[owner].postMessage({op:'wordSearch',ticket,slot,start:seg.start,queries});
  return pending;
}
async function nameMasks(pool,idx,seg,words,keys,groups,anchor){
  const queries=[],masks=[];
  words.forEach((text,i)=>{
    const entry=idx.cache.get(keys[i]+seg.start);
    if(entry)masks[i]=entry.mask;
    // A preview requires both words. In the ordered pass only the
    // anchor is confined to names. Its partner might be in any field.
    else queries.push({i,text,groups,required:anchor==null||i===anchor});
  });
  if(queries.length){
    queries.sort((a,b)=>Number(b.required)-Number(a.required)||b.text.length-a.text.length);
    const result=await wordTicket(pool,seg,queries);
    if(!result)return;
    requestedBytes+=result.bytes||0;
    if(result.empty){
      // An absent anchor proves an empty intersection only. Never
      // cache a zero mask for a partner we did not actually search.
      const zero=new Uint32Array(Math.ceil(seg.n/32));
      return words.map(()=>zero);
    }
    if(!result.matches)return;
    for(const {i,mask} of result.matches){
      masks[i]=mask;
      // The ordered pass may already have queued the same segment.
      const key=keys[i]+seg.start;
      if(!idx.cache.has(key))keepDirectory(idx,key,{mask,weight:mask.byteLength+96});
    }
  }
  return masks;
}
// Probe both ends of the selected sources before traversing large general
// dictionaries. These masks are a subset of the free search, never a count
// or a complete result. Retain each finished mask for the exhaustive pass.
async function initialNameHits(sources,words,active,show,scanned){
  const local=typeof eligibleBatch==='function'&&sources.length&&sources.every(s=>eligibleBatch(collections[s].indexFile));
  const pool=local?null:prepareNumberPool(true);
  if(!local&&(!pool||pool.lanes.length<2))return;
  const queues=local?[[],[]]:pool.lanes.map(()=>[]),until=performance.now()+330;
  const sourcesWithNames=[];
  for(const s of sources){
    const idx=collections[s].indexFile;
    if(!idx?.meta.compact||!local&&!pool.owners.has(idx.meta.segments[0]))continue;
    const groups=nameGroups(idx.meta),segs=idx.meta.segments;
    if(!groups.length)continue;
    const keys=words.map(nameTerm=>wordMaskKey({nameTerm,groups}));
    sourcesWithNames.push({s,idx,segs,groups,keys});
  }
  // Interleave sources, including when both happen to start on the same lane.
  for(let j=0;sourcesWithNames.some(t=>t.segs.length>j);j++)for(const t of sourcesWithNames){
    const {idx,segs,groups}=t;
    if(j>=segs.length)continue;
    const seg=segs[j%2?segs.length-1-(j>>1):j>>1];
    if(seg===scanned)continue;
    if(!words.every(chars=>groups.some(id=>seg.parts[id]&&!skipTerms(idx,seg.parts[id],{chars}))))continue;
    queues[local?j%2:pool.owners.get(seg).owner].push({t,seg});
  }
  let winner;
  async function probe(queue){
    // The native full pass is already active. Probe only the two ends
    // of each source instead of serially searching the entire table twice.
    for(const {t,seg} of local?queue.slice(0,2*sourcesWithNames.length):queue){
      if(winner||!active()||!local&&numberPool!==pool||performance.now()>=until)return;
      const {s,idx,groups,keys}=t;
      let masks;
      if(local){
        const ctrl=new AbortController();
        batchReads.add(ctrl);
        try{
          const data=await readBatch(idx,[seg],words.map(text=>({text,groups})),ctrl);
          const n=Math.ceil(seg.n/32);
          masks=words.map((_,i)=>new Uint32Array(data,4*i*n,n));
        }catch{return}finally{batchReads.delete(ctrl)}
      }else masks=await nameMasks(pool,idx,seg,words,keys,groups);
      if(!active()||!masks)return;
      if(winner||!masks[0]||!masks[1])return;
      const hits=[];
      for(let j=0;j<masks[0].length&&hits.length<5;j++){
        for(let bits=masks[0][j]&masks[1][j];bits&&hits.length<5;bits&=bits-1){
          const offset=j*32+31-Math.clz32(bits&-bits);
          if(offset>=seg.n)break;
          const pos=logicalRow(idx.meta.omit||[],seg.start+offset);
          if(pos>=0)hits.push({s,pos,begin:hits.length,n:1});
        }
      }
      if(hits.length){
        winner=hits;
        // Start the SQLite read immediately, even if another lane is busy.
        if(show)await show(hits);
        return;
      }
    }
  }
  await Promise.all(queues.map(probe));
  return winner;
}
function parallelWords(idx,plan,begin=0){
  const {meta}=idx,segs=meta.segments;
  if(!idx.file.localBase||!meta.compact||segs.length<3||plan.ranges)return;
  const terms=[];
  const fields=plan.tests.flatMap(q=>q.any?q.any.flat():[q]);
  for(const q of [...fields,...plan.required,...plan.phrases||[]]){
    if(q.quickMask)continue;
    const request=wordRequest(meta,q);
    if(request)terms.push({q,request,key:wordMaskKey(q)});
    if(terms.length===8)break;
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
  // Even a one-word dictionary can require millions of address codes.
  // Its compressed byte count is a poor predictor of the scan cost.
  if(cold<(meta.total>=250000?524288:4*1048576)&&
    !(meta.total>=750000&&terms.some(t=>t.q.nameTerm||t.q.special||
      t.request.groups?.some(group=>segs.some(seg=>seg.parts[group]?.vector)))))return;
  const pool=prepareNumberPool();
  if(!pool||!pool.owners.has(segs[0]))return;
  plan.lanes=pool.lanes.length;
  const names=nameGroups(meta);
  for(const term of terms){
    const {request}=term;
    if(!request.groups&&names.length&&!names.some(id=>request.skip?.has(id))){
      term.nameKey=wordMaskKey({nameTerm:request.text,groups:names});
      term.rest=groups.filter(id=>!names.includes(id));
    }
    // An earlier proof may have read just one of two split name columns.
    if(names.length===2&&(term.nameKey||term.q.nameTerm&&term.q.groups.length===2)){
      term.split=names.map(id=>({
        key:wordMaskKey({nameTerm:request.text,groups:[id]}),
        rest:(request.groups||groups).filter(group=>group!==id)
      }));
    }
  }
  // If the remaining dictionaries lack a letter of one required word,
  // every hit MUST be in its name mask. When the other word already covers
  // all those rows we can prove the intersection without reading more pages.
  const narrow=terms.length===2&&terms.every(t=>t.nameKey&&/^[א-ת]{2,}$/.test(t.request.text));
  const words=terms.map(t=>t.request.text);
  const future=new Map(),limit=pool.lanes.length*2;
  let next=begin,misses=0;
  async function byName(seg,anchor){
    const fields=names.filter(id=>seg.parts[id]&&!skipTerms(idx,seg.parts[id],terms[anchor].q));
    if(!fields.length){
      const mask=new Uint32Array(Math.ceil(seg.n/32));
      return {matches:terms.map((_,i)=>({i,mask,complete:true}))};
    }
    const keys=words.map(nameTerm=>wordMaskKey({nameTerm,groups:fields}));
    const masks=await nameMasks(pool,idx,seg,words,keys,fields,anchor);
    if(!masks)return;
    const base=masks[anchor],other=masks[1-anchor];
    for(let j=0;j<base.length;j++)if(base[j]&~other[j]){
      misses++;
      return full(seg);
    }
    // A proof about the intersection is not an all-column answer for
    // either individual word. Keep it out of the reusable word cache.
    return {matches:masks.map((mask,i)=>({i,mask:mask.slice(),complete:true}))};
  }
  function start(seg){
    if(narrow&&misses<3&&!terms.some(t=>idx.cache.has(t.key+seg.start))){
      const anchor=terms.findIndex(t=>t.rest.every(id=>{
        const part=seg.parts[id];
        return !part||skipTerms(idx,part,t.q);
      }));
      if(anchor>=0)return byName(seg,anchor);
    }
    return full(seg);
  }
  function full(seg){
    const queries=[],cached=[],partial=[];
    terms.forEach(({q,key,request,nameKey,rest,split},i)=>{
      const entry=key&&idx.cache.get(key+seg.start);
      if(entry&&entry.scope===q.hidden?.blocked)cached.push({i,mask:entry.mask.slice(),complete:true});
      else{
        let prior=nameKey&&idx.cache.get(nameKey+seg.start);
        if(!prior&&split){
          const known=split.map(field=>idx.cache.get(field.key+seg.start));
          if(known[0]&&known[1]){
            const mask=known[0].mask.slice();
            for(let j=0;j<mask.length;j++)mask[j]|=known[1].mask[j];
            prior={mask};
            if(q.nameTerm){cached.push({i,mask,complete:true});return}
          }else if(known[0]||known[1]){
            const j=known[0]?0:1;
            prior=known[j];rest=split[j].rest;
          }
        }
        if(prior)partial[i]=prior.mask;
        // While scanning the whole table keep the raw name-column masks.
        // They can answer subsequent first/last/full filters independently.
        const retain=(nameKey||q.nameTerm)&&/^[א-ת]+$/.test(request.text)?names:null;
        // With a complete, required Hebrew token, an empty dictionary
        // result rules out the entire segment. A partial name mask or a
        // numeric alias must never participate in this shortcut.
        const required=!prior&&terms.every(t=>t.q.free&&t.q.raw&&t.q.field==null)&&
          /^[א-ת]+$/.test(q.raw)&&!request.groups;
        queries.push({i,...request,groups:prior?rest:request.groups,retain,required:!!required});
      }
    });
    if(!queries.length)return {matches:cached};
    if(queries.length>1)queries.sort((a,b)=>Number(b.required)-Number(a.required)||b.text.length-a.text.length);
    return wordTicket(pool,seg,queries).then(result=>{
      // The other terms are unknown, not empty. This is a proof about
      // the intersection alone. Do not populate any individual caches.
      if(result?.empty){
        const mask=new Uint32Array(Math.ceil(seg.n/32));
        return {bytes:result.bytes,matches:terms.map((_,i)=>({i,mask,complete:true}))};
      }
      for(const {i,mask,fields} of result?.matches||[]){
        for(const [group,field] of fields||[]){
          const key=wordMaskKey({nameTerm:terms[i].request.text,groups:[group]})+seg.start;
          if(!idx.cache.has(key))keepDirectory(idx,key,{mask:field,weight:field.byteLength+96});
        }
        const extra=partial[i];
        if(extra)for(let j=0;j<mask.length;j++)mask[j]|=extra[j];
      }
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
function wordCondition(idx,{text,exact,groups,edge,special}){
  const key=JSON.stringify([text,exact,edge,special]);
  idx.words??=new Map();
  let cond=idx.words.get(key);
  if(!cond){
    if(idx.words.size>=8)idx.words.delete(idx.words.keys().next().value);
    cond={chars:special?null:text,exact,edge,special,cache:new WeakMap(),
      match:special?specialMatch(special,text):fieldMatch(text,exact,edge)};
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
// Overlap local range reads and native decompression. Foreground numeric
// jobs, like dictionary jobs, are abortable at the next input change.
async function readDigitRanges(file,jobs,decode,request,stale){
  const controller=typeof AbortController==='function'?new AbortController():null;
  const {ticket}=request;
  if(controller)wordReads.set(ticket,controller);
  const running=[];
  try{
    for(const {slices,start,end} of rangeBatches(file,jobs)){
      if(stale())return;
      const data=new Uint8Array(await file.readRanges(slices,controller?.signal));
      if(stale())return;
      request.io=(request.io||0)+data.length;
      applyRanges(jobs,start,end,data);
      // Observe rejections now, even if another range is still in flight.
      if(decode.length)running.push(Promise.allSettled(decode.splice(0).map(run=>run())));
    }
    for(const batch of await Promise.all(running))for(const result of batch)
      if(result.status==='rejected')throw result.reason;
  }finally{if(controller)wordReads.delete(ticket)}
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
    let room=maxWordBytes;
    for(const [i,batch] of batches.entries()){
      batch.decoded=decoded;batch.posting=posting;batch.bytes=0;
      if(typeof DecompressionStream!=='function')continue;
      for(const [part] of batch.parts){
        const lex=idx.meta.lex[part.lex],input=dirs.get(lex.at);
        if(!input||!lex.raw||lex.raw>room||decoded.has(lex)||idx.keyBytes?.has(lex)||
           !directKeys(part,lex,conditions[i]))continue;
        room-=lex.raw;
        decoded.set(lex,null);
        work.push(dictionaryBytes(input,lex,idx).then(bytes=>{
          if(ticket<=cancelledThrough)return;
          decoded.set(lex,bytes);
        }));
      }
    }
    if(work.length)await Promise.all(work);
    batches[0].bytes=total;
    return batches;
  }finally{if(controller)wordReads.delete(ticket)}
}
// A direct request is useful only for large non-vector columns. If a
// table cannot fit on the launcher, or a request fails, take the standard
// path for that segment without treating a partial response as a result.
function nativeList(idx,part){
  return idx.file.nativeLists&&!part.vector&&part.size>=4096&&part.size<=2000000&&part.plain<=16777216;
}
async function fetchLists(idx,seg,ticket,lists,stale){
  const ctrl=new AbortController();
  wordReads.set(ticket,ctrl);
  try{
    const body=JSON.stringify(lists.map(({group,selected})=>({group,ids:selected})));
    const res=await fetch(idx.file.localBase+'lists?i='+idx.file.slot+'&s='+seg.start,{
      method:'POST',body,headers:{'X-Index':'agron-v10'},signal:ctrl.signal});
    if(!res.ok)throw Error();
    const bytes=new Uint8Array(await res.arrayBuffer()),dv=new DataView(bytes.buffer);
    if(stale())return;
    lists.bytes=bytes.length;
    let at=0;
    for(const {selected,dir} of lists){
      const pieces=[];
      for(let i=0;i<selected.length;i++){
        const size=dv.getUint32(at,true);at+=4;
        checkIndex(size>0&&at+size<=bytes.length);
        pieces.push(bytes.subarray(at,at+size));at+=size;
      }
      dir.pieces=pieces;
    }
    checkIndex(at===bytes.length);
  }catch{
    if(stale())return;
    idx.file.nativeLists=false;
    for(const {dir,part,dirs} of lists){
      delete dir.pieces;
      Object.assign(dir,postingDirectory(idx,part,dirs));
    }
  }finally{wordReads.delete(ticket)}
}
async function wordMessage({slot,start,ticket,queries,ahead}){
  const before=requestedBytes;
  lastDigitRequest=performance.now();
  const idx=laneIndexes.get(slot);
  try{
    const seg=idx.byStart.get(start),matches=[],buffers=[];
    const stale=()=>ticket<=cancelledThrough;
    const batches=ahead&&await ahead;
    // Fetch shared posting pages once for all words in this segment.
    // Each predicate still owns its list of matching dictionary entries.
    const jobs=[],lists=[],data=new Map(),collect=rangeCollector(jobs,8*1048576);
    const pages={data,add:(_,at,n)=>collect(data,at,n)},prepared=[];
    for(const [j,query] of queries.entries()){
      if(stale())return;
      const cond=wordCondition(idx,query),batch=batches?.[j];
      if(batch&&queries.length>1)batch.pages=pages;
      if(batch&&idx.file.nativeLists)batch.lists=lists;
      await primeTerms(idx,[seg],{...cond,stale,batch});
      if(stale())return;
      if(query.required&&queries.length>1&&idx.readAhead?.mayMatch===false){
        postMessage({ticket,bytes:requestedBytes-before,empty:true});
        return;
      }
      prepared.push({query,cond,readAhead:idx.readAhead});
    }
    const remote=lists.length&&fetchLists(idx,seg,ticket,lists,stale);
    if(jobs.length)gatherRanges(idx.file,jobs);
    // The next segment can resolve its dictionary ordinals while the
    // local reader is collecting these lists. Only the synchronous decode
    // touches readAhead. Restore it before a different ticket resumes.
    const used=requestedBytes-before;
    const deliver=()=>{
      if(stale())return;
      const prior=idx.readAhead,base=requestedBytes;
      try{
        for(const {query,cond,readAhead} of prepared){
          const {skip,i,retain}=query;
          idx.readAhead=readAhead;
          const fields=[];
          const mask=new Uint32Array(Math.ceil(seg.n/32));
          let home;
          for(const group of cond.groups){
            const found=readMatching(idx,seg,{...cond,group});
            if(retain?.includes(group)){
              const field=found||new Uint32Array(mask.length);
              fields.push([group,field]);buffers.push(field.buffer);
            }
            if(!found)continue;
            const dest=skip?.has(group)?(home??=new Uint32Array(mask.length)):mask;
            for(let k=0;k<dest.length;k++)dest[k]|=found[k];
          }
          buffers.push(mask.buffer);
          if(home)buffers.push(home.buffer);
          matches.push({i,mask,home,fields});
        }
        postMessage({ticket,matches,bytes:used+(remote?lists.bytes||0:0)+requestedBytes-base},buffers);
      }finally{idx.readAhead=prior}
    };
    if(remote){
      remote.then(deliver).catch(()=>{if(!stale())postMessage({ticket,bytes:used})});
    }else deliver();
  }catch{
    if(ticket>cancelledThrough)postMessage({ticket,bytes:requestedBytes-before});
  }finally{
    if(idx)idx.readAhead=null;
    lastDigitRequest=performance.now();
  }
}
