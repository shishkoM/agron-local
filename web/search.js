const phone=v=>digits(v).replace(/^(?:00972|972)0?(?=\d{8,9}$)/,'0');
function matchHouse(row,m,typed,house){
  const v=k=>norm(k==='house'&&house!=null?house:value(row,m,k)),p=v('parity'),q=norm(typed).replace(/\s/g,''),n=parseInt(q,10);
  if(!Number.isFinite(n))return v('house')===q;
  const odd=/אי\s*-?\s*זוג|לא\s*זוג|odd/.test(p);
  if(odd&&n%2!==1||!odd&&/^(?:זוגי|זוגיים|even)$/.test(p)&&n%2!==0)return false;
  if(v('house'))return v('house').split(/[;,|]/).some(s=>{
    const t=s.replace(/\s/g,''),range=t.match(/^(\d+)-(\d+)$/);
    return range?n>=+range[1]&&n<=+range[2]:/^\d+$/.test(t)&&/^\d+$/.test(q)?+t===n:t===q;
  });
  if(!v('min')&&!v('max'))return false;
  return (!v('min')||n>=Number(v('min')))&&(!v('max')||n<=Number(v('max')));
}
let generation=0,relatedGeneration=0,results=[],linkedResults=[],serial=0;
const waitTick=()=>new Promise(resolve=>setTimeout(resolve,0));
const splitWords=t=>(t.match(/"[^"]+"|\S+/g)||[]).map(norm).filter(Boolean);
function matchIdentifier(v,q,prefix){
  if(prefix&&v.startsWith(q))return true;
  if(/^\d+$/.test(q)&&/^[\d\s-]+$/.test(v))return digits(v).replace(/^0+(?=\d)/,'')===q.replace(/^0+(?=\d)/,'');
  return v===q;
}
function makeTest({qs,custom,exact,compat},m,skip=null){
  const tests=[];
  let last,location;
  const at=row=>{
    if(last!==row){last=row;location=readHome(row,m)}
    return location;
  };
  const like=(v,q)=>exact?norm(v)===q:norm(v).includes(q);
  for(const [k,raw] of Object.entries(qs)){
    const q=norm(raw);
    if(!q)continue;
    if(k==='all'){
      for(const term of splitWords(raw))tests.push(row=>row.some((v,i)=>!skip?.has(i)&&norm(m.address===i?cleanAddress(v):v).includes(term))||(/^\+?[0-9-]{5,}$/.test(term)&&phone(value(row,m,'phone')).includes(phone(term))));
    }else if(k==='phone'){
      const pq=phone(q);
      tests.push(row=>value(row,m,k).split(/[·;|,]/).some(s=>pq?(exact?phone(s)===pq:phone(s).includes(pq)):like(s,q)));
    }else if(k==='house')tests.push(row=>matchHouse(row,m,q,m.address!=null?at(row).house:null));
    else if(k==='address')tests.push(row=>like(cleanAddress(value(row,m,k)),q));
    else if(m.address!=null&&homeFields.includes(k))tests.push(row=>like(at(row)[k],q));
    else if(k==='age'){
      const now=new Date();
      tests.push(row=>{
        const label=norm(ageLabel(value(row,m,'born'),value(row,m,'death'),now));
        if(/^\d+$/.test(q))return calculatedAge(row,m,now)===q;
        return exact?label===q:label.includes(q);
      });
    }
    else if(k==='booth'||k==='number')tests.push(row=>{
      const v=norm(value(row,m,k));
      return matchIdentifier(v,q,compat&&!exact&&k==='number');
    });
    else if(k==='person')tests.push(row=>like(displayName(row,m),q)||like([value(row,m,'first'),value(row,m,'last')].filter(Boolean).join(' '),q));
    else tests.push(row=>like(value(row,m,k),q));
  }
  for(const c of custom){
    const q=norm(c.v);
    tests.push(row=>{
      const s=norm(c.index===m.address?cleanAddress(row[c.index]):row[c.index]);
      switch(c.op){case 'equal':return s===q;case 'prefix':return s.startsWith(q);case 'blank':return !s;case 'exclude':return !s.includes(q);default:return s.includes(q)}
    });
  }
  return row=>tests.every(fn=>fn(row));
}
function relationTest(kind,item,m,homeLocation=null,source=null,seedMap=m){
  if(Array.isArray(item)){
    const tests=item.map(seed=>relationTest(kind,seed,m,homeLocation,source,seed.map));
    return (r,i)=>tests.some(test=>test(r,i));
  }
  const group=kind==='parentsFamily'?['parents','siblings']:kind==='spouseFamily'?['spouses','kids']:kind==='family'?['parents','siblings','spouses','kids']:null;
  if(group){const tests=group.map(k=>relationTest(k,item,m,homeLocation,source,seedMap));return (r,i)=>tests.some(test=>test(r,i))}
  const a=getLinks(item.row,seedMap),place=building(item.row,seedMap,homeLocation);
  return (r,i)=>{
    if(source===item.s&&i===item.i)return false;
    const id=ref(value(r,m,'key'));
    // The same identity can occur in several databases. It is never its own relative.
    if(a.id&&a.id===id)return false;
    if(kind==='building')return !!place&&building(r,m)===place;
    if(!a.id||!id)return false;
    if(kind==='kids')return a.kids.includes(id)||ref(value(r,m,'parent1'))===a.id||ref(value(r,m,'parent2'))===a.id;
    const b=getLinks(r,m);
    if(kind==='parents')return a.parents.includes(id)||b.kids.includes(a.id);
    if(kind==='siblings')return a.parents.some(pid=>b.parents.includes(pid));
    if(kind==='spouses')return a.partner===id||b.partner===a.id;
    return false;
  };
}
function lacksField(qs,m){
  return Object.keys(qs).some(k=>{
    if(!norm(qs[k])||k==='all')return false;
    if(k==='person')return nameMapping(m).every(i=>i==null);
    if(k==='age')return m.born==null;
    if(homeFields.includes(k)&&m.address!=null)return false;
    if(k==='house')return m.house==null&&m.min==null&&m.max==null;
    return m[k]==null;
  });
}
function projection(msg,m){
  const indices=new Set();
  const add=(...keys)=>{for(const k of keys)if(m[k]!=null)indices.add(m[k])};
  if(msg.link){
    if(['parentsFamily','spouseFamily','family'].includes(msg.link))add('key','parent1','parent2','spouse','kids','born');
    else if(msg.link==='building')add('key','city','street','house','address');
    else if(msg.link==='kids'||msg.link==='siblings')add('key','parent1','parent2','born');
    else if(msg.link==='parents')add('key','kids');
    else add('key','spouse');
  }else{
    if(msg.qs.all)return null;
    for(const k in msg.qs){
      if(homeFields.includes(k))add('address');
      if(k==='person')add('person','first','last');
      else if(k==='house')add('house','min','max','parity');
      else if(k==='age')add('born','death');
      else add(k);
    }
    for(const field of msg.custom)indices.add(field.index);
  }
  return [...indices];
}
// A sparse viewport may require many separate SQLite reads when rowids
// have gaps. Give replacement input a chance between those reads.
function viewGuard(token){
  let last=performance.now();
  return async()=>{
    if(performance.now()-last>25){await waitTick();last=performance.now()}
    return token===generation;
  };
}
async function page(hits,offset,count,guard){
  const out=[];
  let lo=0,hi=hits.length;
  while(lo<hi){
    const mid=Math.floor((lo+hi)/2),b=hits[mid];
    if(b.begin+b.n<=offset)lo=mid+1;else hi=mid;
  }
  // Batch sparse rows even when they come from different posting blocks.
  if(count>=3&&count<=128&&hits[lo]&&collections[hits[lo].s].tree){
    const s=hits[lo].s,positions=[];
    let end=lo;
    while(end<hits.length&&hits[end].s===s&&hits[end].begin<offset+count){
      const b=hits[end++];
      for(let j=Math.max(0,offset-b.begin);j<Math.min(b.n,offset+count-b.begin);j++)
        positions.push(b.pos+(b.offsets?b.offsets[j]:j));
    }
    const rows=await sparseRows(collections[s],positions);
    if(rows){
      for(let j=0;j<rows.length;j++)out.push({s,i:positions[j],row:rows[j]});
      lo=end;
    }
  }
  for(let blockId=lo;blockId<hits.length;blockId++){
    const block=hits[blockId];
    if(block.begin>=offset+count)break;
    const from=Math.max(0,offset-block.begin),to=Math.min(block.n,offset+count-block.begin);
    const id=k=>block.pos+(block.offsets?block.offsets[k]:k);
    const table=collections[block.s];
    for(let j=from;j<to;){
      if(guard&&!await guard())return [];
      const start=id(j);
      let end=j+1;
      if(!block.offsets||!table.keySQL)end=to;
      else while(end<to&&id(end)-id(end-1)<=36)end++;
      const data=await portion(table,start,id(end-1)-start+1);
      for(;j<end;j++){
        const i=id(j),row=data[i-start];
        if(!row)problem('הרשומות השתנו בזמן הקריאה. טענו שוב את הקובץ.');
        out.push({s:block.s,i,row});
      }
    }
  }
  return hits.people?expandPeople(out,hits.people,guard):out;
}
async function learnCount(s,count){
  const t=collections[s];if(!t||t.count!=null)return;
  t.count=count;
  let previous;
  if(t.sigEdges){
    try{previous=await signatureFor(t.file,t,t.sigEdges)}catch{}
    t.sigEdges=null;
  }
  postMessage({tag:'exactCount',s,count,previous,fileId:t.fileId,label:t.label});
}
// Service viewport and page requests between scan batches, on the same SQLite
// connection. Never read past the stable prefix already announced to the UI.
let streaming=null,readingLinks=false;
function indexedHomes(data){
  if(!data?.length)return data;
  const batches=new Map();
  for(const item of data)for(const member of item.members||[item]){
    if(item.members&&people?.rules?.length)member.addressConflict=isBlocked(people.blocked[member.s],member.i);
    const idx=collections[member.s]?.indexFile;
    if(!idx?.meta.home||member.homeMap===idx.meta.home)continue;
    const {segments,home,omit}=idx.meta;
    let pos=member.i;
    for(const skip of omit||[]){if(skip>pos)break;pos++}
    let lo=0,hi=segments.length;
    while(lo+1<hi){
      const j=(lo+hi)>>>1;
      if(segments[j].start<=pos)lo=j;else hi=j;
    }
    const seg=segments[lo];
    if(!batches.has(idx))batches.set(idx,new Map());
    const batch=batches.get(idx);
    if(!batch.has(seg))batch.set(seg,[]);
    batch.get(seg).push({member,i:pos-seg.start});
    member.home={address:cleanAddress(member.row[home[0]])};
  }
  for(const [idx,batch] of batches){
    const pending=[],jobs=[],prepared=new Map();
    let bytes=0;
    function fetch(at,n){
      if(prepared.has(at))return;
      bytes+=n;prepared.set(at,null);
      jobs.push({at,n,apply:b=>prepared.set(at,b)});
    }
    function flush(){
      if(jobs.length)gatherRanges(idx.file,jobs);
      for(const [part,items,k] of pending){
        let dir=idx.cache.get(part);
        if(!dir)dir=keepDirectory(idx,part,readAddressVector(idx,part,compactLexicon(idx,part,prepared),prepared));
        for(const {member,i} of items)member.home[k]=dir.labels[dir.codeAt(i)];
      }
      jobs.length=pending.length=bytes=0;prepared.clear();
    }
    for(const [seg,items] of batch)for(const k of homeFields){
      const part=seg.parts[homeGroups[k]];
      if(!idx.cache.has(part)){
        const lex=idx.meta.lex[part.lex];
        if(!idx.lex?.has(lex))fetch(lex.at,lex.len);
        fetch(part.at,part.len);
      }
      pending.push([part,items,k]);
      if(bytes>=2097152)flush();
    }
    flush();
    for(const entries of batch.values())for(const {member} of entries)member.homeMap=idx.meta.home;
  }
  return data;
}
async function serviceViews(stream){
  if(!stream||stream!==streaming)return;
  for(const request of stream.pending.splice(0)){
    if(stream!==streaming||stream.token!==generation)return;
    if(request.link){
      if(request.priorityToken!==relatedGeneration)continue;
      try{await process(request,request.priorityToken)}
      catch(e){postMessage({tag:'error',link:request.link,uid:request.uid,text:reason(e)})}
      continue;
    }
    const data=await page(stream.hits,request.start,request.limit,viewGuard(stream.token));
    if(stream===streaming&&stream.token===generation)postMessage({tag:request.op,serial:request.serial,
      start:request.start,request:request.request,data:indexedHomes(data)});
  }
}
async function search(msg,token){
  const link=msg.link;
  const active=()=>link?token===relatedGeneration:token===generation;
  const startBytes=requestedBytes;
  let path='scan',inspected=0,checked=0,displayMs=0,lanes=0;
  const queuedMs=msg.sentAt==null?null:Math.max(0,performance.timeOrigin+performance.now()-msg.sentAt);
  const send=d=>{
    if(!active())return;
    const begin=performance.now(),data=indexedHomes(d.data);
    if(data?.length)displayMs+=performance.now()-begin;
    const stats={path,inspected,bytes:requestedBytes-startBytes};
    if(!link&&!free&&path!=='repeat'&&path!=='narrow')Object.assign(stats,{queuedMs,displayMs,checked,indexed,lanes,dispatchMs:msg.dispatchMs,busy:msg.busy});
    postMessage({...d,data,serial:msg.serial,link,uid:msg.uid,stats});
  };
  if(!active())return;
  if(!link)serial=msg.serial;
  const hits=[],fav=new Set(msg.favs||[]);
  const sections=link==='parentsFamily'?['parents','siblings']:link==='spouseFamily'?['spouses','kids']:link==='family'?['parents','siblings','spouses','kids']:null;
  const includeSubject=!!(link&&msg.table);
  let relationSeeds=(msg.items||[msg.item]).filter(Boolean);
  // A card opened outside the merged table may carry only the row from the
  // source that produced the search hit. Expand that identity through the
  // cross-source ring before looking up relationships, otherwise family
  // links stored only in another database are invisible.
  if(link&&allPeople&&relationSeeds.length){
    // Expand every seed, not only a single-source card. The selected family
    // database may be absent from the card's current identity members, even
    // when it contains the subject's row and all of the relationship fields.
    await expandPeople(relationSeeds,allPeople,()=>active());
    if(!active())return;
    relationSeeds=relationSeeds.flatMap(seed=>seed.members||[seed]);
  }
  const uniqueSeeds=new Map();
  for(const seed of relationSeeds){
    if(seed?.row&&seed.s!=null)uniqueSeeds.set(seed.s+':'+seed.i,{...seed,map:msg.maps[seed.s]});
  }
  relationSeeds=[...uniqueSeeds.values()];
  const sectionHits=sections?.map(()=>[]);
  const sectionAges=sections?.map(()=>[]);
  const sources=msg.sources||(msg.src<0?collections.map((_,i)=>i):[msg.src]);
  const relationSources=link?(msg.relationSources||sources):sources;
  const indexed=relationSources.filter(s=>collections[s].indexFile).length;
  const size=relationSources.some(s=>collections[s].count==null)?null:relationSources.reduce((n,s)=>n+collections[s].count,0);
  const max=msg.deep||link?Infinity:200;
  let visited=0,capped=false,t=performance.now(),total=0;
  const free=!link&&!msg.custom.length&&!msg.onlyFav&&!Object.values(msg.qs).some(q=>q.trim());
  const usePeople=msg.people&&people&&msg.sheet&&msg.src<0&&!link;
  const homeQuery=!link&&Object.keys(msg.qs).some(k=>residenceFields.includes(k)&&msg.qs[k]);
  const suppress=usePeople&&(homeQuery||msg.qs.all)&&people.blocked?.some(Boolean);
  const key=free||link&&sources.length>1?null:queryKey(msg);
  const cached=key&&resultCache.get(key);
  if(usePeople&&cached?.group?.list.people===people&&!cached.capped){
    const {list,total,first}=cached.group;
    results=list;path='repeat';
    const data=!msg.offset&&first?.length>=Math.min(total,msg.limit)?first.slice(0,msg.limit):await page(list,msg.offset||0,msg.limit);
    send({tag:'found',total,data,capped:false});return;
  }
  const grouped=usePeople?personHits(people,false,sources.every((s,i)=>!i||s>sources[i-1])):null;
  const savedGroup=first=>grouped?{list:grouped.list,total:grouped.total,first:msg.offset?null:first}:null;
  if(grouped&&msg.onlyFav)includeLinkedFavorites(fav,people);
  const visible=grouped?.list||hits;
  const visibleCount=n=>grouped?grouped.sync(hits):n;
  if(cached&&(!msg.deep||!cached.capped)&&(!cached.capped||!link)){
    path='repeat';const list=grouped?.list||cached.hits;
    if(link)linkedResults=list;else results=list;
    const total=grouped?grouped.sync(cached.hits):Math.min(max,cached.total);
    send({tag:'found',total,data:!grouped&&!msg.offset&&cached.first?.length>=Math.min(total,msg.limit)?cached.first.slice(0,msg.limit):link&&allPeople?await expandPeople(await page(list,msg.offset||0,msg.limit),allPeople,()=>active()):await page(list,msg.offset||0,msg.limit),capped:cached.capped||!grouped&&total<cached.total});
    return;
  }
  const indexedSeed=relationSeeds.find(seed=>seed.s===msg.src);
  // Use the relationship index for grouped searches too, when there is one seed.
  if(indexedSeed&&canUseRelations({...msg,item:indexedSeed})){
    const s=msg.src,table=collections[s],idx=table.indexFile,m=msg.maps[s];
    // Include inverse links from every source of this identity, not just
    // the seed in the indexed database. The index is only a candidate filter.
    const wanted=new Map();
    for(const seed of relationSeeds){
      const part=relevantLinks({...msg,item:seed},seed.map);
      for(const [bucket,values] of part){
        if(!wanted.has(bucket))wanted.set(bucket,new Set());
        for(const value of values)wanted.get(bucket).add(value);
      }
      if(part.terms?.length)(wanted.terms??=[]).push(...part.terms);
    }
    const test=relationTest(link,relationSeeds,m,msg.home,s),data=[];
    const start=msg.offset||0;
    path='relations';
    let shown=0,batchEnd=0,neighbors;
    for(let segment=0;segment<idx.meta.segments.length;segment++){
      if(!active())return;
      const seg=idx.meta.segments[segment];
      if(segment===batchEnd){
        batchEnd=Math.min(segment+32,idx.meta.segments.length);
        prepareLinks(idx,wanted,segment,batchEnd);
        // Collect the actual candidates, including legacy hash buckets.
        // Fetch scattered rows together for every kind of relationship.
        neighbors=await relationshipBatch(table,idx,wanted,segment,batchEnd);
        if(!active())return;
      }
      const candidates=neighbors.candidates.get(seg);
      let first=0;
      while(first<candidates.length){
        let end=first+1;
        while(end<candidates.length&&candidates[end]-candidates[end-1]<=3&&candidates[end]-candidates[first]<128)end++;
        const base=seg.start+candidates[first];
        const last=seg.start+candidates[end-1];
        const buffered=neighbors.rows?.has(base)&&neighbors.rows.has(last);
        const rows=buffered?null:await portion(table,base,last+1-base);
        if(!active())return;
        const offsets=[];
        const begin=total;
        for(;first<end;first++){
          const i=seg.start+candidates[first],row=buffered?neighbors.rows.get(i):rows[i-base];inspected++;
          if(!row)problem('הרשומות השתנו בזמן הקריאה. טענו שוב את הקובץ.');
          if(!test(row,i))continue;
          if(sections){
            const k=sections.findIndex(kind=>relationTest(kind,relationSeeds,m,msg.home,s)(row,i));
            if(k<0)continue;
            if(sections[k]==='siblings'||sections[k]==='kids'){
              const birth=parseDate(value(row,m,'born'));
              sectionAges[k].push({s,pos:i,birth:birth?.getTime()??Infinity});
            }else sectionHits[k].push({s,pos:i,n:1});
            continue;
          }
          if(total>=start&&data.length<msg.limit)data.push({s,i,row});
          total++;offsets.push(i-base);
        }
        if(offsets.length){
          hits.push({s,begin,pos:base,n:offsets.length,offsets:offsets.length===last+1-base?null:Uint16Array.from(offsets)});
          if(!start&&data.length>shown&&(!shown||data.length===msg.limit||performance.now()-t>30)){
            shown=data.length;
            const previewData=allPeople?await expandPeople(data,allPeople,()=>active()):data;
            if(!active())return;
            send({tag:'relPreview',total,data:previewData});
          }
        }
        if(performance.now()-t>35){
          send({tag:'status',n:seg.start+candidates[first-1]+1,size,hits:total});
          await waitTick();if(!active())return;t=performance.now();
        }
      }
      if(performance.now()-t>35){
        send({tag:'status',n:seg.start+seg.n,size,hits:total});
        await waitTick();if(!active())return;t=performance.now();
      }
    }
    if(sections){
      const sectionCounts=includeSubject?[{kind:'self',label:'האדם עצמו',count:1}]:[];
      // The selected person is the first row of the relatives table and is
      // part of the worker's paged result, so virtual scrolling stays aligned.
      const subject=includeSubject?relationSeeds[0]:null;
      if(subject)hits.push({s:subject.s,begin:0,pos:subject.i,n:1});
      total=subject?1:0;
      for(let k=0;k<sections.length;k++){
        sectionAges[k].sort((a,b)=>a.birth-b.birth||a.s-b.s||a.pos-b.pos);
        for(const x of sectionAges[k])sectionHits[k].push({s:x.s,pos:x.pos,n:1});
        let n=0;
        for(const block of sectionHits[k]){block.begin=total;total+=block.n;n+=block.n;hits.push(block)}
        sectionCounts.push({kind:sections[k],count:n});
      }
      linkedResults=hits;
      const rows=await page(hits,start,msg.limit);
      const display=allPeople?await expandPeople(rows,allPeople,()=>active()):rows;
      send({tag:'found',total,data:display,capped:false,sectionCounts});return;
    }
    if(includeSubject&&!sections){
      const subject=relationSeeds[0];
      if(subject){
        for(const block of hits)block.begin++;
        hits.unshift({s:subject.s,begin:0,pos:subject.i,n:1});
        total++;
      }
    }
    linkedResults=hits;
    keepResult(key,hits,total,false,start?null:data);
    // Relationship-index scans return rows from one source. Expand each result
    // through the shared people index before displaying it, just like the
    // fallback scan and cached-result paths, so cards contain every matched source.
    const displayData=allPeople?await expandPeople(data,allPeople,()=>active()):data;
    send({tag:'found',total,data:displayData,capped:false});return;
  }
  const stream=link?null:(streaming={serial:msg.serial,token,hits:visible,pending:[]});
  let previewed=0,previewRows=[],lastPreview=0;
  async function firstRows(list,limit=msg.limit){
    if(link||msg.offset){
      const data=await page(list,msg.offset||0,msg.limit);
      return link&&allPeople?expandPeople(data,allPeople,()=>active()):data;
    }
    if(previewRows.length<limit){
      const begin=performance.now();
      previewRows.push(...await page(list,previewRows.length,limit-previewRows.length,viewGuard(token)));
      displayMs+=performance.now()-begin;
    }
    return previewRows;
  }
  async function publish(first,total){
    if(!stream||!total||!active())return;
    if(previewed<msg.limit&&total>previewed&&(!previewed||total>=msg.limit||performance.now()-lastPreview>=25)){
      // Show the first few rows before filling the rest of the viewport.
      previewed=Math.min(total,!previewed&&msg.sheet?5:msg.limit);
      send({tag:'preview',total,data:await firstRows(first,previewed)});lastPreview=performance.now();
    }
  }
  const prior=key&&!suppress&&subsetSource(msg);
  if(prior){
    path='narrow';
    const narrowed=await refine(prior,msg,max,active,hits,async n=>{
      n=visibleCount(n);
      await publish(visible,n);
      send({tag:'status',n:inspected,size:prior.total,hits:n,narrow:true});
      await serviceViews(stream);
    });
    if(!narrowed||!active())return;
    const shown=visibleCount(narrowed.total);
    results=visible;path='narrow';inspected=prior.total;
    const data=await firstRows(results);
    keepResult(key,hits,narrowed.total,narrowed.capped,grouped?null:data,savedGroup(data));
    send({tag:'found',total:shown,capped:narrowed.capped,data});
    return;
  }
  // Give ordinary hits in every column first priority. Probe other
  // segments only when the beginning of the ordered search is empty.
  let probe;
  if(stream&&msg.sheet&&msg.deep&&!msg.offset&&!msg.onlyFav&&!msg.custom.length&&msg.qs.all&&
     Object.keys(msg.qs).every(k=>k==='all'||!msg.qs[k].trim())&&typeof initialNameHits==='function'){
    const words=[...new Set(splitWords(msg.qs.all))];
    if(words.length===2&&words.every(w=>/^[א-ת]{2,}$/.test(w))){
      probe=scanned=>initialNameHits(sources,words,active,async early=>{
        const begin=performance.now(),s=early[0].s,m=msg.maps[s];
        const blocked=suppress&&people.blocked[s];
        const skip=blocked?new Set(residenceFields.map(k=>m[k])):null;
        const test=makeTest(msg,m),rest=skip&&makeTest(msg,m,skip);
        const list=usePeople?personHits(people):null;
        if(list)list.sync(early);
        const data=await page(list?.list||early,0,Math.min(5,msg.limit),viewGuard(token));
        if(!active())return;
        const verified=data.filter(({row,i})=>blocked&&isBlocked(blocked,i)?rest(row):test(row));
        displayMs+=performance.now()-begin;
        if(verified.length){
          path='diskIndex';
          send({tag:'preview',sample:true,total:verified.length,data:verified});
        }
      },scanned);
    }
  }
  outer:for(const s of relationSources){
    const table=collections[s],m=msg.maps[s],linkItem=link?relationSeeds:null;
    if(link&&!linkItem.length)continue;
    if(free){
      if(msg.deep&&table.count==null)problem('יש להשלים את הספירה לפני הצגת כל הרשומות.');
      const available=table.count??201;
      const n=Math.min(max-total,available);
      if(n>0)hits.push({s,begin:total,pos:0,n});
      total+=n;
      if(n<available){capped=true;break}
      continue;
    }
    if(!link&&lacksField(msg.qs,m)){
      visited+=table.count||0;continue;
    }
    const blocked=suppress?people.blocked[s]:null;
    const skip=blocked&&msg.qs.all?new Set(residenceFields.map(k=>m[k]).filter(i=>i!=null)):null;
    const check=link?relationTest(link,linkItem,m,msg.home,s):makeTest(msg,m);
    const rest=skip&&!homeQuery?makeTest(msg,m,skip):null;
    const test=blocked?(row,i)=>isBlocked(blocked,i)?!!rest&&rest(row):check(row):check;
    if(msg.onlyFav){
      const keys=[...fav].filter(v=>v.startsWith(s+':')).map(v=>+v.split(':')[1]).sort((a,b)=>a-b);
      let batch;
      for(let j=0;j<keys.length;j++){
        if(j%128===0)batch=table.tree&&await sparseRows(table,keys.slice(j,j+128));
        const i=keys[j],r=batch?batch[j%128]:(await portion(table,i,1))[0];
        if(!active())return;
        if(r&&test(r,i)){
          if(total>=max){capped=true;break outer}
          hits.push({s,begin:total++,pos:i,n:1});
          const shown=visibleCount(total);
          if(previewed<msg.limit)await publish(visible,shown);
        }
        if(performance.now()-t>45){
          send({tag:'status',n:total,hits:visibleCount(total),fav:true});await waitTick();await serviceViews(stream);t=performance.now();
        }
      }
      continue;
    }
    const projected=projection(msg,m),before=visited;
    const sectionTests=sections?.map(k=>relationTest(k,linkItem||relationSeeds,m,msg.home,s));
    const plan=sections?null:persistentPlan(table,msg,m,skip&&!homeQuery?{blocked,skip}:null);
    const sourceBlocks=plan?indexedBlocks(table,plan,projected?.length?projected:null,max===Infinity,homeQuery&&blocked):searchBlocks(table,projected,msg,m);
    for await(const {pos,data,length,via,chosen,whole,bits,count,filtered} of sourceBlocks){
      if(plan?.lanes)lanes=Math.max(lanes,plan.lanes);
      if(!inspected)path=via||'scan';
      else if(path!==via&&via)path='mixed';
      inspected+=length??data.length;
      if(!active())return;
      if(sectionTests){
        const offsets=sections.map(()=>[]);
        for(let j=0;data&&j<data.length;j++)if(data[j]){
          const k=sectionTests.findIndex(test=>test(data[j],pos+j));
          if(k>=0){
            if(sections[k]==='siblings'||sections[k]==='kids'){
              const birth=parseDate(value(data[j],m,'born'));
              sectionAges[k].push({s,pos:pos+j,birth:birth?.getTime()??Infinity});
            }else offsets[k].push(j);
          }
        }
        offsets.forEach((o,k)=>{if(o.length)sectionHits[k].push({s,pos,n:o.length,offsets:Uint16Array.from(o)})});
        visited+=length??data.length;
        if(performance.now()-t>45){send({tag:'status',n:visited,size,hits:0});await waitTick();if(!active())return;t=performance.now()}
        continue;
      }
      const ignore=blocked&&homeQuery&&!filtered;
      if(bits){
        hits.push(maskBlock(s,pos,total,bits,count));total+=count;
      }else if(whole&&!ignore){
        const n=Math.min(max-total,length);
        if(n)hits.push({s,begin:total,pos,n});
        total+=n;
        if(n<length){capped=true;break outer}
      }
      let offset=chosen||[];
      if(ignore&&(whole||chosen)){
        if(whole){
          for(let j=0;j<length;j++)if(!isBlocked(blocked,pos+j))offset.push(j);
        }else offset=chosen.filter(j=>!isBlocked(blocked,pos+j));
      }
      if(total+offset.length>max){offset.length=max-total;capped=true}
      for(let j=0;data&&j<data.length;j++){
        if(!data[j])continue;
        checked++;
        if(test(data[j],pos+j)){
          if(total+offset.length>=max){capped=true;break}
          offset.push(j);
        }
      }
      if(offset.length){
        hits.push({s,begin:total,pos,n:offset.length,offsets:offset.length===(length??data.length)?null:Uint16Array.from(offset)});
        total+=offset.length;
      }
      if(capped)break outer;
      visited+=length??data.length;
      const shown=visibleCount(total);
      if(stream&&previewed<msg.limit&&shown>previewed)await publish(visible,shown);
      if(!total&&probe&&plan?.lanes>1){
        await probe(table.indexFile.meta.segments[0]);
        probe=null;
        if(!active())return;
      }
      if(link&&sources.length===1&&!msg.offset&&previewed<msg.limit&&total>previewed){
        previewed=Math.min(total,msg.limit);
        send({tag:'relPreview',total,data:await page(hits,0,msg.limit)});
      }
      if(stream?.pending.length)await serviceViews(stream);
      if(performance.now()-t>45){
        send({tag:'status',n:visited,size,hits:shown});
        await waitTick();if(!active())return;await serviceViews(stream);t=performance.now();
      }
    }
    if(active()&&!capped&&table.count==null)await learnCount(s,visited-before);
  }
  if(!active())return;
  let sectionCounts;
  if(sectionHits){
    total=0;sectionCounts=[];
    if(includeSubject){
      const subject=relationSeeds[0];
      if(subject){hits.push({s:subject.s,begin:0,pos:subject.i,n:1});total=1;}
      sectionCounts.push({kind:'self',label:'האדם עצמו',count:subject?1:0});
    }
    for(let k=0;k<sectionHits.length;k++){
      if(sectionAges[k].length){
        sectionAges[k].sort((a,b)=>a.birth-b.birth||a.s-b.s||a.pos-b.pos);
        for(const x of sectionAges[k])sectionHits[k].push({s:x.s,pos:x.pos,n:1});
      }
      let n=0;for(const block of sectionHits[k]){block.begin=total;total+=block.n;n+=block.n;hits.push(block)}
      sectionCounts.push({kind:sections[k],count:n});
    }
  }
  if(includeSubject&&!sections){
    const subject=relationSeeds[0];
    if(subject){
      for(const block of hits)block.begin++;
      hits.unshift({s:subject.s,begin:0,pos:subject.i,n:1});
      total++;
    }
  }
  let shown=visibleCount(total),output=visible;
  if(link&&allPeople){
    const scoped=projectPeople(allPeople,sources);
    if(scoped){
      const mergedHits=personHits(scoped,false,sources.every((s,i)=>!i||s>sources[i-1]));
      shown=mergedHits.sync(hits);output=mergedHits.list;
    }
  }
  const data=await firstRows(output);
  if(!active())return;
  if(link)linkedResults=output;else results=visible;
  keepResult(key,output,shown,capped,msg.offset||grouped?null:data,savedGroup(data));
  send({tag:'found',total:shown,data,capped,sectionCounts});
}
async function process(msg,token){
  if(msg.op==='buildSlim')return buildSlim(msg.file);
  if(msg.op==='buildQuick')return buildQuick(msg.file,[],msg.previous);
  if(msg.op==='attachQuick'){
    for(const t of collections){
      const idx=t.indexFile;
      if(idx?.file.name===msg.name)try{idx.quick=quickDirectory(idx,msg.quick)}catch{}
    }
    return;
  }
  if(msg.op==='preparePool'){
    if(!collections.every(t=>eligibleBatch(t.indexFile)))prepareNumberPool(msg.paused);
    if(!msg.paused)for(const t of collections)if(t.indexFile?.quick)warmQuick(t.indexFile).catch(()=>{});
    return;
  }
  if(msg.op==='warmWords')return collections.every(t=>eligibleBatch(t.indexFile))?undefined:warmWords();
  if(msg.op==='columnSeeds')return columnSeeds(msg);
  if(msg.op==='checkColumns')return checkColumns(msg);
  if(msg.op==='buildPeople')return buildPeople(msg);
  if(msg.op==='peopleScope'){
    resultCache.clear();
    const view=msg.sources&&allPeople?projectPeople(allPeople,msg.sources):allPeople;
    installPeople(view,true);
    postMessage({tag:'peopleScope',request:msg.request,summary:view?{lines:view.lines,removed:view.removed}:null});
    return;
  }
  if(msg.op==='installPeople'){
    resultCache.clear();
    installPeople(msg.index);
    if(people)for(const [s,n] of people.counts.entries()){
      if(n==null)continue;
      if(msg.anchors?.[s])for(const [pos,key] of msg.anchors[s])collections[s].keys.set(pos,key);
      await learnCount(s,n);
    }
    return;
  }
  if(msg.op==='autoBuild')return prepareAutomatic(msg);
  if(msg.op==='autoAttach'){
    const {token,s,profile,persistent}=msg;
    const t=collections[s];
    try{
      if(!t||t.fileId!==msg.id||t.label!==msg.label)throw Error();
      const result=await attachIndex(msg.file,s,{automatic:true,persistent,profile});
      postMessage({tag:'autoReady',token,...result});
    }catch{postMessage({tag:'autoReady',token,s,failed:true})}
    return;
  }
  if(msg.op==='indexAttach'){
    try{postMessage({tag:'indexActive',...await attachIndex(msg.file,msg.s)})}
    catch(e){postMessage({tag:'indexStopped',text:reason(e)})}
    return;
  }
  if(msg.op==='indexRemove'){
    closeNumberPool();
    collections[msg.s].indexFile=null;resultCache.clear();
    postMessage({tag:'indexActive',s:msg.s,accelerated:null});return;
  }
  if(msg.op==='buildIndex')return buildPersistent(msg);
  if(msg.op==='warm'){try{await initSQLite()}catch{}return}
  if(msg.op==='count')return countTables(msg.items);
  if(msg.op==='anchors'){
    const t=collections[msg.index];
    if(t?.keySQL)for(const [pos,key] of msg.points)t.keys.set(pos,key);
    return;
  }
  if(msg.op==='order')return sortSheet(msg,token);
  if(msg.op==='window'){
    if(token!==generation||!msg.direct&&msg.serial!==serial)return;
    const guard=viewGuard(token);
    const data=msg.order?await sortedWindow(msg):msg.direct?await browseWindow(msg,guard):await page(msg.link?linkedResults:results,msg.start,msg.limit,guard);
    if(token!==generation)return;
    postMessage({tag:'window',serial:msg.serial,start:msg.start,request:msg.request,data:indexedHomes(data)});
    return;
  }
  if(msg.op==='learn')return learnCount(msg.s,msg.count);
  if(msg.op==='inspect')return inspectArchives(msg.files);
  if(msg.op==='streamDB')return streamDB(msg.file,msg.entry,msg.compare);
  if(msg.op==='open')await importFiles(msg.files);
  if(msg.op==='append'||msg.op==='remove')installPeople(null);
  if(msg.op==='append'){warnings=[];results=[];linkedResults=[];await importFiles(msg.files)}
  if(msg.op==='remove'){
    results=[];linkedResults=[];csvCache=null;
    for(const id of (msg.removeList||[msg.src]).sort((a,b)=>b-a)){
      const t=collections.splice(id,1)[0];
      if(t.grams)for(const g of t.grams)gramBytes-=g.filter?.byteLength||0;
      if(t.db&&!collections.some(a=>a.db===t.db))await engine.close(t.db);
    }
    warnings=[];ready();
  }
  if(msg.op==='demo'){matrix('נתוני דוגמה',msg.data);ready()}
  if(msg.op==='search'){
    if(msg.link)readingLinks=true;
    else pauseBackgroundReads(true);
    try{await search(msg,token)}
    finally{
      if(msg.link)readingLinks=false;
      else pauseBackgroundReads(false);
      if(!msg.link&&streaming?.token===token){
        const last=streaming;
        while(last.pending.length&&last===streaming&&token===generation)await serviceViews(last);
        if(streaming===last)streaming=null;
      }
    }
  }
  if(msg.op==='page'&&(msg.link||serial===msg.serial)){
    let data=await page(msg.link?linkedResults:results,msg.start,msg.limit);
    if(msg.link&&allPeople&&!linkedResults?.people)data=await expandPeople(data,allPeople);
    postMessage({tag:'page',serial:msg.serial,data:indexedHomes(data),start:msg.start,uid:msg.uid,link:msg.link});
  }
}
let queue=Promise.resolve(),workerTask=null;
onmessage=e=>{
  const msg=e.data;
  if(msg.op==='pauseWarm'){warmPaused=msg.paused;return}
  if(msg.op==='cancelTickets'){cancelledThrough=msg.through;stopWordReads(cancelledThrough);return}
  if(msg.op==='digitInit'||msg.op==='digitSearch'||msg.op==='wordSearch'){
    if(msg.op==='wordSearch')msg.ahead=readWordAhead(msg).catch(()=>undefined);
    // Free numeric scans own their output buffers and never use the
    // dictionary reader's active page map. Overlap the two requests
    // already bounded by parallelNumbers instead of serializing their I/O.
    if(msg.op==='digitSearch'&&laneIndexes?.get(msg.slot)?.file.readRanges&&
      msg.requests.length===1&&msg.requests[0].field==null&&/^\d{1,16}$/.test(msg.requests[0].raw||msg.requests[0].alias)){
      numericMessage(msg).catch(()=>postMessage({ticket:msg.ticket}));
      return;
    }
    // A dictionary decoder can yield between chunks. Preserve per-lane
    // ordering so another ticket cannot overwrite its prefetched pages.
    queue=queue.then(()=>numericMessage(msg)).catch(()=>postMessage({ticket:msg.ticket}));
    return;
  }
  if(['cancelOrder','order','cancel','append','remove'].includes(msg.op)||msg.op==='search'&&!msg.link)orderGeneration++;
  if(msg.op==='cancelOrder'){if(!msg.keep)activeOrder=null;return}
  if(msg.op==='autoSeed'){provideIndexSource(msg);return}
  if(streaming&&streaming.token===generation&&msg.link&&
     ((msg.op==='search'&&canUseRelations(msg))||msg.op==='page')){
    msg.priorityToken=msg.op==='search'?++relatedGeneration:relatedGeneration;
    streaming.pending.unshift(msg);return;
  }
  if(streaming&&streaming.token===generation&&streaming.serial===msg.serial&&!msg.direct&&!msg.link&&
     (msg.op==='window'||msg.op==='page')){
    if(msg.op==='page')streaming.pending=streaming.pending.filter(r=>r.link||r.op!=='page');
    streaming.pending.push(msg);return;
  }
  if(msg.op==='indexAck'||msg.op==='abortIndex'){
    if(writingIndex){
      if(msg.op==='abortIndex')writingIndex.cancelled=true;
      const done=writingIndex.ack;writingIndex.ack=null;done?.();
    }
    return;
  }
  if(msg.op==='written'){const done=blockWritten;blockWritten=null;done?.();return}
  if(msg.op==='cancelLink'){relatedGeneration++;linkedResults=[];return}
  if(msg.op==='cancel'||msg.op==='search'&&!msg.link)cancelNumbers();
  if(msg.op==='cancel'){generation++;results=[];return}
  if(msg.op==='append'||msg.op==='remove'){closeNumberPool();warmCycle++;generation++;relatedGeneration++;forgetSearch();for(const t of collections)t.lanes?.clear()}
  if(msg.op==='search'&&!msg.link&&msg.sentAt!=null){
    msg.dispatchMs=Math.max(0,performance.timeOrigin+performance.now()-msg.sentAt);
    msg.busy=workerTask;
  }
  const token=msg.op==='order'?orderGeneration:msg.op==='search'?(msg.link?++relatedGeneration:++generation):generation;
  queue=queue.then(async()=>{
    if(msg.op==='search'&&!msg.link&&token!==generation)return;
    if(msg.op==='columnSeeds'&&token!==generation){
      for(const port of msg.ports){port.postMessage({cancelled:true});port.close()}
      return;
    }
    workerTask=msg.op;
    try{await process(msg,token)}finally{workerTask=null}
  }).catch(e=>postMessage({tag:'error',link:msg.link,uid:msg.uid,request:msg.request,serial:msg.serial,text:reason(e)}));
};
