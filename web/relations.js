// Domain-separated 25-bit fingerprints. These are only a filter. Every candidate
// is checked with relationTest against its original, normalized source values.
function linkHash(domain,text){
  let h=0x811c9dc5^domain;
  for(let i=0;i<text.length;i++)h=Math.imul(h^text.charCodeAt(i),16777619);
  h=Math.imul(h^(h>>>16),0x7feb352d);
  h=Math.imul(h^(h>>>15),0x846ca68b);
  return (h^(h>>>16))&0x1ffffff;
}
const relationDirectoryBytes=(8192*2+1)*4;
class RelationBuilder{
  constructor(m){
    this.map=m;this.total=0;
    this.buckets=new Array(8192);
    this.family=hasFamily(m);this.address=hasAddress(m);
  }
  add(domain,text,i){
    if(!text)return;
    const hash=linkHash(domain,text),id=hash>>>12;
    (this.buckets[id]??=[]).push(((hash&4095)*524288+i)>>>0);
    this.total++;
  }
  addRow(row,i){
    if(this.family){
      const a=getLinks(row,this.map);
      if(a.id){
        const add=(key,domain,id)=>{
          if(!id)return;
          const col=this.map[key],route=this.shared?.routes.get(col);
          if(route){
            const raw=value(row,this.map,key);
            if(col===this.shared.mapping.number){
              if(/^\d{1,9}$/.test(raw))return;
            }else{
              const parts=/^([a-z]{0,8})(\d{1,9})$/i.exec(raw);
              if(parts){
                const prefix=parts[1].toLowerCase();
                route.prefix??=prefix;
                if(route.prefix===prefix){
                  if(route.last!==i){
                    route.values.push(Number('1'+parts[2])*idStride+i);
                    route.last=i;this.shared.memory+=12;
                  }
                  return;
                }
              }
            }
          }
          this.add(domain,id,i);
        };
        add('key',1,a.id);
        add('parent1',2,ref(value(row,this.map,'parent1')));
        add('parent2',2,ref(value(row,this.map,'parent2')));
        add('spouse',3,a.partner);
        for(const kid of a.kids)add('kids',4,kid);
      }
    }
    if(this.address&&!this.shared?.addressFields)this.add(5,building(row,this.map),i);
  }
  async store(out){
    if(!this.total)return null;
    const buf=new Uint8Array(this.total*4+8192);
    const info=new Uint8Array(relationDirectoryBytes),offsets=new Uint32Array(info.buffer,0,8193),checks=new Uint32Array(info.buffer,8193*4);
    let p=0;
    for(let j=0;j<8192;j++){
      offsets[j]=p;
      if(!this.buckets[j])continue;
      const sorted=Uint32Array.from(this.buckets[j]).sort();
      this.buckets[j]=null;
      let k=1;
      for(let i=1;i<sorted.length;i++)if(sorted[i]!==sorted[k-1])sorted[k++]=sorted[i];
      const last=sorted[k-1],l=Math.min(30,Math.max(0,Math.floor(Math.log2((last+1)/k))));
      if(efSize(k,last,l)<k*4+1)p=putEF(buf,p,sorted,k,l);
      else{
        buf[p++]=255;
        buf.set(new Uint8Array(sorted.buffer,0,k*4),p);
        p+=k*4;
      }
      checks[j]=indexCheck(buf.subarray(offsets[j],p));
    }
    offsets[8192]=p;
    if(this.total>=16384&&out.linkDirs){
      const desc={at:out.size,info:0,len:p,dir:out.linkDirs.length};
      out.linkDirs.push({offsets,checks});
      await out.write(buf.subarray(0,p));
      return desc;
    }
    const [bin,z]=compactBytes(info);
    const desc={at:out.size,info:bin.length,raw:z?info.length:0,crc:indexCheck(info),len:p};
    await out.write(bin);await out.write(buf.subarray(0,p));
    return desc;
  }
}
// Store the same range of buckets for every segment together. A parent
// lookup then reads one small directory page even on a multi-million-row table.
const linkWidth=32,linkStride=2*linkWidth+1;
async function storeLinkDirs(out){
  const count=out.linkDirs.length;
  if(!count)return;
  const width=count*linkStride,bytes=new Uint8Array(8192/linkWidth*width*4);
  const view=new Uint32Array(bytes.buffer),crc=[];
  for(let key=0,p=0;key<8192;key+=linkWidth){
    const start=p;
    for(const {offsets,checks} of out.linkDirs){
      view.set(offsets.subarray(key,key+linkWidth+1),p);
      view.set(checks.subarray(key,key+linkWidth),p+linkWidth+1);
      p+=linkStride;
    }
    crc.push(indexCheck(bytes.subarray(4*start,4*p)));
  }
  out.linkDirs=[];
  const part={at:out.size,len:bytes.length,count,crc};
  await out.write(bytes);
  return part;
}
function relationRange(idx,part,key){
  if(part.dir==null){
    const {offset,checks}=linkDirectory(idx,part);
    return [offset[key],offset[key+1],checks[key]];
  }
  const dir=idx.meta.linkDirs,j=Math.floor(key/linkWidth);
  const len=dir.count*linkStride*4,at=dir.at+j*len;
  const page=linkPage(idx,at,len,dir.crc[j]);
  const values=new Uint32Array(page.buffer,page.byteOffset,page.length/4);
  const k=part.dir*linkStride+key%linkWidth;
  return [values[k],values[k+1],values[k+linkWidth+1]];
}
function canUseRelations(msg){
  if(!msg.link||msg.src!==msg.item?.s)return false;
  const idx=collections[msg.src]?.indexFile;
  return sameLinkMap(idx?.meta.relations,msg.maps[msg.src],msg.link==='building');
}
function relevantLinks(msg,m){
  const a=getLinks(msg.item.row,m),groups=new Map();
  function need(domain,value){
    if(!value)return;
    (groups.terms??=[]).push([domain,value]);
    const hash=linkHash(domain,value),id=hash>>>12;
    if(!groups.has(id))groups.set(id,new Set());
    groups.get(id).add(hash&4095);
  }
  if(['parentsFamily','spouseFamily','family'].includes(msg.link)){
    const kinds=msg.link==='parentsFamily'?['parents','siblings']:
      msg.link==='spouseFamily'?['spouses','kids']:['parents','siblings','spouses','kids'];
    for(const kind of kinds){
      const nested=relevantLinks({...msg,link:kind},m);
      for(const [domain,value] of nested.terms||[])need(domain,value);
    }
    return groups;
  }
  switch(msg.link){
    case 'building':need(5,building(msg.item.row,msg.maps?.[msg.item.s]||m,msg.home));break;
    case 'parents':
      for(const id of a.parents)need(1,id);
      if(m.kids!=null)need(4,a.id);
      break;
    case 'kids':
      for(const id of a.kids)need(1,id);
      if(m.parent1!=null||m.parent2!=null)need(2,a.id);
      break;
    case 'siblings':for(const id of a.parents)need(2,id);break;
    case 'spouses':need(1,a.partner);need(3,a.id);break;
  }
  return groups;
}
function linkDirectory(idx,part,input){
  if(idx.cache.has(part))return idx.cache.get(part);
  let bytes=input||indexSlice(idx.file,part.at,part.info);
  if(part.raw){
    checkIndex(part.raw===relationDirectoryBytes);
    bytes=unpackBytes(bytes,part.raw);
  }
  checkIndex(bytes.length===relationDirectoryBytes&&indexCheck(bytes)===part.crc);
  const offset=new Uint32Array(bytes.buffer,bytes.byteOffset,8193);
  checkIndex(offset[0]===0&&offset[8192]===part.len);
  const checks=new Uint32Array(bytes.buffer,bytes.byteOffset+8193*4,8192);
  return keepDirectory(idx,part,{offset,checks,weight:bytes.length});
}
// Navigating to a sibling or another address match commonly reuses the
// same posting pages. Keep a bounded working set alongside the directories.
function linkPage(idx,at,n,crc,input){
  idx.linkPages??=new Map();
  let page=idx.linkPages.get(at);
  if(page){
    idx.linkPages.delete(at);idx.linkPages.set(at,page);return page;
  }
  page=input||indexSlice(idx.file,at,n);
  checkIndex(indexCheck(page)===crc);
  if(n<=65536){
    idx.linkBytes??=0;
    while(idx.linkPages.size&&(idx.linkPages.size>=4096||idx.linkBytes+n>6291456)){
      const oldest=idx.linkPages.keys().next().value;
      idx.linkBytes-=idx.linkPages.get(oldest).length;idx.linkPages.delete(oldest);
    }
    idx.linkBytes+=n;idx.linkPages.set(at,page);
  }
  return page;
}
function relationRows(idx,seg,wanted){
  const part=seg.links;
  if(!wanted.size)return [];
  const hits=wanted.shared?.get(seg)||new Set();
  if(!part||seg.addressFields&&wanted.terms?.[0][0]===5)return [...hits].sort((a,b)=>a-b);
  for(const [key,codes] of wanted){
    const [start,end,crc]=relationRange(idx,part,key);
    checkIndex(end>=start&&end<=part.len);
    if(start===end)continue;
    const page=linkPage(idx,part.at+part.info+start,end-start,crc);
    const emit=v=>{
      if(codes.has(v>>>19)){
        const local=v&524287;
        checkIndex(local<seg.n);
        hits.add(local);
      }
    };
    if(page[0]===255){
      checkIndex((page.length-1)%4===0);
      const dv=new DataView(page.buffer,page.byteOffset,page.byteLength);
      for(let i=1;i<page.length;i+=4)emit(dv.getUint32(i,true));
    }else getEF(page,0,page.length*8,emit);
  }
  return Array.from(hits).sort((a,b)=>a-b);
}

// Combine small, non-contiguous reads into one browser operation per phase.
// This fetches only the required fingerprint buckets, in file order.
function* rangeBatches(file,jobs){
  if(!jobs.length)return;
  jobs.sort((a,b)=>a.at-b.at);
  for(let k=0;k<jobs.length;){
    let n=0,start=k;const slices=[];
    while(k<jobs.length&&slices.length<64&&n<2097152){
      // Consecutive compressed pages share a physical read. Keep each CRC
      // and decoder independent even when a column spans hundreds of pages.
      const at=jobs[k].at;
      let end=at;
      do{
        const job=jobs[k++];
        checkIndex(job.at>=0&&job.n>0&&job.at+job.n<=file.size);
        end+=job.n;n+=job.n;
      }while(k<jobs.length&&jobs[k].at===end&&n<2097152);
      slices.push(file.slice(at,end));
    }
    yield {slices,start,end:k,n};
  }
}
function applyRanges(jobs,start,end,data){
  for(let j=start,offset=0;j<end;j++){
    const job=jobs[j];
    job.apply(job.view?data.subarray(offset,offset+job.n):data.slice(offset,offset+job.n));offset+=job.n;
  }
}
function gatherRanges(file,jobs){
  for(const {slices,start,end,n} of rangeBatches(file,jobs)){
    const data=file.localBase?file.bytes(slices):indexSlice(slices.length>1?new Blob(slices):slices[0],0,n);
    if(file.localBase)requestedBytes+=data.length;
    applyRanges(jobs,start,end,data);
  }
}
// Integer IDs, parent and partner references share sorted pages with free
// search. The three address fields already have independent posting lists.
// Source verification remains mandatory for both old and new candidates.
function sharedLinks(idx,wanted,segments){
  const shared=wanted.shared=new Map();
  const address=wanted.terms?.find(([domain])=>domain===5);
  const states=[];
  if(address){
    const parts=JSON.parse(address[1]);
    const tests=addressColumns.map((key,i)=>({
      group:idx.meta.home?homeGroups[key]:idx.meta.relations[key],match:x=>x===parts[i]||ref(x)===parts[i]
    }));
    states.push(...intersectBatch(idx,segments.filter(s=>s.addressFields),{tests,required:[]}));
  }else{
    const requests=new Map();
    for(const seg of segments)for(const group of [seg,...seg.routes||[]]){
      const domains=group===seg?seg.numberDomains:group.domains;
      if(!domains)continue;
      for(const [domain,text] of wanted.terms||[]){
        if(!domains.includes(domain))continue;
        const parts=/^([a-z]{0,8})(\d{1,9})$/i.exec(text);
        if(!parts||parts[1].toLowerCase()!==(group.prefix||''))continue;
        const key=parts[2];
        if(!requests.has(key))requests.set(key,[]);
        requests.get(key).push({seg,pages:group.numbers});
      }
    }
    for(const [key,items] of requests){
      lookupNumbers(idx,items,numberRanges(key,false));
      states.push(...items);
    }
  }
  for(const {seg,mask,none} of states){
    if(!mask||none)continue;
    if(!shared.has(seg))shared.set(seg,new Set());
    const rows=shared.get(seg);
    for(let j=0;j<mask.length;j++)for(let b=mask[j];b;b&=b-1){
      const i=j*32+31-Math.clz32(b&-b);
      if(i<seg.n)rows.add(i);
    }
  }
  idx.readAhead=null;
}
// Translate omitted physical rows once, before collecting SQLite keys.
// Keep only one bounded batch of rows. Large buildings still stream.
async function relationshipBatch(table,idx,wanted,from,end){
  const {segments,omit}=idx.meta,candidates=new Map(),positions=[];
  for(let j=from;j<end;j++){
    const seg=segments[j];
    let offsets=relationRows(idx,seg,wanted);
    if(omit?.length)offsets=offsets.map(r=>logicalRow(omit,seg.start+r))
      .filter(i=>i>=0).map(i=>i-seg.start);
    candidates.set(seg,offsets);
    for(const offset of offsets){
      if(positions.length>128)break;
      positions.push(seg.start+offset);
    }
  }
  let rows;
  if(table.tree&&positions.length>=3&&positions.length<=128){
    const data=await sparseRows(table,positions);
    if(data)rows=new Map(positions.map((pos,i)=>[pos,data[i]]));
  }
  return {candidates,rows};
}
function prepareLinks(idx,wanted,from,end){
  if(idx.meta.compact>=2&&wanted.size){
    sharedLinks(idx,wanted,idx.meta.segments.slice(from,end));
    if(wanted.terms?.[0][0]===5&&idx.meta.segments.slice(from,end).every(s=>s.addressFields))return;
  }
  if(!wanted.size||wanted.size>256||end-from===1&&wanted.size===1)return;
  const dirs=[],buckets=[];
  for(let i=from;i<end;i++){
    const part=idx.meta.segments[i].links;
    if(part&&part.dir==null&&!idx.cache.has(part)){
      checkIndex(part.info<=relationDirectoryBytes);
      dirs.push({at:part.at,n:part.info,apply:b=>linkDirectory(idx,part,b)});
    }
  }
  gatherRanges(idx.file,dirs);
  for(let i=from;i<end;i++){
    const part=idx.meta.segments[i].links;
    if(!part)continue;
    for(const key of wanted.keys()){
      const [start,stop,crc]=relationRange(idx,part,key);
      const at=part.at+part.info+start,n=stop-start;
      checkIndex(n>=0&&stop<=part.len);
      if(n&&n<=65536&&!idx.linkPages?.has(at))
        buckets.push({at,n,apply:b=>linkPage(idx,at,n,crc,b)});
    }
  }
  gatherRanges(idx.file,buckets);
}
