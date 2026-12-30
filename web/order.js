// A column order stores source positions, never display strings. One order is
// shared by both directions, all result subsets and subsequent launches.
let orderGeneration=0,fullOrder=null,activeOrder=null;
function orderLayout(msg){
  let size=0,total=0;
  const group=msg.people&&msg.src<0?people:null;
  const starts=collections.map((t,s)=>{
    const base=size;
    if(inSourceScope(msg,s)){
      if(t.count==null)throw Error();
      size+=t.count;total+=t.count-(group?.removed[s]||0);
    }
    return base;
  });
  if(size>0xffffffff)throw Error();
  function head(s,i){
    if(group?.columns[s]==null)return starts[s]+i;
    let row=group.starts[s]+i;
    while(group.next[row]&&group.next[row]-1<row)row=group.next[row]-1;
    const first=sourceAt(group.starts,row);
    return starts[first]+row-group.starts[first];
  }
  return {starts,size,total,group,head};
}
function orderSources(msg){
  const sources=collections.map((_,s)=>s).filter(s=>inSourceScope(msg,s));
  if(msg.people&&msg.src<0&&msg.maps)sources.sort((a,b)=>Number(msg.maps[b].address!=null)-Number(msg.maps[a].address!=null));
  return sources;
}
async function orderIdentity(msg,layout){
  const parts=[];
  for(const [s,t] of collections.entries()){
    if(!inSourceScope(msg,s))continue;
    if(!t.file)return null;
    const fingerprint=t.indexFile?.meta.identity||await indexIdentity(t);
    parts.push([fingerprint,t.count,layout.group?.columns[s],msg.ids[s]]);
  }
  const sources=orderSources(msg);
  if(sources.some((s,i)=>i&&s<sources[i-1])||msg.kind==='address')parts.push(['home-1',sources]);
  if(layout.group?.rules?.length&&residenceFields.includes(msg.kind))
    parts.push(['residence-1',sources.map(s=>homeMapping(msg.maps[s]))]);
  const data=idxEncoder.encode(JSON.stringify(['order-1',parts,msg.field,msg.kind,!!layout.group,...(msg.kind==='age'?[new Date().toDateString()]:[])]));
  const digest=await crypto.subtle.digest('SHA-256',data);
  return Array.from(new Uint8Array(digest),x=>x.toString(16).padStart(2,'0')).join('');
}
function readOrder(file,identity,layout){
  const {meta,end}=indexHeader(file);
  if(meta.kind!=='order'||meta.version!==2||meta.identity!==identity)return;
  const {starts,total,size,head}=layout;
  checkIndex(meta.total===total&&Number.isInteger(meta.filled)&&meta.filled>=0&&meta.filled<=total);
  const order=readPositions(file,meta,end);
  checkIndex(order.length===total);
  const seen=new Uint8Array(Math.ceil(size/8));
  for(const row of order){
    checkIndex(row<size&&!(seen[row>>>3]&(1<<(row&7))));
    seen[row>>>3]|=1<<(row&7);
    const s=sourceAt(starts,row);
    checkIndex(head(s,row-starts[s])===row);
  }
  return {order,filled:meta.filled};
}
function orderValue(text,kind){
  if(!hasCellValue(text))return '';
  if(kind==='number'&&identityNumber(text))return String(identityNumber(text));
  if(kind==='born'||kind==='death'){
    const date=parseDate(text);
    if(date)return String(date.getFullYear()*10000+100*(date.getMonth()+1)+date.getDate());
  }
  return norm(text);
}
// Reuse the existing row lists for common columns. Sorting a low-cardinality
// field or a numeric identity does not require retrieving the source records.
function orderFromIndex(table,column,kind,add,m){
  const idx=table.indexFile;
  if(!idx||idx.meta.version<2||kind==='person'||kind==='age'||kind==='address')return false;
  const {segments,omit}=idx.meta;
  if(omit?.length){
    const emit=add;
    add=(pos,v)=>{const row=logicalRow(omit,pos);if(row>=0)emit(row,v)};
  }
  if(m?.address!=null&&homeFields.includes(kind)){
    if(!sameHome(idx.meta.home,m))return false;
    for(const seg of segments){
      const {codes,labels}=indexDirectory(idx,seg.parts[homeGroups[kind]]);
      for(let i=0;i<seg.n;i++)add(seg.start+i,labels[codes[i]]);
    }
    return true;
  }
  if(idx.meta.populated?.[column]===false&&!omit?.length){
    for(let i=0;i<table.count;i++)add(i,'');
    return true;
  }
  if(kind==='number'&&idx.meta.numberColumn===column&&segments.every(s=>s.numbers&&!s.formatted)){
    for(const seg of segments){
      const codes=new Uint32Array(seg.n);
      gatherRanges(idx.file,seg.numbers.map(p=>({at:p.at,n:p.len,apply:bytes=>{
        for(const v of decodeNumbers(p,bytes)){
          const row=v%idStride;
          checkIndex(Number.isInteger(row)&&row>=0&&row<seg.n);
          codes[row]=Math.floor(v/idStride);
        }
      }})));
      for(let i=0;i<seg.n;i++)add(seg.start+i,codes[i]?String(codes[i]).slice(1):'');
    }
    return true;
  }
  if(!segments.every(s=>s.parts[column]?.size<=512))return false;
  for(const seg of segments){
    const part=seg.parts[column],dir=indexDirectory(idx,part);
    const ids=new Uint16Array(seg.n),mask=new Uint32Array(Math.ceil(seg.n/32));
    for(let k=0;k<part.size;k++){
      mask.fill(0);
      readCompactTerms(idx,seg,part,dir,[k],mask);
      for(let w=0;w<mask.length;w++){
        for(let bits=mask[w];bits;bits&=bits-1)ids[w*32+31-Math.clz32(bits&-bits)]=k;
      }
    }
    for(let i=0;i<seg.n;i++)add(seg.start+i,dir.names[ids[i]]);
  }
  return true;
}
async function buildOrder(msg,layout,valid){
  const {size,total,head,starts}=layout;
  const keys=new Array(size),order=new Uint32Array(total),now=new Date();
  let dictionary=new Map();
  let n=0,last=performance.now();
  for(const s of orderSources(msg)){
    const table=collections[s],m=msg.maps?.[s];
    const ids=msg.ids[s].filter(i=>i!=null);
    const blocked=residenceFields.includes(msg.kind)&&layout.group?.blocked?.[s];
    const add=(i,text)=>{
      const row=head(s,i);
      if(row===starts[s]+i)order[n++]=row;
      // Source order is also the order of stacked values in the table.
      if(!keys[row]&&text&&!isBlocked(blocked,i)){
        const key=keys[row]=orderValue(text,msg.kind);
        if(dictionary&&key){
          dictionary.set(key,0);
          if(dictionary.size>50000)dictionary=null;
        }
      }
    };
    if(!ids.length){
      const text=msg.kind==='source'?norm(table.label):'';
      for(let i=0;i<table.count;i++)add(i,text);
      continue;
    }
    if(orderFromIndex(table,ids[0],msg.kind,add,m))continue;
    const raw={qs:{},custom:[],building:true};
    for await(const {data,pos} of searchBlocks(table,ids,raw,{},true)){
      if(!valid())return;
      for(let j=0;j<data.length;j++){
        const row=data[j];
        add(pos+j,msg.kind==='address'?cleanAddress(row[ids[0]]):
          m?.address!=null&&homeFields.includes(msg.kind)?readHome(row,m)[msg.kind]:
          msg.kind==='age'?calculatedAge(row,msg.maps[s],now):msg.kind==='person'?displayName(row,msg.maps[s]):row[ids[0]]);
      }
      if(performance.now()-last>80){
        postMessage({tag:'orderProgress',request:msg.request,n:starts[s]+pos+data.length,size});
        await waitTick();last=performance.now();
      }
    }
  }
  checkIndex(n===total);
  const compare=new Intl.Collator('he',{numeric:true,sensitivity:'base'}).compare;
  if(dictionary){
    const words=Array.from(dictionary.keys()).sort(compare);
    words.forEach((w,i)=>dictionary.set(w,i));
    for(const id of order)keys[id]=keys[id]?dictionary.get(keys[id])+1:0;
    order.sort((a,b)=>(keys[a]||Infinity)-(keys[b]||Infinity));
  }else if(msg.kind==='number'&&order.every(i=>!keys[i]||/^\d{1,9}$/.test(keys[i]))){
    order.sort((a,b)=>(+(keys[a]||Infinity))-(+(keys[b]||Infinity)));
  }else order.sort((a,b)=>{
    const x=keys[a],y=keys[b];
    return x===y?0:!x?y?1:0:!y?-1:compare(x,y);
  });
  let filled=total;
  while(filled&&!keys[order[filled-1]])filled--;
  return {order,filled};
}
function selectOrder(full,layout,hits,n){
  const mask=new Uint8Array(Math.ceil(layout.size/8));
  for(const {s,pos,offsets,n} of hits){
    for(let k=0;k<n;k++){
      const id=layout.head(s,pos+(offsets?offsets[k]:k));
      mask[id>>>3]|=1<<(id&7);
    }
  }
  let count=0,filled=0;
  const order=new Uint32Array(n);
  for(let j=0;j<full.order.length;j++){
    const id=full.order[j];
    if(mask[id>>>3]&(1<<(id&7))){
      order[count++]=id;
      if(j<full.filled)filled++;
    }
  }
  checkIndex(count===n);
  return {order,filled};
}
async function sortSheet(msg,token){
  const valid=()=>token===orderGeneration;
  const {request}=msg;
  try{
    const layout=orderLayout(msg);
    const identity=await orderIdentity(msg,layout);
    let result=identity&&fullOrder?.identity===identity?fullOrder:null;
    let file,fromSaved=false;
    if(!result&&identity)for(const f of msg.files){
      if(f.localBase&&!f.name.startsWith('agron-order-'+identity.slice(0,16)+'-'))continue;
      try{result=readOrder(asFile(f),identity,layout)}catch{}
      if(result){fromSaved=true;break}
    }
    if(!result){
      result=await buildOrder(msg,layout,valid);
      if(!valid()||!result)return;
      if(identity&&!msg.sources)try{
        file=packPositions({kind:'order',identity,total:layout.total,filled:result.filled},new Uint8Array(result.order.buffer));
      }catch{}
    }
    if(!valid())return;
    fullOrder={...result,identity};
    const view=msg.direct?result:selectOrder(result,layout,results,msg.n);
    checkIndex(view.order.length===msg.n);
    activeOrder={...view,layout,request,src:msg.src};
    postMessage({tag:'orderReady',request,file,fromSaved});
  }catch{if(valid())postMessage({tag:'orderFailed',request})}
}
async function sortedWindow(msg){
  const {order,layout,src,filled}=activeOrder;
  checkIndex(activeOrder.request===msg.order);
  const data=[];
  for(let j=msg.start;j<Math.min(msg.start+msg.limit,order.length);j++){
    const row=order[msg.desc&&j<filled?filled-1-j:j];
    const s=src<0?sourceAt(layout.starts,row):src;
    data.push({s,i:row-layout.starts[s]});
  }
  // Fetch nearby rows together even when the column is sorted backwards.
  const requests=new Map();
  for(const item of data){
    if(!requests.has(item.s))requests.set(item.s,[]);
    requests.get(item.s).push(item);
  }
  await readMembers(requests);
  if(layout.group)await expandPeople(data,layout.group);
  return data;
}
