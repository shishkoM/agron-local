// Cross-table links, stored separately from the per-table indexes. Positions are in source order.
// A zero link means a standalone row. A group is a ring of 1-based positions,
// each pointing to its predecessor, so only its first row points forward.
let people=null;

function linkPeople(numbers,starts){
  // Two stable radix passes on 30-bit numbers. Avoid a Map of strings/objects
  // per person, and reuse the number buffer for the final 4-byte links.
  const n=numbers.length;
  let order=new Uint32Array(n),temp=new Uint32Array(n);
  const bins=new Uint32Array(32768);
  for(let i=0;i<n;i++)order[i]=i;
  for(const shift of [0,15]){
    bins.fill(0);
    for(let i=0;i<n;i++)bins[(numbers[i]>>>shift)&32767]++;
    for(let i=0,p=0;i<bins.length;i++){
      const count=bins[i];bins[i]=p;p+=count;
    }
    for(let i=0;i<n;i++){
      const row=order[i];
      temp[bins[(numbers[row]>>>shift)&32767]++]=row;
    }
    [order,temp]=[temp,order];
  }
  let lines=1;
  const removed=starts.map(()=>0);
  for(let p=0;p<n;){
    const first=order[p++],number=numbers[first];
    numbers[first]=0;
    if(!number)continue;
    let prev=first,count=1;
    while(p<n&&numbers[order[p]]===number){
      const row=order[p++],s=sourceAt(starts,row);
      // A repeated ID within a single table is not a cross-table match.
      if(prev>=starts[s]){numbers[row]=0;continue}
      numbers[row]=prev+1;prev=row;removed[s]++;count++;
    }
    if(prev!==first)numbers[first]=prev+1;
    lines=Math.max(lines,count);
  }
  return {starts,next:numbers,removed,lines};
}
function sourceAt(starts,row){
  let s=starts.length-1;
  while(starts[s]>row)s--;
  return s;
}
// Include source order, selected columns and file fingerprints in the key.
// Standalone rows need no payload when there are no cross-source matches.
async function peopleIdentity(tables,columns){
  const keys=[];
  for(const [s,t] of tables.entries())
    keys.push(t?[columns[s],t.identity||await indexIdentity(t)]:null);
  const hash=await crypto.subtle.digest('SHA-256',idxEncoder.encode(JSON.stringify(['people-1',keys])));
  return Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,'0')).join('');
}
function packPeople(identity,index,counts){
  const bytes=index.lines===1?new Uint8Array():new Uint8Array(index.next.buffer);
  return packPositions({kind:'people',identity,counts,total:index.next.length},bytes);
}
function packPositions(fields,bytes){
  const meta={...fields,version:2,crc:indexCheck(bytes),created:Date.now()};
  const doc=idxEncoder.encode(JSON.stringify(meta)),tail=new Uint8Array(16);
  const view=new DataView(tail.buffer);
  view.setUint32(0,doc.length,true);view.setUint32(4,indexCheck(doc),true);
  tail.set(idxEncoder.encode(indexMagic),8);
  return new Blob([indexMagic,bytes,doc,tail]);
}
// Each ring starts with its only forward edge. Every other edge must
// descend to an earlier source and terminate at that same head.
function restorePeople(file,identity,tables){
  const {meta,end}=indexHeader(file);
  if(meta.kind!=='people'||meta.version!==2||meta.identity!==identity)return;
  const {counts,total}=meta,starts=[],removed=tables.map(()=>0);
  checkIndex(Array.isArray(counts)&&counts.length===tables.length);
  let pos=0;
  for(const [s,t] of tables.entries()){
    starts.push(pos);
    if(!t){checkIndex(counts[s]==null);continue}
    checkIndex(Number.isSafeInteger(counts[s])&&counts[s]>=0&&(t.count==null||counts[s]===t.count));
    pos+=counts[s];
  }
  checkIndex(pos===total&&pos<=0xffffffff&&(end===8||end===8+4*total));
  const data=indexSlice(file,8,end-8);
  checkIndex(indexCheck(data)===meta.crc);
  const next=new Uint32Array(data.buffer);
  let lines=1,links=0;
  for(let i=0;i<next.length;i++){
    if(!next[i])continue;
    let row=next[i]-1;
    checkIndex(row!==i&&row<total);
    if(row<i){links++;continue}
    let n=1;
    while(row!==i){
      const s=sourceAt(starts,row),previous=next[row]-1;
      checkIndex(previous>=i&&previous<starts[s]);
      removed[s]++;n++;links--;row=previous;
    }
    lines=Math.max(lines,n);
  }
  checkIndex(links===0);
  return {index:{starts,next,removed,lines},counts};
}
async function buildPeople({ports,columns,files=[]}){
  const tables=await Promise.all(ports.map(p=>p?readSeed(p,false):null));
  let identity;
  try{identity=await peopleIdentity(tables,columns)}catch{}
  if(identity)for(const file of files){
    try{
      const restored=restorePeople(asFile(file),identity,tables);
      if(!restored)continue;
      postMessage({tag:'peopleReady',...restored,fromSaved:true},[restored.index.next.buffer]);
      return;
    }catch{} // An incomplete or damaged file is never used for browsing.
  }
  const starts=[],chunks=[],counts=columns.map(()=>null),anchors=[];
  let total=0;
  for(const [s,column] of columns.entries()){
    starts.push(total);
    if(column==null)continue;
    const table=await openSeed(tables[s]);
    const raw={qs:{},custom:[],building:true};
    try{
      for await(const {data,pos} of searchBlocks(table,[column],raw,{},true)){
        if(!data||pos!==total-starts[s])throw Error();
        const ids=new Uint32Array(data.length);
        for(let i=0;i<data.length;i++)ids[i]=identityNumber(data[i][column]);
        chunks.push(ids);total+=ids.length;
      }
      counts[s]=total-starts[s];
      if(table.count!=null&&table.count!==counts[s])throw Error();
      if(table.keySQL)anchors[s]=table.keys;
    }finally{if(table.db)await engine.close(table.db)}
  }
  const numbers=new Uint32Array(total);
  let at=0;
  for(const ids of chunks){numbers.set(ids,at);at+=ids.length}
  chunks.length=0;
  const index=linkPeople(numbers,starts);
  let file;
  if(identity)try{file=packPeople(identity,index,counts)}catch{}
  postMessage({tag:'peopleReady',index,counts,anchors,file},[index.next.buffer]);
}

// Build logical hit blocks without modifying the raw results used by the
// repeat/narrow caches. Filtered hits can originate in any member of a group.
function personHits(index,all=false){
  const list=[];
  list.people=index;
  let seen;
  let total=0,consumed=0;
  function include(row){
    const prev=index.next[row]-1;
    if(prev<0)return true;
    if(all)return prev>row;
    while(index.next[row]-1<row)row=index.next[row]-1;
    seen??=new Uint8Array(Math.ceil(index.next.length/8));
    const bit=1<<(row&7),byte=row>>>3;
    if(seen[byte]&bit)return false;
    seen[byte]|=bit;
    return true;
  }
  function add(block){
    const {s,pos,n,offsets}=block;
    const base=index.starts[s];
    let kept=null;
    if(index.columns[s]!=null&&(!all||index.removed[s])){
      for(let j=0;j<n;j++){
        const offset=offsets?offsets[j]:j;
        if(include(base+pos+offset)){
          if(kept)kept.push(offset);
        }else if(!kept){
          kept=Array.from({length:j},(_,k)=>offsets?offsets[k]:k);
        }
      }
    }
    if(kept?.length===0)return;
    const hit={s,pos,begin:total,n:kept?kept.length:n,offsets:kept?Uint16Array.from(kept):offsets};
    list.push(hit);total+=hit.n;
  }
  return {list,add,get total(){return total},sync(hits){
    while(consumed<hits.length)add(hits[consumed++]);
    return total;
  }};
}
function installPeople(index){
  people=index;
  if(!index)return;
  index.direct=index.columns.map((column,s)=>{
    if(column==null||!index.removed[s])return null;
    const view=personHits(index,true);
    for(let pos=0;pos<index.counts[s];pos+=8192)
      view.add({s,pos,n:Math.min(8192,index.counts[s]-pos)});
    return view.list;
  });
}

// A favorite keeps its original source key, but any of its linked rows
// can satisfy the active filters in the all-sources table.
function includeLinkedFavorites(favorites,index){
  for(const key of [...favorites]){
    const [s,i]=key.split(':').map(Number);
    if(index.columns[s]==null||i<0||i>=index.counts[s])continue;
    const id=index.starts[s]+i;
    if(!index.next[id])continue;
    for(let r=index.next[id]-1;r!==id;r=index.next[r]-1){
      const source=sourceAt(index.starts,r);
      favorites.add(source+':'+(r-index.starts[source]));
    }
  }
}

// Fetch additional records only for this viewport. Combine nearby reads and
// sort the members back into source order even if only a later source matched.
async function expandPeople(items,index){
  const {starts,next,columns}=index,requests=new Map();
  for(const item of items){
    if(columns[item.s]==null)continue;
    const id=starts[item.s]+item.i;
    if(!next[id])continue;
    const members=item.members=[{s:item.s,i:item.i,row:item.row}];
    for(let r=next[id]-1;r!==id;r=next[r]-1){
      const s=sourceAt(starts,r),member={s,i:r-starts[s]};
      members.push(member);
      if(!requests.has(s))requests.set(s,[]);
      requests.get(s).push(member);
    }
    members.sort((a,b)=>a.s-b.s);
  }
  await readMembers(requests);
  for(const item of items)if(item.members){
    const id=identityNumber(item.row[columns[item.s]]);
    if(!id||item.members.some(m=>!m.row||identityNumber(m.row[columns[m.s]])!==id))
      problem('הרשומות השתנו בזמן הקריאה. טענו שוב את הקובץ.');
  }
  return items;
}

async function readMembers(requests){
  for(const [s,need] of requests){
    need.sort((a,b)=>a.i-b.i);
    for(let j=0;j<need.length;){
      const start=need[j].i;
      let end=j+1;
      while(end<need.length&&need[end].i-need[end-1].i<=4&&need[end].i-start<128)end++;
      const data=await portion(collections[s],start,need[end-1].i-start+1);
      for(;j<end;j++)need[j].row=data[need[j].i-start];
    }
  }
}
