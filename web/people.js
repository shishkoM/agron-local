// Cross-table links, stored separately from the per-table indexes. Positions are in source order.
// A zero link means a standalone row. A group is a ring of 1-based positions,
// each pointing to its predecessor, so only its first row points forward.
let people=null,allPeople=null;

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
async function peopleIdentity(tables,columns,profile=null){
  const keys=[];
  for(const [s,t] of tables.entries())
    keys.push(t?[columns[s],t.identity||await indexIdentity(t)]:null);
  const hash=await crypto.subtle.digest('SHA-256',idxEncoder.encode(JSON.stringify(profile?['people-home-1',keys,profile]:['people-1',keys])));
  return Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,'0')).join('');
}
// A bit marks an older row whose address must be ignored when a particular
// complete-address source is also selected. Reuse the same masks for all
// selections and keep the original rows available in single-source views.
function homePairs(columns,maps){
  const pairs=[];
  for(const [full,m] of maps.entries()){
    if(columns[full]==null||m.address==null)continue;
    for(const [split,other] of maps.entries()){
      if(columns[split]!=null&&other.address==null&&residenceFields.some(k=>other[k]!=null))
        pairs.push([full,split]);
    }
  }
  return pairs;
}
async function fillHomeRules(index,counts,tables,maps,pairs){
  index.rules=[];
  if(index.lines<2||!pairs.length)return;
  async function visit(s,accept){
    const t=await openSeed({...tables[s]}),m=maps[s];
    const ids=[...new Set(homeMapping(m).filter(i=>i!=null))];
    const raw={qs:{},custom:[],building:true};
    let count=0;
    try{
      for await(const {pos,data} of searchBlocks(t,ids,raw,{},true)){
        if(pos!==count||!data)throw Error();
        for(const row of data){
          if(index.next[index.starts[s]+count])accept(count,row);
          count++;
        }
      }
      checkIndex(count===counts[s]);
    }finally{if(t.db)await engine.close(t.db)}
  }
  for(const full of new Set(pairs.map(p=>p[0]))){
    // Per-column IDs compare normalized strings exactly, without retaining
    // source rows or relying on hash equality for addresses.
    const dict=homeFields.map(()=>new Map());
    const codes=homeFields.map(()=>new Uint32Array(counts[full]));
    await visit(full,(i,row)=>{
      const a=readHome(row,maps[full]);
      if(!a.address)return;
      for(let j=0;j<homeFields.length;j++){
        const k=homeFields[j],key=homeKey(k,a[k]);
        if(!key){codes[j][i]=1;continue}
        const d=dict[j];
        if(!d.has(key))d.set(key,d.size+2);
        codes[j][i]=d.get(key);
      }
    });
    for(const [from,split] of pairs){
      if(from!==full)continue;
      const bits=new Uint32Array(Math.ceil(counts[split]/32));
      await visit(split,(i,row)=>{
        const start=index.starts[split]+i;
        for(let id=index.next[start]-1;id!==start;id=index.next[id]-1){
          const at=id-index.starts[full];
          if(at<0||at>=counts[full])continue;
          if(!codes[0][at])return;
          const other=readHome(row,maps[split]);
          for(let j=0;j<homeFields.length;j++){
            const k=homeFields[j],code=codes[j][at],key=homeKey(k,other[k]);
            if(k==='apartment'&&(code===1||!key))continue;
            if(code!==dict[j].get(key)){bits[i>>>5]|=1<<(i&31);break}
          }
          return;
        }
      });
      index.rules.push({full,split,bits});
    }
  }
}
function blockedHomes(index){
  const blocked=[];
  for(const {full,split,bits} of index.rules||[]){
    if(index.columns[full]==null||index.columns[split]==null)continue;
    if(!bits.some(Boolean))continue;
    if(!blocked[split])blocked[split]=bits.slice();
    else for(let i=0;i<bits.length;i++)blocked[split][i]|=bits[i];
  }
  return blocked;
}
function isBlocked(bits,i){return !!(bits&&(bits[i>>>5]&(1<<(i&31))))}

function packPeople(identity,index,counts){
  // A forward edge is redundant: every later member already points back.
  const rules=index.rules||[],total=index.next.length;
  const next=new Uint32Array(index.lines===1?0:total+rules.reduce((n,r)=>n+r.bits.length,0));
  if(index.lines>1)for(let i=0;i<total;i++)if(index.next[i]<=i+1)next[i]=index.next[i];
  let start=total;
  const pairs=rules.map(({full,split,bits})=>{
    next.set(bits,start);start+=bits.length;
    return [full,split];
  });
  return packPositions({kind:'people',identity,counts,total,backward:true,pairs},new Uint8Array(next.buffer));
}
function packPositions(fields,bytes){
  let payload=bytes,plain=0;
  if(bytes.length){
    const packed=packVector(new Uint32Array(bytes.buffer,bytes.byteOffset,bytes.length/4));
    const [data]=packed.length<256*1048576?compactBytes(packed):[packed];
    if(data.length<bytes.length){payload=data;plain=packed.length}
  }
  const meta={...fields,version:2,crc:indexCheck(payload),plain,created:Date.now()};
  const doc=idxEncoder.encode(JSON.stringify(meta)),tail=new Uint8Array(16);
  const view=new DataView(tail.buffer);
  view.setUint32(0,doc.length,true);view.setUint32(4,indexCheck(doc),true);
  tail.set(idxEncoder.encode(indexMagic),8);
  return new Blob([indexMagic,payload,doc,tail]);
}
function readPositions(file,meta,end,native=false){
  const data=indexSlice(file,8,end-8);
  checkIndex(indexCheck(data)===meta.crc);
  if(!meta.plain){
    checkIndex(!data.length||data.length===meta.total*4);
    return new Uint32Array(data.buffer);
  }
  checkIndex(meta.plain>=data.length&&meta.plain<=meta.total*4+Math.ceil(meta.total/256));
  if(native&&meta.plain>data.length&&meta.plain>=262144&&meta.plain<268435456)
    return inflateKeys(data,meta.plain,undefined,268435455).then(bytes=>unpackVector(bytes,meta.total));
  return unpackVector(meta.plain===data.length?data:unpackBytes(data,meta.plain),meta.total);
}
// Each ring starts with its only forward edge. Every other edge must
// descend to an earlier source and terminate at that same head.
function restorePeople(file,identity,tables,pairs=[],native=false){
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
  checkIndex(pos===total&&pos<=0xffffffff);
  const saved=meta.pairs||[];
  checkIndex(Array.isArray(saved)&&(!saved.length||JSON.stringify(saved)===JSON.stringify(pairs)));
  const size=total+saved.reduce((n,[,s])=>n+Math.ceil(counts[s]/32),0);
  const payload=readPositions(file,{...meta,total:size},end,native);
  const finish=data=>restoreRings(data,meta,starts,removed,saved,pairs,size);
  return payload instanceof Uint32Array?finish(payload):Promise.resolve(payload).then(finish);
}
function restoreRings(payload,meta,starts,removed,saved,pairs,size){
  const {counts,total}=meta;
  checkIndex(!payload.length&&!saved.length||payload.length===size&&saved.length===pairs.length);
  const next=payload.subarray(0,total),rules=[];
  let at=total;
  for(const [full,split] of saved){
    const end=at+Math.ceil(counts[split]/32);
    rules.push({full,split,bits:payload.subarray(at,end)});at=end;
  }
  const sources=counts.map((n,s)=>n==null?-1:s).filter(s=>s>=0);
  if(meta.backward&&sources.length===2&&next.length){
    // Every legal edge goes from the second table into an unused slot
    // of the first. Validate and close each pair on the same pass.
    const second=sources[1],boundary=starts[second];
    let links=0,invalid=0;
    for(let i=0;i<boundary;i++)invalid|=next[i];
    checkIndex(!invalid);
    for(let i=boundary;i<total;i++){
      const previous=next[i];
      if(!previous)continue;
      checkIndex(previous<=boundary&&!next[previous-1]);
      next[previous-1]=i+1;links++;
    }
    removed[second]=links;
    return {index:{starts,next,removed,lines:links?2:1,rules},counts};
  }
  if(meta.backward)for(let i=0;i<next.length;i++){
    if(!next[i])continue;
    const previous=next[i]-1;
    checkIndex(previous<starts[sourceAt(starts,i)]);
    let head=previous;
    while(next[head]&&next[head]-1<head)head=next[head]-1;
    checkIndex((next[head]||head+1)===previous+1);
    next[head]=i+1;
  }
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
  return {index:{starts,next,removed,lines,rules},counts};
}
// When a new source is added, decode just the ID pages of unchanged tables.
// Formatted identities need the original spelling, so fall back to a single
// projected column for such tables or when a page fails its checksum.
function indexedIdentities(t,column){
  if(!t.companion)return;
  const file=asFile(t.companion),meta=readIndex(file);
  if(t.leadingHeader&&t.beforeHeader&&meta.identity===t.beforeHeader&&meta.total===t.count+1&&meta.compact)
    trimLeadingHeader(meta,t.identity);
  if(meta.identity!==t.identity||meta.numberColumn!==column||meta.total!==t.count||
     !meta.segments.every(s=>s.numbers&&!s.formatted))return;
  const ids=new Uint32Array(meta.total);
  for(const seg of meta.segments){
    gatherRanges(file,seg.numbers.map(p=>({at:p.at,n:p.len,apply:b=>{
      for(const v of decodeNumbers(p,b)){
        const local=v%idStride,code=Math.floor(v/idStride);
        checkIndex(Number.isInteger(local)&&local<seg.n);
        const pos=meta.omit?logicalRow(meta.omit,seg.start+local):seg.start+local;
        if(pos>=0)ids[pos]=code-10**Math.floor(Math.log10(code));
      }
    }})));
  }
  return ids;
}
async function buildPeople({ports,columns,maps=[],files=[]}){
  const tables=await Promise.all(ports.map(p=>p?readSeed(p,false):null));
  const pairs=homePairs(columns,maps),profile=pairs.length?maps.map(homeMapping):null;
  let identity,previous;
  try{
    identity=await peopleIdentity(tables,columns,profile);
    if(profile)previous=await peopleIdentity(tables,columns);
  }catch{}
  if(identity)for(const key of [identity,previous]){
    if(!key)continue;
    for(const file of files){
      let restored;
      try{restored=await restorePeople(asFile(file),key,tables,key===identity?pairs:[],true)}catch{continue}
      if(!restored)continue;
      const {index,counts}=restored;
      if(key===identity){
        postMessage({tag:'peopleReady',...restored,fromSaved:true},[index.next.buffer]);
      }else{
        postMessage({tag:'peoplePhase',phase:'address'});
        await fillHomeRules(index,counts,tables,maps,pairs);
        const packed=packPeople(identity,index,counts);
        postMessage({tag:'peopleReady',...restored,file:packed,reused:columns.filter(c=>c!=null).length},[index.next.buffer]);
      }
      return;
    }
  }
  postMessage({tag:'peoplePhase',phase:'build'});
  const starts=[],chunks=[],counts=columns.map(()=>null),anchors=[];
  let total=0,reused=0;
  for(const [s,column] of columns.entries()){
    starts.push(total);
    if(column==null)continue;
    let existing;
    try{existing=indexedIdentities(tables[s],column)}catch{}
    if(existing){
      chunks.push(existing);counts[s]=existing.length;total+=existing.length;reused++;continue;
    }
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
  await fillHomeRules(index,counts,tables,maps,pairs);
  let file;
  if(identity)try{file=packPeople(identity,index,counts)}catch{}
  postMessage({tag:'peopleReady',index,counts,anchors,file,reused},[index.next.buffer]);
}

// Build logical hit blocks without modifying the raw results used by the
// repeat/narrow caches. Filtered hits can originate in any member of a group.
function personHits(index,all=false,ordered=false){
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
  // With exactly two sources the earlier matching rows are the complete
  // duplicate test for the later source. Store source hits, not group IDs.
  // Keep the general ring walk for other layouts and non-source-order hits.
  const pair=ordered&&!all?index.columns.flatMap((column,s)=>column==null?[]:[s]):[];
  const fast=pair.length===2&&index.starts[pair[0]]===0;
  let prior,firstCount=0;
  function append(block){
    const {s,pos,n}=block;
    if(block.begin===total)list.push(block);
    else if(block.bits)list.push(maskBlock(s,pos,total,block.bits,n));
    else list.push({s,pos,n,begin:total,offsets:block.offsets});
    total+=n;
  }
  function addPair(block){
    const {s,pos,n,bits}=block;
    if(s===pair[0]){
      prior??=new Uint32Array(Math.ceil(index.starts[pair[1]]/32));
      firstCount+=n;
      if(bits&&!(pos&31)){
        const from=pos>>>5;
        for(let j=0;j<bits.length;j++)prior[from+j]|=bits[j];
      }else if(!bits&&!block.offsets&&!(pos&31)&&!(n&31)){
        prior.fill(-1,pos>>>5,(pos+n)>>>5);
      }else{
        const offsets=block.offsets;
        for(let j=0;j<n;j++){
          const i=pos+(offsets?offsets[j]:j);
          prior[i>>>5]|=1<<(i&31);
        }
      }
      append(block);return;
    }
    if(!firstCount){append(block);return}
    const from=index.starts[s]+pos,next=index.next;
    const full=firstCount===index.starts[s];
    if(bits||!block.offsets&&n<=65536){
      const keep=bits?bits.slice():new Uint32Array(Math.ceil(n/32)).fill(-1);
      if(!bits&&(n&31))keep[keep.length-1]>>>=32-(n&31);
      let count=n;
      for(let j=0;j<keep.length;j++){
        let b=keep[j],left=b;
        const base=from+(j<<5);
        while(b){
          const bit=b&-b,p=next[base+31-Math.clz32(bit)]-1;
          if(p>=0&&(full||prior[p>>>5]&(1<<(p&31)))){left^=bit;count--}
          b^=bit;
        }
        keep[j]=left;
      }
      if(count===n)append(block);
      else if(count){list.push(maskBlock(s,pos,total,keep,count));total+=count}
      return;
    }
    const offsets=block.offsets;
    let kept=null,count=0;
    for(let j=0;j<n;j++){
      const offset=offsets?offsets[j]:j,p=next[from+offset]-1;
      if(p>=0&&(full||prior[p>>>5]&(1<<(p&31)))){
        if(!kept){
          kept=n>65536?new Uint32Array(n):new Uint16Array(n);
          for(let k=0;k<j;k++)kept[k]=offsets?offsets[k]:k;
        }
      }else{
        if(kept)kept[count]=offset;
        count++;
      }
    }
    if(!kept)append(block);
    else if(count){list.push({s,pos,n:count,begin:total,offsets:kept.slice(0,count)});total+=count}
  }
  function add(block){
    if(index.columns[block.s]==null){append(block);return}
    if(fast)return addPair(block);
    const {s,pos,n,offsets}=block;
    const base=index.starts[s];
    let kept=null;
    if(index.columns[s]!=null&&(!all||index.removed[s])){
      for(let j=0;j<n;j++){
        const offset=offsets?offsets[j]:j;
        if(include(base+pos+offset)){
          if(kept)kept.push(offset);
        }else if(!kept){
          kept=new Array(j);
          for(let k=0;k<j;k++)kept[k]=offsets?offsets[k]:k;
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
function installPeople(index,projected=false){
  if(!projected)allPeople=index;
  people=index;
  if(!index||index.direct)return;
  index.blocked=blockedHomes(index);
  // A filtered search uses the saved rings directly. Build the unfiltered
  // scroll offsets only up to the window the user actually visits.
  index.direct=index.columns.map((column,s)=>column==null||!index.removed[s]?null:
    {pos:0,view:personHits(index,true)});
}
async function peopleWindow(index,s,end,guard){
  const cursor=index.direct[s],count=index.counts[s];
  while(cursor.pos<count&&cursor.view.total<end){
    if(guard&&!await guard())return;
    const n=Math.min(8192,count-cursor.pos);
    cursor.view.add({s,pos:cursor.pos,n});
    cursor.pos+=n;
  }
  return cursor.view.list;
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
async function expandPeople(items,index,guard){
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
  if(await readMembers(requests,guard)===false)return [];
  for(const item of items)if(item.members){
    const id=identityNumber(item.row[columns[item.s]]);
    if(!id||item.members.some(m=>!m.row||identityNumber(m.row[columns[m.s]])!==id))
      problem('הרשומות השתנו בזמן הקריאה. טענו שוב את הקובץ.');
  }
  return items;
}

async function readMembers(requests,guard){
  for(const [s,need] of requests){
    need.sort((a,b)=>a.i-b.i);
    if(collections[s].tree){
      const rows=await sparseRows(collections[s],need.map(m=>m.i));
      if(rows){for(let j=0;j<need.length;j++)need[j].row=rows[j];continue}
    }
    for(let j=0;j<need.length;){
      if(guard&&!await guard())return false;
      const start=need[j].i;
      let end=j+1;
      while(end<need.length&&need[end].i-need[end-1].i<=4&&need[end].i-start<128)end++;
      const data=await portion(collections[s],start,need[end-1].i-start+1);
      for(;j<end;j++)need[j].row=data[need[j].i-start];
    }
  }
}

// Project the existing rings onto a subset of sources. Even when the first
// member is hidden, the surviving rows form one ring in original source order.
// Never copy cell values, read databases, or save an index per combination.
function projectPeople(index,sources){
  const enabled=new Set(sources);
  const columns=index.columns.map((c,s)=>enabled.has(s)?c:null);
  if(columns.filter(c=>c!=null).length<2)return null;
  let size=0,lines=1;
  const starts=index.counts.map((n,s)=>{
    const base=size;
    if(columns[s]!=null)size+=n;
    return base;
  });
  const next=new Uint32Array(size),removed=columns.map(()=>0);
  for(let i=0;i<index.next.length;i++){
    if(index.next[i]<=i+1)continue;
    let first=-1,prev=-1,prevSource,count=0;
    for(let row=index.next[i]-1;;row=index.next[row]-1){
      const s=sourceAt(index.starts,row);
      if(columns[s]!=null){
        const pos=starts[s]+row-index.starts[s];
        if(first<0)first=pos;
        else{next[prev]=pos+1;removed[prevSource]++}
        prev=pos;prevSource=s;count++;
      }
      if(row===i)break;
    }
    if(count>1){next[prev]=first+1;lines=Math.max(lines,count)}
  }
  return lines>1?{columns,counts:index.counts,starts,next,removed,lines,rules:index.rules}:null;
}
