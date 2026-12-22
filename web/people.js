// Worker-only, in-memory cross-table links. Positions are in source order.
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
async function buildPeople({ports,columns}){
  const starts=[],chunks=[],counts=[],anchors=[];
  let total=0;
  for(const [s,column] of columns.entries()){
    starts.push(total);
    if(column==null)continue;
    const table=await readSeed(ports[s]);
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
  postMessage({tag:'peopleReady',index,counts,anchors},[index.next.buffer]);
}

// Build logical hit blocks without modifying the raw results used by the
// repeat/narrow caches. Filtered hits can originate in any member of a group.
function personHits(index,all=false){
  const list=[];
  list.people=index;
  const seen=all?null:new Uint8Array(Math.ceil(index.next.length/8));
  let total=0,consumed=0;
  function include(row){
    const prev=index.next[row]-1;
    if(prev<0)return true;
    if(all)return prev>row;
    while(index.next[row]-1<row)row=index.next[row]-1;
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
  for(const item of items)if(item.members){
    const id=identityNumber(item.row[columns[item.s]]);
    if(!id||item.members.some(m=>!m.row||identityNumber(m.row[columns[m.s]])!==id))
      problem('הרשומות השתנו בזמן הקריאה. טענו שוב את הקובץ.');
  }
  return items;
}
