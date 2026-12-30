// Use per-block bitsets instead of copying result rows to the background
// reader. Include the other sources of a joined hit, even if they did not
// independently match the filter.
function columnSelection(hits,sources){
  const masks=new Map(sources.map(({s})=>[s,new Map()]));
  function mark(s,i){
    const pages=masks.get(s);if(!pages)return;
    const start=i-i%batchSize;
    let mask=pages.get(start);
    if(!mask){mask=new Uint32Array(batchSize/32);pages.set(start,mask)}
    mask[(i-start)>>>5]|=1<<(i&31);
  }
  const index=hits.people;
  for(const {s,pos,n,offsets} of hits){
    for(let k=0;k<n;k++){
      const i=pos+(offsets?offsets[k]:k);
      mark(s,i);
      if(index?.columns[s]==null)continue;
      const id=index.starts[s]+i;
      if(!index.next[id])continue;
      for(let r=index.next[id]-1;r!==id;r=index.next[r]-1){
        const other=sourceAt(index.starts,r);
        mark(other,r-index.starts[other]);
      }
    }
  }
  return masks;
}
// An ordered result consists of disjoint source-position blocks. Probe
// sparse columns through those blocks, including other members of a person.
function hitProbe(hits){
  const blocks=new Map(),index=hits.people;
  for(const hit of hits){
    if(!blocks.has(hit.s))blocks.set(hit.s,[]);
    blocks.get(hit.s).push(hit);
  }
  function match(s,i){
    const list=blocks.get(s);
    if(!list)return false;
    let lo=0,hi=list.length;
    while(lo<hi){
      const mid=(lo+hi)>>>1;
      if(list[mid].pos<=i)lo=mid+1;else hi=mid;
    }
    if(!lo)return false;
    const block=list[lo-1];
    if(block.bits){
      const k=i-block.pos;
      return !!(block.bits[k>>>5]&(1<<(k&31)));
    }
    const {pos,n,offsets}=block;
    return offsets?offsets.includes(i-pos):i-pos<n;
  }
  return (s,i)=>{
    if(match(s,i))return true;
    if(index?.columns[s]==null)return false;
    const id=index.starts[s]+i;
    if(!index.next[id])return false;
    for(let r=index.next[id]-1;r!==id;r=index.next[r]-1){
      const other=sourceAt(index.starts,r);
      if(match(other,r-index.starts[other]))return true;
    }
    return false;
  };
}
function columnSeeds({sources,ports,direct,serial:request}){
  if(!direct&&request!==serial){
    for(const port of ports){port.postMessage({cancelled:true});port.close()}
    return;
  }
  let probe;
  const scan=[];
  sources.forEach(({s,id,label,fields,guarded=[],age,home},i)=>{
    const sparse=collections[s]?.indexFile?.meta.sparse;
    const blocked=guarded.length?people?.blocked?.[s]:null;
    if(!direct&&!age&&!home&&sparse&&fields.every(([col])=>Array.isArray(sparse[col]))){
      probe??=hitProbe(results);
      const keys=fields.filter(([col])=>sparse[col].some(pos=>probe(s,pos)&&(!guarded.includes(col)||!isBlocked(blocked,pos)))).map(([,key])=>key);
      ports[i].postMessage({filled:keys});ports[i].close();
    }else scan.push({s,id,label,home,blocked,port:ports[i]});
  });
  const masks=direct||!scan.length?null:columnSelection(results,scan);
  for(const source of scan){
    // Transfer one buffer instead of cloning thousands of small masks.
    const selection=packedSelection(masks?.get(source.s));
    provideIndexSource({...source,probe:true,selection});
  }
}
function packedSelection(pages){
  if(!pages)return;
  const words=batchSize/32;
  const selection=new Uint32Array(pages.size*(words+1));
  let offset=0;
  for(const pos of [...pages.keys()].sort((a,b)=>a-b)){
    selection[offset++]=pos;
    selection.set(pages.get(pos),offset);offset+=words;
  }
  return selection;
}
async function* selectedBlocks(table,ids){
  if(!table.selection){
    yield* searchBlocks(table,ids,{qs:{},custom:[],building:true},{},true);
    return;
  }
  for(let offset=0;offset<table.selection.length;offset+=1+batchSize/32){
    const pos=table.selection[offset],mask=table.selection.subarray(offset+1,offset+1+batchSize/32),selected=[];
    for(let i=0;i<batchSize;i++)if(mask[i>>>5]&(1<<(i&31)))selected.push(i);
    for(let i=0;i<selected.length;){
      const start=selected[i],data=[];
      let end=i+1;
      while(end<selected.length&&selected[end]-selected[end-1]<=36)end++;
      const rows=await portion(table,pos+start,selected[end-1]-start+1);
      for(;i<end;i++)data.push(rows[selected[i]-start]);
      yield {data,positions:selected.slice(end-data.length,end)};
    }
  }
}
async function checkColumns({sources,ports}){
  let failed=false;
  for(const [i,{s,fields,guarded=[],age,derived=[],home}] of sources.entries()){
    try{
      const t=await readSeed(ports[i],false);
      if(t.cancelled)break;
      if(t.filled){postMessage({tag:'filled',s,keys:t.filled});continue}
      await checkSourceColumns(t,s,fields,age,derived,home,guarded);
    }catch{failed=true}
  }
  postMessage({tag:'columnsDone',failed});
}
async function checkSourceColumns(t,s,fields,age,derived,home,guarded){
  // Use the same stored codes as filtering and sorting. A newly imported
  // table without an index can still be probed during the first build.
  const wanted=new Set(derived);
  if(wanted.size&&t.companion){
    const file=asFile(t.companion),meta=readIndex(file);
    if(sameHome(meta.home,home)&&meta.identity===t.identity&&!meta.omit?.length){
      const idx={meta,file,cache:new Map(),used:0},keys=[];
      for(const seg of meta.segments){
        if(!wanted.size)break;
        for(const k of wanted){
          const {codes}=indexDirectory(idx,seg.parts[homeGroups[k]]);
          if(hasSelectedCode(t.selection,seg,codes)){keys.push('field:'+k);wanted.delete(k)}
        }
      }
      if(keys.length)postMessage({tag:'filled',s,keys});
      wanted.clear();
    }
  }
  if(!fields.length&&!age&&!wanted.size)return;
  await openSeed(t);
  const pending=new Map();
  for(const [column,key] of fields){
    if(!pending.has(column))pending.set(column,[]);
    pending.get(column).push(key);
  }
  try{
    let checkAge=!!age;
    const ids=new Set(pending.keys());
    if(wanted.size)for(const c of homeMapping(home))if(c!=null)ids.add(c);
    if(age)for(const c of ageColumns(age))if(c!=null)ids.add(c);
    for await(const {data,pos,positions} of selectedBlocks(t,[...ids])){
      const keys=[];
      if(wanted.size)for(const row of data){
        const values=readHome(row,home);
        for(const k of wanted)if(hasCellValue(values[k])){
          keys.push('field:'+k);wanted.delete(k);
        }
        if(!wanted.size)break;
      }
      if(checkAge&&data.some(row=>calculatedAge(row,age))){
        checkAge=false;keys.push('field:age');
      }
      for(const [col,names] of pending){
        const blocked=guarded.includes(col)?t.blocked:null;
        if(data.some((row,i)=>hasCellValue(row[col])&&!isBlocked(blocked,positions?positions[i]:pos+i))){
          keys.push(...names);pending.delete(col);
        }
      }
      if(keys.length)postMessage({tag:'filled',keys,s});
      if(!pending.size&&!checkAge&&!wanted.size)break;
    }
    postMessage({tag:'filled',s,keys:[],empty:[...pending.keys()].filter(col=>!guarded.includes(col))});
  }finally{if(t.db)await engine.close(t.db)}
}
function hasSelectedCode(selection,seg,codes){
  if(!selection)return codes.some(Boolean);
  const stride=1+batchSize/32;
  let lo=0,hi=selection.length/stride;
  while(lo<hi){
    const j=(lo+hi)>>>1;
    if(selection[j*stride]+batchSize<=seg.start)lo=j+1;else hi=j;
  }
  for(let p=lo*stride;p<selection.length&&selection[p]<seg.start+seg.n;p+=stride){
    for(let w=1;w<stride;w++){
      for(let bits=selection[p+w];bits;bits&=bits-1){
        const i=selection[p]+(w-1)*32+31-Math.clz32(bits&-bits);
        if(codes[i-seg.start])return true;
      }
    }
  }
  return false;
}
