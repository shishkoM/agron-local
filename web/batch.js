// Conclusive AND queries can share a final mask. More complex plans
// retain one mask per predicate. Address visibility and row verification
// always belong to the currently selected merged view.
const batchReads=new Set();
function abortBatches(){
  for(const ctrl of batchReads)ctrl.abort();
  batchReads.clear();
}
function eligibleBatch(idx){
  return !!idx?.file?.nativeBatch&&!!idx.file.localBase&&idx.meta?.compact>=2;
}
function batchTerms(idx,plan){
  if(!eligibleBatch(idx)||plan.ranges)return;
  const {meta}=idx,terms=[],groups=quickGroups(meta);
  const fields=plan.tests.flatMap(q=>q.any?q.any.flat():[q]);
  for(const q of [...fields,...plan.required,...plan.phrases||[]]){
    if(q.quickMask||q.verify)continue;
    if(q.quickPair)return;
    if(q.field!=null){
      if(!q.blank&&!/^\d{1,12}$/.test(q.raw))return;
      if(!meta.segments.every(s=>s.digits.some(p=>p.column===q.field&&nativeDecimal(p)&&
        (q.age?p.decimal?.[3]===1:!p.decimal?.[3])&&(!p.decimal||p.decimal[2]===s.n))))return;
      terms.push({q,query:{field:q.field,text:q.raw,skip:[],age:q.age,edge:q.blank?'blank':q.anchor==='prefix'?'prefix':'',exact:q.anchor==='equal'}});
      continue;
    }
    if(q.special||q.edge==='missing'||q.edge==='blank'){
      const integer=!!q.special;
      if(integer&&(!['house','booth'].includes(q.special)||!/^\d{1,12}$/.test(q.typed)))return;
      if(!meta.segments.every(seg=>{
        const part=seg.parts[q.group];
        if(!part)return false;
        const chars=meta.lex[part.lex]?.chars;
        if(integer)return chars!=null&&/^[0-9]+$/.test(chars);
        return q.edge==='blank'||chars!=null&&/^[א-ת0-9 ]*$/.test(chars);
      }))return;
      terms.push({q,query:{text:integer?q.typed.replace(/^0+(?=\d)/,''):'',groups:[q.group],skip:[],edge:q.edge||'',integer}});
      continue;
    }
    const word=wordRequest(meta,q);
    const text=q.phoneOnly?q.alias:word?.text;
    if(!text||text.length>80||!/^[א-ת0-9a-z ]+$/.test(text))return;
    const digits=!!(q.phoneOnly||q.free&&q.raw&&/^\d{1,12}$/.test(q.raw));
    if(q.free&&q.raw&&!digits&&!/^[א-ת]+$/.test(q.raw))return;
    if(digits){
      if(!/^\d{1,12}$/.test(text)||!q.phoneOnly&&q.alias&&q.alias!==text)return;
      if(!meta.segments.every(seg=>seg.digits.every(part=>
        q.phoneOnly&&part.column!=='phone'&&part.column!=='both'||nativeDecimal(part)||
        // Uncompressed phone columns may be right-padded. Exact phone
        // predicates still need the original length-aware matcher.
        idx.file.nativeJoin&&!q.exact&&q.anchor!=='equal'&&!part.decimal&&part.column==='both'&&part.width<=12&&/^[0-9]+$/.test(part.chars))))return;
    }
    const use=q.phoneOnly?[]:word.groups||groups;
    if(use.length>96)return;
    if(meta.home&&use.some(k=>homeKeys.includes(k))){
      if(!meta.segments.every(seg=>use.every(k=>{
        const p=seg.parts[k];
        if(!p?.vector)return true;
        const chars=meta.lex[p.lex].chars;
        return chars!=null&&/^[א-ת0-9a-z ._:/@+-]*$/.test(chars)&&!/ /.test(text);
      })))return;
    }
    const skip=Array.from(word?.skip||[]);
    terms.push({q,query:{text,groups:use,skip,digits,phone:!!q.phoneOnly,exact:!!q.exact&&!q.edge||q.anchor==='equal',edge:q.edge||''}});
  }
  if(!idx.file.nativeDigits&&terms.some(t=>t.query.digits||t.query.field!=null))return;
  if(terms.length&&terms.length<=8)return terms;
}

function unpackBatch(data,n){
  if(data.byteLength>=n||data.byteLength%4||n%4)throw Error('invalid batch');
  const input=new Uint32Array(data),out=new Uint32Array(n/4);
  let at=0;
  for(let pos=0;pos<out.length;pos+=32){
    if(at===input.length)throw Error('incomplete batch');
    for(let b=input[at++];b;b&=b-1){
      const dest=pos+31-Math.clz32(b&-b);
      if(dest>=out.length||at===input.length)throw Error('invalid sparse word');
      out[dest]=input[at++];
    }
  }
  if(at!==input.length)throw Error('trailing data');
  return out.buffer;
}
async function readBatch(idx,segments,queries,controller,intersect=false){
  const stride=intersect?1+Number(queries.some(q=>q.skip?.length)):queries.reduce((n,q)=>n+1+Number(!!q.skip?.length),0);
  const n=segments.reduce((sum,seg)=>sum+4*Math.ceil(seg.n/32)*stride,0);
  const response=await fetch(idx.file.localBase+'batch?i='+idx.file.slot,{
    method:'POST',headers:{'X-Index':'agron-v10'},signal:controller.signal,
    body:JSON.stringify({start:segments[0].start,count:segments.length,terms:queries,intersect})});
  if(!response.ok)throw Error('batch unavailable');
  const data=await response.arrayBuffer();
  requestedBytes+=data.byteLength;
  if(response.headers.get('X-Mask')==='sparse')return unpackBatch(data,n);
  if(data.byteLength!==n)throw Error('incomplete batch');
  return data;
}

function localBatch(idx,plan){
  const terms=batchTerms(idx,plan);
  if(!terms)return;
  // Only conclusive AND predicates can share a final bitmap.
  // Never cache it as the answer for an individual word.
  const blocked=terms.find(t=>t.query.skip.length)?.q.hidden?.blocked;
  const join=!!idx.file.nativeJoin&&terms.length>1&&!plan.phrases?.length&&!plan.tests.some(q=>q.any)&&
    terms.length===plan.required.length+plan.tests.length&&
    terms.every(({q,query})=>!q.invert&&!q.age&&!q.phoneOnly&&
      (!query.skip.length||blocked&&q.hidden?.blocked===blocked));
  if(join)terms.sort((a,b)=>Number(a.query.digits||a.query.field!=null)-Number(b.query.digits||b.query.field!=null)||b.query.text.length-a.query.text.length);
  const queries=terms.map(t=>t.query),segs=idx.meta.segments;
  const ctrl=new AbortController();
  batchReads.add(ctrl);
  let next=0,at=0,data,end=0;
  const pending=[];
  function submit(){
    if(next>=segs.length||ctrl.signal.aborted)return;
    const start=next;
    next=Math.min(segs.length,next+(next?8:1));
    pending.push({end:next,run:readBatch(idx,segs.slice(start,next),queries,ctrl,join).catch(()=>null)});
  }
  plan.lanes=Math.min(3,segs.length);
  return {
    async prepare(k){
      if(k===end){
        while(pending.length<3&&next<segs.length&&!ctrl.signal.aborted)submit();
        const job=pending.shift();
        if(!job)return false;
        data=await job.run;
        if(!data)return false;
        end=job.end;at=0;
      }
      const seg=segs[k],size=Math.ceil(seg.n/32);
      if(join){
        const mask=new Uint32Array(data,at,size);
        at+=size*4;
        if(blocked){
          mergeVisible(mask,new Uint32Array(data,at,size),seg,blocked);
          at+=size*4;
        }
        plan.joined={seg,mask};
        return true;
      }
      for(const {q,query} of terms){
        const mask=new Uint32Array(data,at,size);
        at+=size*4;
        if(query.skip.length){
          const suppressed=new Uint32Array(data,at,size);
          mergeVisible(mask,suppressed,seg,q.hidden.blocked);
          at+=size*4;
        }
        if(q.age)fixedAgeMatches(seg,q.age,mask);
        q.prepared={seg,mask,complete:true};
      }
      return true;
    },
    close(){
      ctrl.abort();batchReads.delete(ctrl);plan.joined=null;
      for(const {q} of terms)q.prepared=null;
      pending.length=0;data=null;
    }
  };
}
