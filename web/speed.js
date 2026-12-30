// In-memory search acceleration. No part of this cache is written to storage.
const resultCache=new Map();
const columnCache=new Map();
const maxChars=(navigator.deviceMemory>=8?144:navigator.deviceMemory>=4?96:48)*1024*1024;
let cachedChars=0;
function forgetSearch(){
  resultCache.clear();columnCache.clear();cachedChars=0;
}
function queryKey(msg){
  if(msg.onlyFav)return null;
  return JSON.stringify([msg.sources||msg.src,msg.qs,msg.custom,msg.exact,msg.compat,msg.maps,msg.link,msg.item?.i,new Date().toDateString(),!!(msg.people&&msg.sheet)]);
}
function keepResult(key,hits,total,capped,first,group=null){
  if(!key)return;
  // Reuse completed full searches too. Bound the retained offsets by bytes, not match count.
  const bytes=list=>list.reduce((size,b)=>size+192+(b.bits?b.bits.byteLength+2*b.n:b.offsets?.byteLength||0),256);
  const weight=bytes(hits)+(group?bytes(group.list):0);
  const budget=(navigator.deviceMemory>=8?24:12)*1048576;
  if(weight>budget)return;
  resultCache.delete(key);
  let used=weight;
  for(const v of resultCache.values())used+=v.weight;
  while(used>budget||resultCache.size>=32){
    const oldest=resultCache.keys().next().value;
    used-=resultCache.get(oldest).weight;
    resultCache.delete(oldest);
  }
  // Keep the displayed page as well as the offsets. This prevents another drive seek on repeats.
  if(first&&first.reduce((n,x)=>n+x.row.reduce((m,v)=>m+v.length,0),0)>65536)first=null;
  if(group?.first&&group.first.reduce((n,x)=>n+(x.members||[x]).reduce((m,v)=>m+v.row.reduce((len,s)=>len+s.length,0),0),0)>65536)group.first=null;
  resultCache.set(key,{hits,total,capped,first,weight,group});
}
function rememberBlock(t,index,key,page){
  if(page.raw.length>batchSize*90)return;
  let series=t.lanes.get(index);
  if(!series){
    series={size:0,values:new Map()};t.lanes.set(index,series);
  }
  const weight=page.raw.length+96;
  if(series.size+weight>maxChars)return;
  while(cachedChars+weight>maxChars&&columnCache.size){
    const oldest=columnCache.keys().next().value;
    if(oldest===series)return;
    columnCache.delete(oldest);cachedChars-=oldest.size;
    oldest.values.clear();oldest.size=0;
  }
  columnCache.delete(series);columnCache.set(series,true);
  cachedChars+=weight;series.size+=weight;series.values.set(key,page);
}
function blockText(b){
  // Ordinary Hebrew/ASCII text does not require NFKD. Normalize unusual input exactly as the UI does.
  if(b.simple==null)b.simple=!/[^a-zA-Z0-9א-ת .,@:_/+\x1f-]|  /.test(b.raw);
  if(b.simple)return b.raw;
  return norm(b.raw.replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069\x00]/g,''));
}
function mightMatch(b,q){
  if(q.includes('\x1f'))return true;
  const h=blockText(b);
  return h.includes(q)||b.simple&&/[a-z]/.test(q)&&h.toLowerCase().includes(q);
}
function prefilter(msg,m){
  if(msg.link){
    const a=getLinks(msg.item.row,m);
    if(msg.link==='building'||msg.link==='parents'&&m.kids!=null)return ()=>true;
    const probes=[];
    const add=(column,values)=>{
      if(column!=null&&values.length)probes.push(cols=>{
        const b=cols[column];
        // If a block contains direction marks or non-numeric IDs, defer
        // to the row verifier. Leading zeroes do not affect containment.
        return !b||values.some(v=>b.raw.includes(v))||/[^\d\s\x1f]/.test(b.raw);
      });
    };
    if(msg.link==='kids'||msg.link==='siblings'){
      const parents=msg.link==='kids'?[a.id]:a.parents;
      add(m.parent1,parents);add(m.parent2,parents);
      if(msg.link==='kids')add(m.key,a.kids);
    }else if(msg.link==='parents')add(m.key,a.parents);
    else if(msg.link==='spouses'){add(m.key,[a.partner]);add(m.spouse,[a.id])}
    return cols=>probes.some(test=>test(cols));
  }
  const conditions=[];
  const match=(id,q)=>{
    if(id!=null&&q)conditions.push(cols=>!cols[id]||mightMatch(cols[id],q));
  };
  for(const [k,v] of Object.entries(msg.qs)){
    const q=norm(v);if(!q)continue;
    if(k==='all'){
      for(const w of splitWords(v)){
        const d=m.phone!=null&&/^\+?[0-9-]{5,}$/.test(w)?phone(w).replace(/^0/,''):null;
        conditions.push(cols=>cols.some(c=>c&&mightMatch(c,w))||d!=null&&(!d||blockText(cols[m.phone]).replace(/[^0-9\x1f]/g,'').includes(d)));
      }
    }else if(k==='age'||k==='house'||m.address!=null&&homeFields.includes(k))continue;
    else if(k==='person'&&(m.first!=null||m.last!=null))continue;
    else if(k==='phone'||k==='number'||k==='booth'){
      const d=k==='phone'?phone(q).replace(/^0/,''):digits(q).replace(/^0+/,'');
      if(d&&m[k]!=null)conditions.push(cols=>{
        const b=cols[m[k]];
        return !b||b.raw.includes(d)||blockText(b).replace(/[^0-9\x1f]/g,'').includes(d);
      });
    }else match(m[k],q);
  }
  for(const c of msg.custom)if(!['exclude','blank'].includes(c.op))match(c.index,norm(c.v));
  return cols=>conditions.every(f=>f(cols));
}
// Transfer one group of values at a time across the SQLite/JS boundary.
// Only an exact negative prefilter can skip a block. Each candidate row still uses makeTest.
function packetSQL(t,ids,first){
  const names=ids.map((_,n)=>'v'+n);
  const cap=Math.min(16384,Math.floor(32768/ids.length));
  const fields=ids.map((i,n)=>{
    const c=t.quoted[i];
    return 'CASE WHEN typeof('+c+")='blob' THEN '' WHEN length(CAST("+c+' AS BLOB))>'+cap+" THEN char(30) ELSE coalesce(CAST("+c+" AS TEXT),'') END AS "+names[n];
  });
  const pack=names.map(n=>'group_concat('+n+',char(31))||char(29)');
  return 'SELECT count(*),min(k),max(k),'+pack.join(',')+' FROM (SELECT '+t.keySQL+' AS k,'+fields.join(',')+t.from+
    (first?'':' WHERE '+t.keySQL+'>?')+' ORDER BY '+t.keySQL+' LIMIT '+batchSize+')';
}
async function* searchBlocks(t,indices,msg,m,skipIndex=false){
  if(!t.db||!t.keySQL||t.count!=null&&t.count<=batchSize){
    yield* chunks(t,indices);return;
  }
  const ids=indices?.length?indices:t.indices;
  const plan=!skipIndex&&t.geometry&&!t.noGram&&(msg.qs?.all||t.gramsDone)&&gramPlan(msg);
  if(plan){yield* hebrewBlocks(t,plan,indices,msg,m);return}
  if(ids.length>100){yield* chunks(t,indices);return}
  const possible=prefilter(msg,m);
  if(t.dbFile.size>8388608)pipeline={file:t.dbFile,end:0};
  let pos=0,last,stmt,iterator,shape='';
  try{
    for(;;){
      const cols=[],missing=[];let special=false;
      let length=0,high,low;
      for(const i of ids){
        const index=t.lanes.get(i),cached=!msg.building&&index?.values.get(pos);
        if(!cached){missing.push(i);continue}
        if(pos===0){columnCache.delete(index);columnCache.set(index,true)}
        cols[i]=cached;length=cached.n;high=cached.high;low=cached.low;
      }
      if(missing.length&&length&&!msg.qs?.all&&!possible(cols)){
        t.keys.set(pos,low);
        yield {pos,length,data:null,via:'memory'};
        if(length<batchSize)return;
        last=high;pos+=length;continue;
      }
      if(missing.length){
        const key=(pos?'next:':'first:')+missing.join(',');
        if(key!==shape){
          if(iterator)await iterator.return();
          iterator=engine.statements(t.db,packetSQL(t,missing,!pos))[Symbol.asyncIterator]();
          stmt=(await iterator.next()).value;shape=key;
        }else await engine.reset(stmt);
        if(pos)engine.bind_collection(stmt,[last]);
        await yieldAhead();
        if(await engine.step(stmt)!==SQLite.SQLITE_ROW)break;
        const n=engine.column(stmt,0);if(!n)return;
        const min=engine.column(stmt,1),max=engine.column(stmt,2);
        if(length&&(n!==length||low!==min||high!==max))break;
        length=n;low=min;high=max;
        let ok=true;
        for(let j=0;j<missing.length;j++){
          const text=engine.column_text(stmt,j+3);
          if(!text||!text.endsWith('\x1d')||text.includes('\x1e')){ok=false;break}
          cols[missing[j]]={raw:text.slice(0,-1),low,high,n:length};
        }
        special=!ok;
        if(ok&&!msg.building)for(const i of missing)rememberBlock(t,i,pos,cols[i]);
      }
      if(!length)return;
      t.keys.set(pos,low);
      const via=missing.length?'scan':'memory';
      if(!special&&!possible(cols)){
        yield {pos,length,data:null,via};
      }else{
        const split=special?null:ids.map(i=>cols[i].raw.split('\x1f'));
        if(special||split.some(a=>a.length!==length)){
          // One large field or unusual delimiter must not slow down the rest of the table.
          yield {pos,length,data:await dbPage(t,pos,length),via:'scan'};
        }else{
          const data=Array.from({length},()=>[]);
          for(let j=0;j<ids.length;j++)for(let k=0;k<length;k++)data[k][ids[j]]=clean(split[j][k]);
          yield {pos,data,length,via};
        }
      }
      if(length<batchSize)return;
      last=high;pos+=length;
    }
  }finally{pipeline=null;if(iterator)await iterator.return()}
  // Non-standard data, for example embedded delimiters or unusually large cells.
  yield* dbChunks(t,ids,pos);
}
// Reconsider just the earlier matches when a completed query was narrowed.
// Never use a capped result as a source, or infer a subset from a numeric change.
function subsetSource(msg){
  // A merged person may match through a different source row than the one
  // that originally represented the group. Refining only raw hit rows loses
  // valid matches from the other databases (and can return an empty result).
  // Until refinement evaluates every member in each identity ring, scan the
  // selected sources and let personHits merge the verified matches.
  if(msg.link||msg.onlyFav||msg.people&&msg.sheet||!resultCache.size)return null;
  // Avoid thousands of scattered SQLite seeks when the token index can
  // answer a refinement directly.
  const indexed=collections.every((t,s)=>!inSourceScope(msg,s)||
      t.indexFile?.meta.compact&&persistentPlan(t,msg,msg.maps[s]));
  // A few known matches are cheaper to verify than reopening all the
  // dictionaries. Numeric aliases can change when typing the fifth digit.
  const limit=indexed?32:3000;
  let best=null;
  const scope=JSON.stringify([msg.sources||msg.src,msg.custom,msg.exact,msg.compat,msg.maps]);
  for(const [key,cached] of resultCache){
    if(cached.capped||cached.total>limit||cached.hits.length>120||best&&best.total<=cached.total)continue;
    const [src,qs,custom,exact,compat,maps,link,,day,merged]=JSON.parse(key);
    if(merged!==!!(msg.people&&msg.sheet)||link||day!==new Date().toDateString()||JSON.stringify([src,custom,exact,compat,maps])!==scope)continue;
    if(Object.entries(qs).every(([field,raw])=>{
      const q=norm(raw);
      if(!q)return true;
      const v=msg.qs[field];
      if(!v)return false;
      if(v===raw)return true;
      if(field==='all'){
        const terms=splitWords(v);
        return splitWords(raw).every(w=>terms.some(x=>w===x||(!/^\+?[0-9-]{5,}$/.test(x)&&x.includes(w))));
      }
      if(exact||['number','age','phone','house','booth'].includes(field))return false;
      return norm(v).includes(q);
    }))best=cached;
  }
  return best;
}
async function refine(entry,msg,max,active,hits,notify){
  const tests=new Map();
  let total=0,capped=false,lastTick=performance.now();
  for(const block of entry.hits){
    if(!active())return;
    const s=block.s;
    if(!tests.has(s))tests.set(s,makeTest(msg,msg.maps[s]));
    const test=tests.get(s);
    const data=await page([block],block.begin,block.n);
    const offsets=[];
    for(let i=0;i<block.n;i++){
      const offset=block.offsets?block.offsets[i]:i;
      if(test(data[i].row)){
        if(total+offsets.length>=max){capped=true;break}
        offsets.push(offset);
      }
    }
    if(offsets.length){
      hits.push({s,pos:block.pos,begin:total,n:offsets.length,offsets:Uint16Array.from(offsets)});
      total+=offsets.length;if(total-offsets.length<msg.limit)await notify(total);
    }
    if(capped)break;
    if(performance.now()-lastTick>45){await waitTick();await notify(total);lastTick=performance.now()}
  }
  return {hits,total,capped};
}
