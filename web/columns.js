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
    const {pos,n,offsets}=list[lo-1];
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
    for(const port of ports){port.postMessage(null);port.close()}
    return;
  }
  let probe;
  const scan=[];
  sources.forEach(({s,id,label,fields,age},i)=>{
    const sparse=collections[s]?.indexFile?.meta.sparse;
    if(!direct&&!age&&sparse&&fields.every(([col])=>Array.isArray(sparse[col]))){
      probe??=hitProbe(results);
      const keys=fields.filter(([col])=>sparse[col].some(pos=>probe(s,pos))).map(([,key])=>key);
      ports[i].postMessage({filled:keys});ports[i].close();
    }else scan.push({s,id,label,port:ports[i]});
  });
  const masks=direct||!scan.length?null:columnSelection(results,scan);
  for(const source of scan)provideIndexSource({...source,probe:true,selection:masks?.get(source.s)});
}
async function* selectedBlocks(table,ids){
  if(!table.selection){
    yield* searchBlocks(table,ids,{qs:{},custom:[],building:true},{},true);
    return;
  }
  for(const pos of [...table.selection.keys()].sort((a,b)=>a-b)){
    const mask=table.selection.get(pos),selected=[];
    for(let i=0;i<batchSize;i++)if(mask[i>>>5]&(1<<(i&31)))selected.push(i);
    for(let i=0;i<selected.length;){
      const start=selected[i],data=[];
      let end=i+1;
      while(end<selected.length&&selected[end]-selected[end-1]<=36)end++;
      const rows=await portion(table,pos+start,selected[end-1]-start+1);
      for(;i<end;i++)data.push(rows[selected[i]-start]);
      yield {data};
    }
  }
}
async function checkColumns({sources,ports}){
  for(const [i,{s,fields,age}] of sources.entries()){
    const t=await readSeed(ports[i]);
    if(t.filled){postMessage({tag:'filled',s,keys:t.filled});continue}
    const pending=new Map();
    for(const [column,key] of fields){
      if(!pending.has(column))pending.set(column,[]);
      pending.get(column).push(key);
    }
    try{
      let checkAge=!!age;
      const ids=new Set(pending.keys());
      if(age)for(const c of ageColumns(age))if(c!=null)ids.add(c);
      for await(const {data} of selectedBlocks(t,[...ids])){
        const keys=[];
        if(checkAge&&data.some(row=>calculatedAge(row,age))){
          checkAge=false;keys.push('field:age');
        }
        for(const [col,names] of pending)if(data.some(row=>hasCellValue(row[col]))){
          keys.push(...names);pending.delete(col);
        }
        if(keys.length)postMessage({tag:'filled',keys,s});
        if(!pending.size&&!checkAge)break;
      }
      postMessage({tag:'filled',s,keys:[],empty:[...pending.keys()]});
    }finally{if(t.db)await engine.close(t.db)}
  }
  postMessage({tag:'columnsDone'});
}
