// Versioned, read-only companion index. The original file is never opened for writing.
// Each segment has independent dictionaries and inverted row lists, so RAM use during
// construction depends on one segment rather than the size of the database.
const idxEncoder=new TextEncoder(),idxDecoder=new TextDecoder('utf-8',{fatal:true});
const indexMagic='AGLOCAL8',idxVersion=1;
const idxFields=['first','last','person','city','street','house','booth','place','address','dest'];
let writingIndex=null;
// Same CRC-32 as earlier files, four bytes per iteration on large blocks.
let crcTables;
function indexCheck(b){
  let value=-1,i=0;
  if(b.length>=1024){
    if(!crcTables){
      crcTables=[crcMap];
      for(let j=1;j<=3;j++)crcTables.push(crcTables[j-1].map(v=>crcMap[v&255]^(v>>>8)));
    }
    const [t0,t1,t2,t3]=crcTables,view=new DataView(b.buffer,b.byteOffset,b.byteLength);
    for(;i+4<=b.length;i+=4){
      value^=view.getUint32(i,true);
      value=t3[value&255]^t2[(value>>>8)&255]^t1[(value>>>16)&255]^t0[value>>>24];
    }
  }
  for(;i<b.length;i++)value=crcMap[(value^b[i])&255]^(value>>>8);
  return (value^-1)>>>0;
}
function indexError(){problem('קובץ האינדקס פגום או חלקי. בחרו אינדקס תקין או בנו אותו מחדש.')}
function checkIndex(ok){if(!ok)indexError()}
async function indexIdentity(t){
  const raw=t.dbFile||t.file;
  const meta=JSON.stringify([idxVersion,...(t.leadingHeader?["header-1"]:[]),...(infer(t.cols).number==null?[]:["visible-1"]),t.file.name,t.file.size,t.file.lastModified,t.label,t.cols,raw.size]);
  const parts=[meta];
  for(let i=0;i<=16;i++){
    const at=Math.floor(Math.max(0,raw.size-8192)*i/16);
    parts.push(raw.slice(at,at+8192));
    if(raw.size<8192)break;
  }
  if(raw.localBase)parts.splice(1,parts.length-1,raw.bytes(parts.slice(1)));
  const dig=await crypto.subtle.digest('SHA-256',await new Blob(parts).arrayBuffer());
  return Array.from(new Uint8Array(dig),x=>x.toString(16).padStart(2,'0')).join('');
}
const idxWordPattern=/[א-ת]+|[a-z]+/g;
function indexNormalize(x){
  if(!x)return '';
  return /^[א-ת0-9a-zA-Z ._:/@+-]+$/.test(x)&&!x.includes('  ')?x.toLowerCase():norm(x);
}
class PostingGroup{
  constructor(label,segment){
    this.label=label;this.segment=segment;this.keys=new Map();this.lists=[];this.entries=0;
  }
  add(key,row){
    if(this.skip)return;
    let list=this.keys.get(key);
    if(!list){
      // Split before a large field dictionary can be dropped: the compact
      // index shares those same lists with free search.
      if(this.label>=0&&this.segment.digits&&this.keys.size===80000)this.segment.flush=true;
      if(this.label>=0&&!this.segment.digits&&this.keys.size>=85000){
        // Very high-cardinality fields can still be searched with the full-text index.
        this.skip=true;this.keys.clear();this.lists=[];return;
      }
      this.keys.set(key,list=[]);this.lists.push(list);
      this.segment.memory+=136+(typeof key==='string'?key.length*2:0);
    }
    if(list.length&&list[list.length-1]===row)return;
    list.push(row);this.entries++;this.segment.memory+=11;
  }
  async store(out,n){
    return storeCompact(this,out,n);
  }
}
// Keep a leading 1 before the original digits. This preserves the difference
// between a typed prefix and numeric equality with optional leading zeros.
const idStride=524288,idPageSize=4096;
function numberRanges(q,prefix){
  const ranges=[];
  for(let length=1,base=10;length<=9;length++,base*=10){
    if(+q<base)ranges.push([base+(+q),base+(+q)]);
    if(prefix&&q.length<=length){
      const factor=10**(length-q.length);
      ranges.push([base+q*factor,base+(+q+1)*factor-1]);
    }
  }
  return ranges.sort((a,b)=>a[0]-b[0]);
}
function lookupNumbers(idx,states,ranges){
  const jobs=[];
  for(const state of states){
    const {seg}=state;
    let first=0;
    for(const part of state.pages||seg.numbers){
      while(first<ranges.length&&ranges[first][1]<part.min)first++;
      if(first===ranges.length)break;
      if(ranges[first][0]>part.max)continue;
      const begin=first;
      const apply=values=>{
        for(let k=begin;k<ranges.length&&ranges[k][0]<=part.max;k++){
          const [low,high]=ranges[k];
          if(low>part.max||high<part.min)continue;
          let lo=0,hi=values.length;
          while(lo<hi){
            const mid=(lo+hi)>>>1;
            if(values[mid]<low*idStride)lo=mid+1;else hi=mid;
          }
          for(;lo<values.length&&values[lo]<(high+1)*idStride;lo++){
            const row=values[lo]%idStride;
            checkIndex(Number.isInteger(row)&&row>=0&&row<seg.n);
            state.mask??=new Uint32Array(Math.ceil(seg.n/32));
            state.mask[row>>>5]|=1<<(row&31);
          }
        }
      };
      if(idx.cache.has(part))apply(idx.cache.get(part).values);
      else jobs.push({at:part.at,n:part.len,apply:bytes=>{
        const values=decodeNumbers(part,bytes);
        keepDirectory(idx,part,{values,weight:values.byteLength});apply(values);
      }});
    }
  }
  gatherRanges(idx.file,jobs);
  for(const state of states)if(!state.mask)state.none=true;
}
class IndexSegment{
  constructor(start,ids,numeric,relations,linksOnly,phoneColumn,mapping){
    this.phoneColumn=phoneColumn;
    this.links=relations?new RelationBuilder(relations):null;
    this.linksOnly=linksOnly;
    this.start=start;this.n=0;this.memory=0;this.groups=new Map();
    if(linksOnly)return;
    this.mapping=mapping;
    if(numeric&&mapping.born!=null&&mapping.death!=null){
      this.fixedAges=[];this.lastDeath=-1;
    }
    if(numeric)this.digits=new Map();
    if(mapping.number!=null&&numeric)this.identities=[];
    if(mapping.person!=null||!numeric&&nameMapping(mapping).some(i=>i!=null)){
      this.names=new PostingGroup(-3,this);this.groups.set(-3,this.names);
    }
    this.words=new PostingGroup(-1,this);this.groups.set(-1,this.words);

    if(numeric&&mapping.address!=null&&ids.includes(mapping.address)){
      this.homes=homeFields.map(()=>new AddressColumn());
    }
    this.fields=[];
    for(const id of ids){
      if(numeric&&id===mapping.person&&id!==mapping.first&&id!==mapping.last)continue;
      const g=new PostingGroup(id,this);this.groups.set(id,g);this.fields[id]=g;
    }
    if(numeric&&this.links){
      // Use each numeric column once, including for reverse family lookups.
      this.routes=new Map();
      this.links.shared=this;
      this.addressFields=this.links.address&&(!!this.homes||addressColumns.every(k=>this.fields[mapping[k]]));
      for(const [key,domain] of [['key',1],['parent1',2],['parent2',2],['spouse',3],['kids',4]]){
        const col=mapping[key];
        if(col==null||this.fields[col]||col===phoneColumn||col===mapping.person)continue;
        if(!this.routes.has(col))this.routes.set(col,{domains:[],values:[]});
        this.routes.get(col).domains.push(domain);
      }
    }
  }
  append(rows,nCols){
    for(const row of rows){
      const i=this.n++;
      if(this.links)this.links.addRow(row,i);
      if(this.linksOnly)continue;
      if(this.fixedAges){
        const until=value(row,this.mapping,'death');
        if(until){
          const months=ageMonths(parseDate(value(row,this.mapping,'born')),parseDate(until));
          this.fixedAges.push(i-this.lastDeath,Math.max(-1,months)+1);
          this.lastDeath=i;
          if(this.fixedAges.length>65536)this.fixedAges=null;
        }
      }
      if(this.names){
        const name=norm(displayName(row,this.mapping));
        if(name)for(const token of name.split(' '))this.names.add(token,i);
      }
      if(this.identities){
        const text=norm(value(row,this.mapping,'number'));
        if(/^\d{1,9}$/.test(text)){
          this.identities.push(Number('1'+text)*idStride+i);
          this.memory+=12;
        }else if(text){
          this.formatted=true;
          if(/^[0-9]|^[- ]+[0-9]/.test(text)){
            if((this.extraCount??=0)<4096&&text.length<=40){
              (this.extraNumbers??=[]).push([i,text]);
              this.extraCount++;
            }else this.extraCount=Infinity;
          }
        }
      }
      for(let j=0;j<nCols;j++){
        let raw=row[j]||'';
        if(this.homes&&j===this.mapping.address){
          const location=readHome(row,this.mapping);
          for(let k=0;k<homeFields.length;k++)this.homes[k].add(location[homeFields[k]]);
          // Unstructured and atypical addresses still participate in free search.
          const number=[location.house,location.apartment].filter(Boolean).join('/');
          raw=location.address===[location.street,number,location.city].join(' ')?'':location.address;
          this.memory+=50;
        }
        const v=indexNormalize(raw);
        this.fields[j]?.add(v,i);
        if(!v)continue;
        if(this.digits)addFreeText(this,row,i,j,v);
        else for(const word of v.match(idxWordPattern)||[])this.words.add(word,i);
      }
    }
  }
  async store(out){
    const desc={start:this.start,n:this.n,parts:{}};
    if(this.fixedAges&&this.fixedAges.length<=this.n/3){
      const bytes=new Uint8Array(this.fixedAges.length*3);
      let at=0;
      for(const v of this.fixedAges)at=putV(bytes,at,v);
      if(at<=this.n/4){
        desc.fixedAges='';
        for(let j=0;j<at;j+=12288)
          desc.fixedAges+=btoa(String.fromCharCode(...bytes.subarray(j,Math.min(at,j+12288))));
      }
    }
    for(const [tag,g] of this.groups){
      const part=await g.store(out,this.n);
      if(part)desc.parts[tag]=part;
    }
    if(this.homes)for(const [i,column] of this.homes.entries())
      desc.parts[homeKeys[i]]=await column.store(out);
    if(this.digits)desc.digits=await storeDigitColumns(this,out);
    if(this.identities){
      if(this.formatted){
        desc.formatted=true;
        if(this.extraCount!==Infinity)desc.extraNumbers=this.extraNumbers||[];
      }
      await storeIdentityPages(desc,Float64Array.from(this.identities).sort(),out);
    }
    if(this.addressFields)desc.addressFields=true;
    if(this.routes){
      for(const [col,{domains,values,prefix}] of this.routes){
        if(col===this.mapping.number){
          desc.numberDomains=domains;
        }else if(values.length){
          const route={domains,prefix};
          await storeIdentityPages(route,Float64Array.from(values).sort(),out);
          (desc.routes??=[]).push(route);
        }
      }
    }
    if(this.links)desc.links=await this.links.store(out);
    return desc;
  }
}
function checkBuild(job){
  if(job.cancelled)throw Error('!בניית האינדקס בוטלה.');
}
async function buildPersistent(msg){
  const t=collections[msg.s],job=writingIndex={cancelled:false,ack:null};
  let total=0,segment,stamp=0;
  const begin=performance.now();
  const out={size:0,lex:[],linkDirs:[],shared:new Map(),async write(data){
    checkBuild(job);this.size+=data.byteLength;
    await new Promise(resolve=>{
      job.ack=resolve;
      postMessage({tag:'indexBytes',data},[data.buffer]);
    });
    checkBuild(job);
  }};
  function report(force=false){
    const now=performance.now();
    if(force||now-stamp>180){
      stamp=now;
      postMessage({tag:'indexProgress',s:msg.s,total,size:out.size,seconds:(now-begin)/1000});
    }
  }
  try{
    if(!t?.file)problem('תחילה יש לטעון קובץ נתונים.');
    const identity=await indexIdentity(t);
    const ids=[...new Set(idxFields.map(k=>msg.mapping[k]).filter(x=>Number.isInteger(x)&&x>=0&&x<t.cols.length))];
    const relations=msg.relations===false?null:linkMapping(msg.mapping);
    const linksOnly=!!msg.linksOnly&&!!relations;
    const meta={version:3,identity,total:0,segments:[],keys:[],numeric:!!msg.numeric&&!linksOnly,ids:linksOnly?[]:ids,lex:out.lex,relations,linksOnly,phoneColumn:msg.mapping.phone??null};
    if(meta.numeric&&msg.mapping.address!=null){
      meta.home=homeMapping(msg.mapping);
      meta.version=4;
    }
    meta.compact=meta.home?3:meta.numeric?2:0;
    meta.nameColumns=nameMapping(msg.mapping);
    meta.numberColumn=msg.mapping.number??null;
    meta.populated=t.cols.map(()=>false);
    // Only store row positions for very sparse fields. A filtered view
    // can then decide whether to show them without a second full scan.
    const sparse=new Map(t.cols.map((_,i)=>[i,[]]));
    const today=new Date();
    if(msg.mapping.born!=null)meta.ageSource=ageColumns(msg.mapping);
    await out.write(idxEncoder.encode(indexMagic));
    let last=0;
    const raw={qs:{},custom:[],building:true};
    for await(const {data,pos} of searchBlocks(t,null,raw,{},true)){
      checkBuild(job);
      if(!data||pos!==total)problem('הקריאה נקטעה לפני סיום הטבלה.');
      if(meta.ageSource&&!meta.hasAge&&data.some(row=>calculatedAge(row,msg.mapping,today)))meta.hasAge=true;
      for(const [col,positions] of sparse){
        for(let i=0;i<data.length;i++)if(col===meta.home?.[0]?cleanAddress(data[i][col]):hasCellValue(data[i][col])){
          meta.populated[col]=true;
          if(positions.length===128){sparse.delete(col);break}
          positions.push(pos+i);
        }
      }
      if(!segment)segment=new IndexSegment(pos,meta.ids,meta.numeric,relations,linksOnly,meta.phoneColumn,msg.mapping);
      segment.append(data,t.cols.length);total+=data.length;
      if(segment.flush||segment.n>=524288||segment.memory+(segment.links?.total||0)*8>121*1048576){
        meta.segments.push(await segment.store(out));segment=null;
      }
      if(performance.now()-last>75){report();await waitTick();last=performance.now()}
    }
    if(segment)meta.segments.push(await segment.store(out));
    if(meta.home)meta.homeFilled=Object.fromEntries(homeFields.map(k=>[k,meta.segments.some(seg=>seg.parts[homeGroups[k]].size>1)]));
    meta.linkDirs=await storeLinkDirs(out);
    if(t.count!=null&&total!==t.count||await indexIdentity(t)!==identity)problem('הקובץ השתנה במהלך ההכנה. פתחו אותו מחדש.');
    meta.total=total;
    meta.sparse=Object.fromEntries([...sparse].filter(([,rows])=>rows.length&&rows.length*8<total));
    if(t.keys)for(const [pos,id] of t.keys)if(pos%batchSize===0&&pos<total)meta.keys.push([pos,String(id)]);
    // A final anchor also proves whether the last partial block has gaps.
    if(t.keySQL&&total&&(total-1)%batchSize){
      const [[lastKey]]=await query(t.db,'SELECT '+t.keySQL+t.from+' ORDER BY '+t.keySQL+' DESC LIMIT 1');
      meta.keys.push([total-1,String(lastKey)]);
    }
    const doc=idxEncoder.encode(JSON.stringify(meta)),tail=new Uint8Array(16);
    const dv=new DataView(tail.buffer);dv.setUint32(0,doc.length,true);dv.setUint32(4,indexCheck(doc),true);
    tail.set(idxEncoder.encode(indexMagic),8);
    await out.write(doc);await out.write(tail);
    report(true);
    postMessage({tag:'indexBuilt',s:msg.s,total,size:out.size});
  }catch(e){
    postMessage({tag:'indexStopped',text:reason(e),cancelled:job.cancelled});
  }finally{writingIndex=null}
}

// Only directories and postings needed by the current query are read. CRCs detect
// truncated or damaged companion files; source metadata and sampled bytes prevent
// accidentally joining an index to a different edition of the source.
function indexSlice(file,start,n){
  checkIndex(Number.isSafeInteger(start)&&Number.isSafeInteger(n)&&n>=0&&start>=0&&start+n<=file.size);
  const b=readBytes(file,start,start+n);checkIndex(b.byteLength===n);return b;
}
function indexHeader(file){
  checkIndex(file.size>=24);
  const tail=indexSlice(file,file.size-16,16),dv=new DataView(tail.buffer);
  const packed=file.packed&&file.name.endsWith('.agfast')&&idxDecoder.decode(tail.subarray(12))==='QZ01';
  checkIndex((packed||idxDecoder.decode(tail.subarray(8))===indexMagic)&&idxDecoder.decode(indexSlice(file,0,8))===indexMagic);
  const n=dv.getUint32(0,true),end=file.size-16-n;
  checkIndex(n>0&&n<128*1048576&&end>=8);
  const size=packed?dv.getUint32(8,true):0;
  if(packed)checkIndex(n<size&&size<=4*1048576);
  const bytes=indexSlice(file,end,n);
  const doc=packed?unpackBytes(bytes,size):bytes;
  checkIndex(indexCheck(doc)===dv.getUint32(4,true));
  return {meta:JSON.parse(idxDecoder.decode(doc)),end};
}
function readIndex(file,layout){
  const {meta,end}=indexHeader(file);
  const slim=meta.version===5;
  if(slim){
    checkIndex(meta.compact===2||meta.compact===3);
    meta.version=meta.compact===3?4:3;
    checkIndex(typeof meta.origin==='string'&&/^agron-auto-[0-9a-f]{32}\.agidx$/.test(meta.origin));
    checkIndex(Number.isSafeInteger(meta.sourceSize)&&meta.sourceSize>file.size);
  }else checkIndex(!meta.origin&&!meta.banks&&!meta.sourceSize);
  checkIndex((meta.version===idxVersion||meta.version===2||meta.version===3||meta.version===4)&&Array.isArray(meta.segments)&&Array.isArray(meta.ids)&&Array.isArray(meta.keys));
  if(meta.version===4)checkIndex(meta.compact===3&&Array.isArray(meta.home)&&meta.home.length===5&&
    meta.ids.includes(meta.home[0])&&meta.home.every(i=>i===null||Number.isInteger(i)&&i>=0));
  else checkIndex(!meta.home);
  const blocks=layout||[];
  if(slim){
    let room=32*1048576;
    checkIndex(Array.isArray(meta.banks)&&meta.banks.length<=32);
    for(const bank of meta.banks){
      checkIndex(!bank.info&&Number.isInteger(bank.count)&&bank.count>0&&bank.count<=262144&&
        Number.isInteger(bank.raw)&&bank.raw>=bank.len&&bank.raw<=12*1048576);
      room-=bank.raw+4*(bank.count+1);checkIndex(room>=0);
      blocks.push(bank);
    }
  }
  if(meta.version>=2){
    checkIndex(Array.isArray(meta.lex));
    for(const lex of meta.lex){
      checkIndex(Number.isSafeInteger(lex.len)&&lex.len>0&&lex.info==null);
      checkIndex(!lex.basis);
      if(lex.bank!=null){
        const bank=meta.banks?.[lex.bank];
        checkIndex(slim&&Number.isInteger(lex.bank)&&bank&&Number.isInteger(lex.count)&&lex.count>0&&lex.count<=bank.count&&
          Number.isInteger(lex.raw)&&lex.raw>0&&lex.raw<=12*1048576&&
          (lex.bits===0||lex.bits===32-Math.clz32(bank.count-1)));
        lex.basis=bank;
      }
      blocks.push(lex);
    }
  }
  if(meta.linkDirs){
    const p=meta.linkDirs;
    checkIndex(!p.info&&Number.isInteger(p.count)&&p.count>0&&p.count<=meta.segments.length&&
      p.len===8192/linkWidth*p.count*linkStride*4&&Array.isArray(p.crc)&&p.crc.length===8192/linkWidth);
    blocks.push(p);
  }
  let pos=0,at=8,dirs=0;
  for(const seg of meta.segments){
    checkIndex(seg.start===pos&&Number.isSafeInteger(seg.n)&&seg.n>0&&seg.n<=524288);
    pos+=seg.n;
    if(meta.home)checkIndex(homeKeys.every(key=>seg.parts[key]?.vector));
    for(const [key,p] of Object.entries(seg.parts)){
      if(p.vector){
        checkIndex(meta.home&&homeKeys.includes(+key)&&p.rows===seg.n&&p.info===0&&
          Number.isInteger(p.size)&&p.size>0&&p.size<=seg.n+1&&Number.isInteger(p.lex)&&!!meta.lex[p.lex]&&
          Number.isInteger(p.bytes)&&p.bytes>=0&&p.bytes<=3&&Number.isInteger(p.plain)&&p.plain>=p.len&&p.plain<=seg.n*5);
        blocks.push(p);continue;
      }
      checkIndex(Number.isInteger(p.size)&&p.size>0&&Number.isInteger(p.info)&&p.info>0&&(meta.version>=2?Number.isInteger(p.plain)&&p.plain>=p.size&&p.plain<=536870912&&p.len<=p.plain:p.len>=p.size));
      if(meta.version>=2)checkIndex(Number.isInteger(p.lex)&&!!meta.lex[p.lex]);
      else checkIndex(p.lex==null&&p.info>p.size*8);
      blocks.push(p);
    }
    if(meta.compact){
      checkIndex(Array.isArray(seg.digits));
      for(const p of seg.digits){
        checkIndex((!p.decimal||slim&&Array.isArray(p.decimal))&&!p.info&&Number.isInteger(p.width)&&p.width>0&&p.plain>=p.len&&p.plain<268435456&&
          (p.width>32||p.plain===p.width*seg.n));
        blocks.push(p);
      }
    }
    const validDomains=items=>Array.isArray(items)&&items.length<=5&&items.every(id=>Number.isInteger(id)&&id>=1&&id<=4);
    if(seg.extraNumbers)checkIndex(Array.isArray(seg.extraNumbers)&&seg.extraNumbers.length<=4096&&
      seg.extraNumbers.every(([i,v])=>Number.isInteger(i)&&i>=0&&i<seg.n&&typeof v==='string'&&v.length<=40));
    if(seg.numberDomains)checkIndex(meta.compact>=2&&seg.numbers&&validDomains(seg.numberDomains));
    if(seg.routes)checkIndex(meta.compact>=2&&Array.isArray(seg.routes)&&seg.routes.length<=5);
    if(seg.addressFields)checkIndex(meta.compact>=2&&hasAddress(meta.relations)&&(!!meta.home||addressColumns.every(k=>seg.parts[meta.relations[k]])));
    for(const group of [seg,...seg.routes||[]]){
      if(group!==seg)checkIndex(typeof group.prefix==='string'&&/^[a-z]{0,8}$/.test(group.prefix)&&validDomains(group.domains));
      if(!group.numbers&&group===seg)continue;
      checkIndex(Array.isArray(group.numbers));
      let prior=0,count=0;
      for(const p of group.numbers){
        if(meta.compact){
          count+=p.count;
          checkIndex(Number.isInteger(p.count)&&p.count>0&&p.count<=idPageSize&&p.len<=p.plain&&p.plain<=idPageSize*9&&
            count<=seg.n&&p.min>=prior&&p.max<2000000000);
          prior=p.max;
        }
        else checkIndex(p.len%8===0&&p.len<=8*idPageSize);
        checkIndex(!p.info&&Number.isInteger(p.min)&&Number.isInteger(p.max)&&p.min<=p.max);
        blocks.push(p);
      }
    }
    if(seg.links){
      checkIndex(meta.version>=2&&meta.relations&&Number.isInteger(seg.links.info));
      if(seg.links.dir!=null)checkIndex(seg.links.info===0&&seg.links.dir===dirs++);
      else checkIndex(seg.links.info>0);
      blocks.push(seg.links);
    }
  }
  for(const part of blocks.sort((a,b)=>a.at-b.at)){
    checkIndex(part.at===at&&Number.isSafeInteger(part.len)&&part.len>0);
    at+=part.len+(part.info||0);
  }
  if(meta.omit!=null)checkIndex(meta.compact&&Array.isArray(meta.omit)&&
    meta.omit.every((v,i,a)=>Number.isInteger(v)&&v>=0&&v<pos&&(!i||a[i-1]<v)));
  checkIndex(at===end&&pos===meta.total+(meta.omit?.length||0)&&dirs===(meta.linkDirs?.count||0));
  return meta;
}
function describeIndex({file,meta,automatic,persistent,profile,quick}){
  let relationsSize=meta.linkDirs?.len||0,numericSize=0;
  for(const segment of meta.segments){
    const numeric=segment.parts[-2],links=segment.links;
    if(links)relationsSize+=links.info+links.len;
    if(numeric)numericSize+=numeric.info+numeric.len;
    for(const part of segment.digits||[])numericSize+=part.len;
    for(const part of segment.numbers||[])numericSize+=part.len;
    for(const route of segment.routes||[])for(const part of route.numbers)numericSize+=part.len;
  }
  const eligible=typeof quickEligible==='function'&&meta.compact>=2&&quickEligible(file,meta.total);
  return {slim:eligible&&!meta.origin?file:null,originalSize:meta.sourceSize,
    quickName:quick?.file.name,quickPacked:!!quick?.file.packed,
    build:eligible&&(!quick||quick.upgrade)?file:null,quickSize:quick?.file.size,packed:!!file.packed,ageSource:meta.hasAge?meta.ageSource:null,home:meta.home,homeFilled:meta.homeFilled,compact:meta.compact,size:file.size,name:file.name,numeric:meta.numeric,relations:meta.relations,automatic,persistent,profile,ids:meta.ids,phoneColumn:meta.phoneColumn,
    nameColumns:meta.nameColumns,numberColumn:meta.numberColumn,populated:meta.populated,linksOnly:meta.linksOnly,version:meta.version,relationsSize,numericSize};
}
// Reuse an existing compact index without moving or rewriting its postings.
// Older editions may have already omitted a banner before the header.
function trimLeadingHeader(meta,identity){
  let header=0;
  for(const row of meta.omit||[])if(row===header)header++;
  meta.omit=[...meta.omit||[],header].sort((a,b)=>a-b);
  meta.identity=identity;
  meta.total--;
  const keys=[];
  for(let j=0;j<meta.keys.length;j++){
    const [pos,key]=meta.keys[j],next=meta.keys[j+1];
    if(pos>0)keys.push([pos-1,key]);
    if(next&&Number.isSafeInteger(+key)&&Number.isSafeInteger(+next[1])&&+next[1]-key===next[0]-pos&&next[0]-pos>1)
      keys.push([pos,String(+key+1)]);
  }
  meta.keys=keys;
  for(const [col,rows] of Object.entries(meta.sparse||{})){
    meta.sparse[col]=rows.filter(i=>i>0).map(i=>i-1);
    if(!meta.sparse[col].length&&meta.populated)meta.populated[col]=false;
  }
  const seg=meta.segments.find(s=>s.start<=header&&header<s.start+s.n);
  // Only the header was missing from the numeric directory in this case.
  if(seg?.formatted&&seg.numbers?.reduce((n,p)=>n+p.count,0)===seg.n-1)delete seg.formatted;
}
async function attachIndex(file,only=-1,extra={},identities=null){
  file=asFile(file);
  const meta=readIndex(file);
  for(let i=0;i<collections.length;i++){
    if(only>=0&&i!==only)continue;
    const t=collections[i];
    if(!t.file||t.count!=null&&t.count!==meta.total&&!(t.leadingHeader&&meta.total===t.count+1))continue;
    if(identities&&t.indexFile&&extra.automatic){
      const current=t.indexFile.meta;
      if(!((meta.compact||0)>(current.compact||0))&&current.populated&&(t.indexFile.automatic||!hasFamily(meta.relations||{})||hasFamily(current.relations||{}))||!meta.populated)continue;
    }
    let identity=identities?.get(t);
    if(!identity){
      identity=await indexIdentity(t);
      identities?.set(t,identity);
    }
    if(identity!==meta.identity){
      if(!t.leadingHeader||!meta.compact||!meta.total||t.count!=null&&t.count+1!==meta.total)continue;
      t.beforeHeader??=await indexIdentity({...t,leadingHeader:false});
      if(t.beforeHeader!==meta.identity)continue;
      trimLeadingHeader(meta,identity);
    }
    if(t.count!=null&&t.count!==meta.total)continue;
    if(meta.populated!=null)checkIndex(Array.isArray(meta.populated)&&meta.populated.length===t.cols.length&&meta.populated.every(b=>typeof b==='boolean'));
    const keys=new Map();
    for(const [pos,k] of meta.keys){
      checkIndex(Number.isSafeInteger(pos)&&pos>=0&&pos<meta.total&&/^-?\d{1,20}$/.test(k));
      keys.set(pos,Number.isSafeInteger(+k)?+k:BigInt(k));
    }
    if(t.keys)for(const [pos,key] of keys)t.keys.set(pos,key);
    closeNumberPool();
    t.indexFile={file,meta,cache:new Map(),used:0,...extra};
    if(file.quick&&meta.compact>=2)try{t.indexFile.quick=quickDirectory(t.indexFile,file.quick)}catch{}
    await learnCount(i,meta.total);
    resultCache.clear();
    return {s:i,count:meta.total,accelerated:describeIndex(t.indexFile)};
  }
  problem('האינדקס אינו תואם לטבלה או לגרסת הקובץ. בחרו את המאגר המקורי או בנו אינדקס חדש.');
}
function indexDirectory(idx,part){
  if(idx.cache.has(part)){
    const ref=idx.cache.get(part);
    idx.cache.delete(part);idx.cache.set(part,ref);
    return ref;
  }
  if(part.lex!=null)return keepDirectory(idx,part,loadCompactDirectory(idx,part));
  const b=indexSlice(idx.file,part.at,part.info);
  checkIndex(indexCheck(b)===part.crc);
  const count=part.size;
  const offsets=new Uint32Array(b.buffer,0,count+1),checks=new Uint32Array(b.buffer,4*(count+1),count);
  const names=JSON.parse(idxDecoder.decode(b.subarray((count*2+1)*4)));
  checkIndex(Array.isArray(names)&&names.length===count&&offsets[0]===0&&offsets[count]===part.len);
  const weight=b.length*2+count*40,ref={names,offsets,checks,weight};
  return keepDirectory(idx,part,ref);
}
function keepDirectory(idx,part,ref){
  const {weight}=ref;
  if(idx.cache.has(part)){
    idx.used-=idx.cache.get(part).weight;
    idx.cache.delete(part);
  }
  const readers=typeof collections==='undefined'?1:Math.max(1,collections.filter(t=>t.indexFile).length);
  const budget=idx.limit??Math.floor((navigator.deviceMemory>=8?80:48)*1048576/readers);
  while(idx.used+weight>budget&&idx.cache.size){
    const oldest=idx.cache.keys().next().value;
    idx.used-=idx.cache.get(oldest).weight;idx.cache.delete(oldest);
  }
  if(weight<budget){idx.cache.set(part,ref);idx.used+=weight}
  return ref;
}
function includeList(bytes,mask,rows){
  const tag=bytes[0];
  if(tag>=3)return includeCompact(bytes,mask,rows);
  if(tag===2){mask.fill(-1);return}
  if(tag===1){
    checkIndex(bytes.length===1+Math.ceil(rows/8));
    const view=new Uint8Array(mask.buffer);
    for(let j=1;j<bytes.length;j++)view[j-1]|=bytes[j];
    return;
  }
  checkIndex(tag===0);
  let row=0;
  for(let i=1;i<bytes.length;){
    let code=bytes[i++];
    if(code&128){
      checkIndex(i<bytes.length);
      const d=bytes[i++];
      code=(code&127)|((d&127)<<7);
      if(d&128){checkIndex(i<bytes.length);code|=bytes[i++]<<14}
    }
    row+=code;checkIndex(row<rows);mask[row>>>5]|=1<<(row&31);
  }
}
function skipTerms(idx,part,cond){
  // Address dictionaries retain original spelling. Their alphabet is
  // conclusive only when normalization cannot introduce new characters.
  if(!cond.chars||part.lex==null)return false;
  const lex=idx.meta.lex[part.lex],chars=lex.chars;
  // Empty address placeholders have no alphabet metadata. A compact
  // string dictionary with one key and four bytes can only contain [""].
  if(idx.meta.compact&&!part.vector&&part.size===1&&!lex.raw&&lex.len===4)return true;
  if(chars==null||part.vector&&!/^[א-ת0-9a-z ._:/@+-]+$/.test(chars))return false;
  for(const c of cond.chars)if(!chars.includes(c))return true;
  return false;
}
function matchingTerms(cond,names){
  cond.cache??=new WeakMap();
  let selected=cond.cache.get(names);
  if(!selected){
    selected=[];
    for(let i=0;i<names.length;i++)if(cond.match(names[i]))selected.push(i);
    cond.cache.set(names,selected);
  }
  return selected;
}
function readMatching(idx,seg,cond){
  const part=seg.parts[cond.group];
  if(!part||skipTerms(idx,part,cond))return null;
  const fast=idx.readAhead?.matches?.get(part);
  if(fast){
    if(!fast.selected.length)return null;
    const mask=new Uint32Array(Math.ceil(seg.n/32));
    if(cond.group>=0&&fast.selected.length===part.size){mask.fill(-1);return mask}
    const dir=fast.dir??readAddressVector(idx,part,null,idx.readAhead);
    return readCompactTerms(idx,seg,part,dir,fast.selected,mask);
  }
  let dir;
  if(part.vector&&!idx.cache.has(part)){
    const labels=compactLexicon(idx,part);
    if(!matchingTerms(cond,addressNames(idx,labels)).length)return null;
    dir=keepDirectory(idx,part,readAddressVector(idx,part,labels,idx.readAhead));
  }else dir=indexDirectory(idx,part);
  const {names,offsets,checks}=dir;
  const selected=matchingTerms(cond,names);
  if(!selected.length)return null;
  const mask=new Uint32Array(Math.ceil(seg.n/32));
  if(cond.group>=0&&selected.length===names.length){mask.fill(-1);return mask}
  if(part.lex!=null)return readCompactTerms(idx,seg,part,dir,selected,mask);
  const base=part.at+part.info;
  let j=0;
  while(j<selected.length){
    const first=offsets[selected[j]];
    let last=j;
    while(last+1<selected.length&&offsets[selected[last+1]]-offsets[selected[last]+1]<32768&&offsets[selected[last+1]+1]-first<=4194304)last++;
    const bytes=indexSlice(idx.file,base+first,offsets[selected[last]+1]-first);
    for(;j<=last;j++){
      const id=selected[j],chunk=bytes.subarray(offsets[id]-first,offsets[id+1]-first);
      checkIndex(chunk.length&&indexCheck(chunk)===checks[id]);
      includeList(chunk,mask,seg.n);
    }
  }
  return mask;
}
function nameGroups(meta){
  const [full,first,last]=meta.nameColumns||[];
  return full!=null?[-3]:[...new Set([first,last].filter(i=>i!=null))];
}
// Ranges, padding and non-numeric values must use the same predicates on
// the main thread and dictionary lanes. Alphabet pruning is unsafe here.
function specialMatch(kind,text){
  return kind==='house'?v=>matchHouse([],{},text,v):v=>matchIdentifier(v,text,false);
}
function fieldMatch(text,exact,edge){
  if(edge==='missing')return v=>!hasCellValue(v);
  if(edge==='start')return v=>v.startsWith(text);
  if(edge==='end')return v=>v.endsWith(text);
  return exact?v=>v===text:v=>v.includes(text);
}
// A phrase in a composed name is either contained in one column or
// crosses exactly one space between them. Try every possible split.
// The stored full-name token list has no ordering, so it cannot use this.
function splitNameTest(meta,text,exact){
  const [full,first,last]=meta.nameColumns;
  if(!meta.compact||full!=null||first==null||last==null||first===last||
     !/^[א-ת0-9]+(?: [א-ת0-9]+){0,3}$/.test(text)||
     !meta.segments.every(seg=>seg.parts[first]&&seg.parts[last]))return;
  const field=(group,chars,edge)=>({group,chars,edge,exact,match:fieldMatch(chars,exact,edge)});
  const any=[[field(first,text)],[field(last,text)]];
  if(exact){
    any[0].push(field(last,'','missing'));
    any[1].push(field(first,'','missing'));
  }
  for(let at=text.indexOf(' ');at>=0;at=text.indexOf(' ',at+1)){
    any.push([field(first,text.slice(0,at),exact?null:'end'),
              field(last,text.slice(at+1),exact?null:'start')]);
  }
  return {any};
}
function persistentPlan(t,msg,m,hidden=null){
  if(!t.indexFile||t.indexFile.meta.linksOnly||msg.link||msg.onlyFav||msg.building)return null;
  const {meta}=t.indexFile;
  const required=[],tests=[],phrases=[],seen=new Set();
  let ranges,number;
  const token=(text,alias='')=>{
    required.push({free:true,hidden,raw:text,alias,chars:text,match:key=>key.includes(text)});
  };
  const fragments=(q,telephone=false)=>{
    const words=q.match(idxWordPattern)||[];
    for(const w of words)if(!seen.has(w)){
      seen.add(w);if(meta.compact)token(w);else required.push({group:-1,match:key=>key.includes(w)});
    }
    const mapped=!telephone||m.phone==null||!('phoneColumn' in meta)||meta.phoneColumn===m.phone;
    const runs=telephone?[phone(q).replace(/^0/,'')]:q.split(/[^0-9 -]+/).map(digits);
    if(meta.numeric&&!meta.compact&&mapped)for(const d of runs)for(let j=0;j+3<=d.length&&seen.size<40;j++){
      const tri=+d.slice(j,j+3);
      if(!seen.has(tri)){seen.add(tri);required.push({group:-2,match:key=>key===tri})}
    }
    return words.length===1&&words[0]===q;
  };
  for(const [k,raw] of Object.entries(msg.qs)){
    const q=norm(raw);if(!q)continue;
    if(k==='all'){
      for(const w of splitWords(raw)){
        const numeric=/^\+?[0-9-]{5,}$/.test(w);
        if(meta.compact){
          if(meta.home&&w.includes('/')){
            tests.push({verify:true});
            for(const part of w.split(/[ /]+/))if(part)token(part);
          }else if(w.includes(' ')||numeric&&((m.phone??null)!==meta.phoneColumn||!phone(w))){
            if(/^[א-ת]+(?: [א-ת]+)+$/.test(w)&&meta.ids.length){
              // Tokens in a shared dictionary lose order and column identity.
              // A complete field value containing the phrase proves that hit.
              const groups=meta.ids.filter(id=>id!==m.address);
              phrases.push({free:true,groups,hidden,chars:w,match:x=>x.includes(w)});
            }else tests.push({verify:true});
            if(!numeric)for(const part of w.split(' '))token(part);
          }else token(w,numeric?phone(w):'');
        }else if(!fragments(w,numeric))tests.push({verify:true});
      }
      continue;
    }
    const id=m[k];
    if(m.address!=null&&homeFields.includes(k)){
      if(sameHome(meta.home,m)&&(k!=='house'||m.parity==null&&m.min==null&&m.max==null)){
        const pred=k==='house'?x=>matchHouse([],{},q,x):msg.exact?x=>x===q:x=>x.includes(q);
        tests.push({group:homeGroups[k],match:pred,chars:k==='house'?null:q,special:k==='house'?k:null,typed:q,exact:!!msg.exact});
      }else{
        tests.push({verify:true});
        if(k!=='house')fragments(q);
      }
      continue;
    }
    if(k==='address'||id!=null&&id===meta.home?.[0]){
      tests.push({verify:true});fragments(q);continue;
    }
    if(k==='number'&&id!=null&&id===meta.numberColumn&&/^\d{1,9}$/.test(q)&&meta.segments.some(seg=>seg.numbers)){
      const prefix=msg.compat&&!msg.exact;
      number={q,prefix};ranges=numberRanges(q,prefix);continue;
    }
    if(k==='person'&&meta.nameColumns&&nameMapping(m).every((v,i)=>v===meta.nameColumns[i])){
      const terms=q.split(' ');
      const split=(msg.exact||terms.length>1)&&splitNameTest(meta,q,!!msg.exact);
      if(split){tests.push(split);continue}
      // A single name fragment is conclusive. Keep it separate from a
      // free-text query with the same spelling, even after a mapping change.
      const groups=meta.compact?nameGroups(meta):null;
      for(const term of new Set(terms))required.push({group:-3,free:!!groups,groups,nameTerm:term,chars:term,match:token=>token.includes(term)});
      if(msg.exact||terms.length>1)tests.push({verify:true});
      continue;
    }
    // The compact index already contains normalized phone numbers. A "both"
    // entry is one plain number, so a substring match is conclusive. Verify
    // segments that may have multi-valued cells against their original rows.
    if(k==='phone'&&id!=null&&meta.compact&&meta.phoneColumn===id&&phone(q)){
      required.push({free:true,groups:[],raw:'',alias:phone(q),phoneOnly:true,anchor:msg.exact?'equal':null});
      continue;
    }
    if(k==='age'&&(m.death==null||meta.populated?.[m.death]===false||
        meta.ageSource?.[0]===m.born&&meta.ageSource[1]===m.death&&meta.segments.every(s=>typeof s.fixedAges==='string'))&&/^(0|[1-9]\d{0,3})$/.test(q)&&plainDigitField(meta,m.born)&&
       meta.segments.every(seg=>seg.digits.some(p=>p.column===m.born&&p.width===10))){
      const now=new Date();
      required.push({...digitField(m.born,q),groups:[],age:{
        years:Number(q),fixed:m.death!=null,year:now.getFullYear()-Number(q),md:(now.getMonth()+1)*100+now.getDate()
      }});
      continue;
    }
    if(k==='apartment'&&/^\d+$/.test(q)&&plainDigitField(meta,id)){
      required.push(digitField(id,q,msg.exact?'equal':null));
      continue;
    }
    const simple=!['age','phone','number','booth','house'].includes(k)&&!(k==='person'&&(m.first!=null||m.last!=null));
    const regularHouse=k==='house'&&m.parity==null&&m.min==null&&m.max==null;
    if(meta.ids.includes(id)&&(simple||regularHouse||k==='booth')&&!'null'.includes(q)){
      const pred=simple?fieldMatch(q,!!msg.exact):specialMatch(k,q);
      tests.push({group:id,match:pred,backup:simple?q:null,chars:simple?q:null,
        special:simple?null:k,typed:q,exact:!!msg.exact});
    }else{
      tests.push({verify:true});
      if(simple||k==='person')fragments(q);
      else if(k==='phone'&&phone(q)){
        const d=phone(q).replace(/^0/,'');
        if(meta.compact&&meta.phoneColumn===id&&d)required.push({free:true,groups:[],raw:'',alias:d});
        else fragments(digits(q),true);
      }
      else if(k==='number'||k==='booth')fragments(q.replace(/^0+/,''));
    }
  }
  for(const c of msg.custom){
    const q=norm(c.v);
    if((c.op==='blank'||/^\d+$/.test(q))&&plainDigitField(meta,c.index)&&
       meta.segments.some(seg=>seg.digits.some(part=>part.column===c.index))){
      const field=digitField(c.index,c.op==='blank'?'':q,['prefix','equal'].includes(c.op)?c.op:null);
      field.blank=c.op==='blank';field.invert=c.op==='exclude';
      required.push(field);
    }else if(meta.ids.includes(c.index)&&c.index!==m.address&&c.index!==meta.home?.[0]){
      // Subtract the positive mask instead of expanding the posting lists
      // of every *other* value. Cache only the original positive mask.
      const chars=c.op==='blank'?'':q,exact=c.op==='equal'||c.op==='blank';
      const edge=c.op==='prefix'?'start':c.op==='blank'?'blank':null;
      tests.push({group:c.index,chars,exact,edge,invert:c.op==='exclude',match:fieldMatch(chars,exact,edge)});
    }else{
      tests.push({verify:true});if(c.op!=='blank'&&c.op!=='exclude')fragments(q);
    }
  }
  if(!ranges&&!required.length&&!tests.some(x=>!x.verify))return null;
  // A field or word can eliminate most segments before a numeric substring
  // needs any decoding. Bounded batches also let a new keystroke cancel it.
  const numeric=q=>!!(q.blank||q.alias||q.raw&&/^[a-z0-9_+;.,|:/() -]+$/.test(q.raw));
  required.sort((a,b)=>Number(numeric(a))-Number(numeric(b)));
  const digitTerms=required.filter(numeric);
  return {required,tests,phrases,ranges,number,numeric:!!digitTerms.length,digitTerms};
}
// Other unmapped numeric cells are stored by column, but words from mixed
// cells share group -1. Keep those candidates and check them at the source.
function plainDigitField(meta,id){
  return id!=null&&meta.compact>=2&&!meta.ids.includes(id)&&id!==meta.numberColumn&&
    id!==meta.phoneColumn&&id!==meta.nameColumns?.[0]&&!Object.values(meta.relations||{}).includes(id);
}
function digitField(field,raw,anchor=null){
  return {free:true,field,raw,anchor,groups:[-1],chars:raw,match:text=>text.includes(raw)};
}
function verifyPhone(meta,seg){
  if(!seg.digits.some(p=>p.column==='phone'))return false;
  const id=meta.phoneColumn;
  if(meta.compact<2||id===meta.numberColumn||id===meta.nameColumns?.[0]||meta.ids.includes(id))return true;
  // Formatted numbers have one normalized copy plus their original spelling
  // in either the column or the word dictionary. A separator in either can
  // mean multiple numbers. In that case verify against the original cell.
  const raw=seg.digits.find(p=>p.column===id),words=seg.parts[-1];
  const uncertain=chars=>chars==null||/[·;|,]/.test(chars);
  return !!(raw&&uncertain(raw.chars)||words&&uncertain(meta.lex[words.lex].chars));
}
// Mixed ID columns must not force the entire table through SQLite. Older
// compact indexes have no exception directory. Recover the unindexed positions
// once per segment, then verify only candidate rows against the source.
function identityMatches(idx,states,plan){
  const indexed=states.filter(s=>s.seg.numbers);
  lookupNumbers(idx,indexed,plan.ranges);
  for(const s of states){
    const {seg}=s;
    if(!seg.numbers){s.verify=true;continue}
    if(!seg.formatted)continue;
    if(seg.extraNumbers){
      const {q,prefix}=plan.number;
      for(const [i,text] of seg.extraNumbers){
        if(!matchIdentifier(text,q,prefix))continue;
        s.mask??=new Uint32Array(Math.ceil(seg.n/32));
        s.mask[i>>>5]|=1<<(i&31);s.none=false;
      }
      continue;
    }
    const key='missing:'+seg.start;
    let missing=idx.cache.get(key)?.mask;
    if(!missing){
      missing=new Uint32Array(Math.ceil(seg.n/32)).fill(-1);
      const jobs=[];
      for(const part of seg.numbers){
        const clear=values=>{
          for(let i=0;i<values.length;i++){
            const row=values[i]%idStride;
            checkIndex(Number.isInteger(row)&&row>=0&&row<seg.n);
            missing[row>>>5]&=~(1<<(row&31));
          }
        };
        if(idx.cache.has(part))clear(idx.cache.get(part).values);
        else jobs.push({at:part.at,n:part.len,apply:b=>clear(decodeNumbers(part,b))});
      }
      gatherRanges(idx.file,jobs);
      keepDirectory(idx,key,{mask:missing,weight:missing.byteLength+96});
    }
    s.mask??=new Uint32Array(missing.length);
    for(let i=0;i<missing.length;i++)s.mask[i]|=missing[i];
    s.none=false;s.verify=true;
  }
}
function anyWords(mask){
  for(let i=0;i<mask.length;i++)if(mask[i])return true;
  return false;
}
function intersectBatch(idx,segments,plan){
  if(plan.joined&&segments.length===1&&segments[0]===plan.joined.seg){
    const {seg,mask}=plan.joined;
    return [{seg,mask,none:!anyWords(mask),verify:false}];
  }
  const states=segments.map(seg=>({seg,verify:false,mask:null,none:false}));
  function filter(items,q){
    if(!items.length)return;
    if(q.phoneOnly)for(const s of items){
      if(verifyPhone(idx.meta,s.seg))s.verify=true;
    }
    // Keep complete field masks separate from text, prefix and exact
    // matches. Intersections mutate their left operand, never the cache.
    const key=!q.free&&(q.chars!=null||q.special)&&typeof wordMaskKey==='function'&&wordMaskKey(q);
    const masks=q.free?freeMatches(idx,items,q):null;
    const ready=s=>q.prepared?.seg===s.seg;
    if(!masks){
      const cold=items.filter(s=>!q.quickMask&&!ready(s)&&!(key&&idx.cache.has(key+s.seg.start)));
      if(cold.length)primeTerms(idx,cold.map(s=>s.seg),q);
    }
    for(const state of items){
      const {seg}=state;
      let next;
      if(masks)next=masks.get(state);
      else{
        const entry=key&&idx.cache.get(key+seg.start);
        if(entry)next=entry.mask.slice();
        else{
          next=q.quickMask?q.quickMask(seg):ready(state)?q.prepared.mask:readMatching(idx,seg,q);
          if(key){
            const mask=next?next.slice():new Uint32Array(Math.ceil(seg.n/32));
            keepDirectory(idx,key+seg.start,{mask,weight:mask.byteLength+96});
          }
        }
      }
      if(q.invert){
        next??=new Uint32Array(Math.ceil(seg.n/32));
        for(let i=0;i<next.length;i++)next[i]=~next[i];
      }
      if(!next||masks&&!anyWords(next)){state.none=true;continue}
      if(!state.mask){state.mask=next;continue}
      const mask=state.mask;
      let any=0;
      for(let i=0;i<mask.length;i++)any|=mask[i]&=next[i];
      if(!any)state.none=true;
    }
  }
  if(plan.ranges)identityMatches(idx,states,plan);
  for(const q of plan.tests){
    if(q.any){
      const active=states.filter(s=>!s.none);
      const unions=active.map(()=>null);
      for(const branch of q.any){
        const parts=active.map(({seg})=>({seg}));
        for(const condition of branch)filter(parts.filter(s=>!s.none),condition);
        for(const [i,{none,mask,seg}] of parts.entries()){
          if(none)continue;
          // Normalization can turn punctuation into a placeholder. If a
          // missing companion was used, verify ambiguous alphabets only.
          const blank=branch.find(c=>c.edge==='missing');
          if(blank){
            const chars=idx.meta.lex[seg.parts[blank.group].lex].chars;
            if(!chars||/[^א-ת0-9 ]/.test(chars))active[i].verify=true;
          }
          if(!unions[i])unions[i]=mask;
          else for(let j=0;j<mask.length;j++)unions[i][j]|=mask[j];
        }
      }
      for(const [i,s] of active.entries()){
        if(!unions[i])s.none=true;
        else if(!s.mask)s.mask=unions[i];
        else{
          for(let j=0;j<s.mask.length;j++)s.mask[j]&=unions[i][j];
          if(!anyWords(s.mask))s.none=true;
        }
      }
      continue;
    }
    const available=[],fallback=[];
    for(const s of states){
      if(s.none)continue;
      if(q.verify){s.verify=true;continue}
      if(s.seg.parts[q.group])available.push(s);
      else{s.verify=true;fallback.push(s)}
    }
    filter(available,q);
    if(q.backup&&fallback.length)for(const w of q.backup.match(idxWordPattern)||[]){
      filter(fallback.filter(s=>!s.none),{group:-1,free:!!idx.meta.compact,match:key=>key.includes(w)});
    }
  }
  for(const q of plan.required){
    const candidates=states.filter(s=>!s.none);
    if(!candidates.length)break;
    if(q.raw&&/^[0-9+.-]+$/.test(q.raw)){
      // A rare field hit plus a number is cheaper to check at the source
      // than decoding every numeric column for a single surviving row.
      for(const state of candidates){
        if(!state.mask)continue;
        let count=0;
        for(const word of state.mask){
          for(let bits=word;bits&&count<=4;bits&=bits-1)count++;
          if(count>4)break;
        }
        if(count<=4)state.checkNumber=state.verify=true;
      }
      filter(candidates.filter(s=>!s.checkNumber),q);
    }else filter(candidates,q);
  }
  for(const phrase of plan.phrases||[]){
    const pending=states.filter(s=>!s.none&&!s.verify&&s.mask);
    if(!pending.length)break;
    const proof=freeMatches(idx,pending,phrase);
    for(const state of pending){
      const known=proof.get(state);
      for(let i=0;i<known.length;i++)if(state.mask[i]&~known[i]){
        state.verify=true;break;
      }
    }
  }
  return states;
}
function rangeCollector(jobs,limit=2097152){
  let bytes=0;
  return (store,at,n)=>{
    if(store.has(at)||bytes+n>limit)return;
    store.set(at,null);bytes+=n;
    jobs.push({at,n,apply:data=>store.set(at,data)});
  };
}
function termRanges(idx,segments,cond,dirs=new Map(),collect){
  const jobs=[],parts=[];
  const add=collect||rangeCollector(jobs);
  for(const seg of segments)for(const group of cond.groups||[cond.group]){
    const part=seg.parts[group];
    if(!part||part.lex==null||skipTerms(idx,part,cond))continue;
    parts.push([part,group]);
    if(idx.cache.has(part))continue;
    const lex=idx.meta.lex[part.lex];
    if(idx.smallBytes?.has(lex))dirs.set(lex.at,idx.smallBytes.get(lex));
    else if(!idx.lex?.has(lex)&&!(directKeys(part,lex,cond)&&(cond.cache.has(lex)||idx.keyBytes?.has(lex))))add(dirs,lex.at,lex.len);
    if(!part.vector&&!(idx.file?.nativeLists&&cond.scan&&directKeys(part,lex,cond)&&nativeList(idx,part))){
      const header=idx.keyBytes?.get(part);
      if(header)dirs.set(part.at,header);
      else add(dirs,part.at,part.info);
    }
  }
  return {dirs,parts,jobs};
}
// A portable range request can carry multiple disjoint blocks. Collect the
// lead predicate first, and only fetch other predicates for surviving segments.
// Small batches leave the worker available for cancellation and streaming rows.
function primeTerms(idx,segments,cond){
  idx.readAhead=null;
  if(!idx.file.localBase||!cond||cond.verify||idx.meta.version<2)return;
  const {dirs,parts,jobs}=cond.batch||termRanges(idx,segments,cond);
  if(cond.batch)requestedBytes+=cond.batch.bytes;
  else gatherRanges(idx.file,jobs);
  if(cond.scan&&typeof DecompressionStream==='function'){
    return prepareKeys(idx,parts,cond,dirs).then(selected=>{
      if(selected)primePages(idx,parts,cond,dirs,selected);
    });
  }
  primePages(idx,parts,cond,dirs);
}
// Address labels retain the original spelling. Only a plain word in a
// normalization-safe alphabet is equivalent to a literal byte search.
function directDictionary(part,lex){
  return part.size>=4096&&(!part.vector||lex.chars&&/^[א-ת0-9a-z ._:/@+-]+$/.test(lex.chars));
}
function directKeys(part,lex,cond){
  return cond.scan&&!cond.special&&(cond.edge!=='missing'||lex.chars&&/^[א-ת0-9 ]+$/.test(lex.chars))&&directDictionary(part,lex)&&(!part.vector||!cond.exact&&/^[א-ת0-9a-z]+$/.test(cond.chars));
}
async function prepareKeys(idx,parts,cond,dirs){
  const selected=new Map();
  for(const [part] of parts){
    const lex=idx.meta.lex[part.lex];
    if(!directKeys(part,lex,cond)||idx.cache.has(part)||idx.lex?.has(lex)||selected.has(lex)||cond.cache.has(lex))continue;
    let bytes=idx.keyBytes?.get(lex)||cond.batch?.decoded?.get(lex);
    if(!bytes){
      const input=dirs.get(lex.at);
      if(!input||(lex.raw||lex.len)>maxWordBytes)continue;
      bytes=await dictionaryBytes(input,lex,idx);
      if(cond.stale?.())return null;
    }
    if(bytes.text!==undefined){
      selected.set(lex,denseMatches(bytes,part.size,cond));
      continue;
    }
    if(idx.keyRoom>=bytes.length&&!idx.keyBytes.has(lex)){
      idx.keyBytes.set(lex,bytes);idx.keyRoom-=bytes.length;
    }
    const ids=lex.basis?bankMatches(bytes,lex,part.size,cond):
      byteMatches(bytes,part.size,cond)??matchingKeys(idxDecoder.decode(bytes),part.size,cond);
    selected.set(lex,ids);
  }
  return selected;
}
function primePages(idx,parts,cond,dirs,prepared){
  const shared=cond.batch?.pages;
  const jobs=[],pages=shared?{get:at=>shared.data.get(at)}:new Map();
  const add=shared?shared.add:rangeCollector(jobs,cond.scan?8*1048576:2097152);
  pages.mayMatch=false;
  for(const [part,group] of parts){
    let dir=idx.cache.get(part);
    const lex=idx.meta.lex[part.lex];
    let selected;
    if(!dir&&!idx.lex?.has(lex)&&directKeys(part,lex,cond)){
      selected=cond.cache.get(lex)??prepared?.get(lex)??matchingKeys(lexiconText(idx,lex,dirs),part.size,cond);
      if(selected.length<=256)cond.cache.set(lex,selected);
      if(selected.length)pages.mayMatch=true;
      if(part.vector&&selected.length&&!idx.packed?.has(part))add(pages,part.at,part.len);
      if(selected.length&&cond.batch?.lists&&nativeList(idx,part)){
        dir={};
        pages.matches??=new Map();
        pages.matches.set(part,{dir,selected});
        if(!(group>=0&&selected.length===part.size))cond.batch.lists.push({dir,selected,group,part,dirs});
        continue;
      }
      if(selected.length&&!part.vector){
        const shared=cond.batch?.posting;
        dir=idx.expanded?.get(part)??shared?.get(part);
        if(!dir){
          dir=postingDirectory(idx,part,dirs);
          shared?.set(part,dir);
        }
      }else dir=null;
      // Reuse the compressed header only after postingDirectory verified
      // its checksum. It remains subject to the same per-lane byte limit.
      if(dir&&idx.keyRoom>=part.info&&dirs.get(part.at)&&!idx.keyBytes.has(part)){
        idx.keyBytes.set(part,dirs.get(part.at));idx.keyRoom-=part.info;
      }
      pages.matches??=new Map();
      pages.matches.set(part,{dir,selected});
      if(!dir)continue;
    }else if(part.vector){
      const labels=dir?.names??compactLexicon(idx,part,dirs);
      if(!cond.warm&&matchingTerms(cond,addressNames(idx,labels)).length){
        pages.mayMatch=true;
        if(!dir&&!idx.packed?.has(part))add(pages,part.at,part.len);
      }
      continue;
    }else if(!dir){
      if(!dirs.has(part.at)){pages.mayMatch=true;continue}
      dir=keepDirectory(idx,part,loadCompactDirectory(idx,part,dirs));
    }
    const {names,offsets,physical}=dir;
    if(cond.warm){
      // Keep only small postings in the initial read budget.
      if(part.len<=262144)for(let j=0;j<physical.length-1;j++){
        const at=part.at+part.info+physical[j];
        if(!idx.pages?.has(at)&&!idx.warmPages?.has(at))add(pages,at,physical[j+1]-physical[j]);
      }
      continue;
    }
    selected??=matchingTerms(cond,names);
    if(selected.length)pages.mayMatch=true;
    if(dir.raw||idx.packed?.has(part)||group>=0&&selected.length===part.size)continue;
    let prev=-1;
    for(const id of selected){
      const last=Math.floor((offsets[id+1]-1)/listPageSize);
      for(let j=Math.max(prev+1,Math.floor(offsets[id]/listPageSize));j<=last;j++){
        const at=part.at+part.info+physical[j];
        if(!idx.pages?.has(at)&&!idx.warmPages?.has(at))add(pages,at,physical[j+1]-physical[j]);
      }
      prev=last;
    }
  }
  if(!shared)gatherRanges(idx.file,jobs);
  idx.readAhead=pages;
}
// Existing indexes can retain physical positions for excluded banners.
// This preserves existing posting lists and family links byte for byte.
function omittedBefore(omit,pos){
  let lo=0,hi=omit.length;
  while(lo<hi){
    const mid=(lo+hi)>>>1;
    if(omit[mid]<pos)lo=mid+1;else hi=mid;
  }
  return lo;
}
function logicalRow(omit,pos){
  const i=omittedBefore(omit,pos);
  return omit[i]===pos?-1:pos-i;
}
// Retain dense exact hits as one bit per row. Offsets are needed only
// when a page, narrowing search or sort actually visits a block.
function excludeBlocked(bits,blocked,pos){
  const offset=pos&31,base=pos>>>5;
  for(let j=0;j<bits.length;j++){
    const word=blocked[base+j];
    bits[j]&=~(offset?word>>>offset|blocked[base+j+1]<<(32-offset):word);
  }
}
function maskCount(bits){
  let n=0;
  for(let i=0;i<bits.length;i++){
    let b=bits[i];
    b-=(b>>>1)&0x55555555;
    b=(b&0x33333333)+((b>>>2)&0x33333333);
    n+=(((b+(b>>>4))&0x0f0f0f0f)*0x01010101)>>>24;
  }
  return n;
}
function maskOffsets(mask,n){
  const out=new Uint16Array(n);
  for(let i=0,j=0;i<mask.length;i++){
    for(let b=mask[i];b;b&=b-1)out[j++]=(i<<5)+31-Math.clz32(b&-b);
  }
  return out;
}
function maskBlock(s,pos,begin,bits,n){
  // Sparse matches are cheaper as an exact-length typed array.
  if(n*2<=bits.byteLength)return {s,pos,begin,n,offsets:maskOffsets(bits,n)};
  return {s,pos,begin,n,bits,get offsets(){
    const offsets=maskOffsets(this.bits,this.n);
    Object.defineProperty(this,'offsets',{value:offsets,enumerable:true});
    return offsets;
  }};
}
async function* indexedBlocks(t,plan,indices,packed=false,blocked=null){
  const idx=t.indexFile;
  const {segments,omit=[]}=idx.meta;
  if(idx.quick)quickPlan(idx,plan);
  let native=typeof localBatch==='function'&&localBatch(idx,plan);
  let parallel=!native&&plan.numeric&&parallelNumbers(idx,plan);
  let words=!native&&typeof parallelWords==='function'&&parallelWords(idx,plan);
  const token=(native||parallel||words)&&generation;
  let until=0,batch,base;
  try{
    for(let k=0;k<segments.length;k++){
      if(k===until){
        base=k;
        if(native){
          const ready=await native.prepare(k);
          if(token!==generation)return;
          if(!ready){
            native.close();native=null;
            parallel=plan.numeric&&parallelNumbers(idx,plan,k);
            words=parallelWords(idx,plan,k);
          }
        }
        if(parallel||words){
          if(parallel&&words)await Promise.all([parallel(k),words(k)]);
          else await (parallel||words)(k);
          if(token!==generation)return;
        }
        const window=native||words||plan.numeric?1:plan.ranges?(plan.number?.prefix&&plan.number.q.length<3?1:32):k?12:1;
        until=Math.min(segments.length,k+window);
        if(plan.ranges&&segments[k].formatted)until=k+1;
        batch=intersectBatch(idx,segments.slice(k,until),plan);
      }
      const {seg,mask,verify,none}=batch[k-base];
      if(none){
        const shift=omittedBefore(omit,seg.start);
        yield {pos:seg.start-shift,length:seg.n+shift-omittedBefore(omit,seg.start+seg.n),data:null,via:'diskIndex'};continue;
      }
      // Offsets in a hit block are unsigned 16-bit values. Group exact
      // matches in larger blocks, keeping verification reads at SQLite page scale.
      let stride=verify?batchSize:packed?32768:8192;
      if(verify&&mask&&t.tree&&t.dbFile?.localBase){
        // Batch scattered candidates across SQLite row checkpoints. A query
        // with one candidate per 1,024 rows otherwise makes thousands of
        // single-row reads instead of using the batched leaf reader.
        let hits=0;
        const limit=Math.ceil(seg.n/64);
        for(const word of mask){
          for(let b=word;b;b&=b-1)hits++;
          if(hits>limit)break;
        }
        if(hits<=limit)stride=32768;
      }
      for(let from=0;from<seg.n;from+=stride){
        let pos=seg.start+from,length=Math.min(stride,seg.n-from);
        const shift=omit.length?omittedBefore(omit,pos):0;
        const end=omit.length?omittedBefore(omit,pos+length):0;
        if(!verify&&end===shift&&mask){
          if(packed){
            const bits=mask.slice(from>>>5,Math.ceil((from+length)/32));
            if(length&31)bits[bits.length-1]&=0xffffffff>>>(32-(length&31));
            if(blocked)excludeBlocked(bits,blocked,pos-shift);
            const count=maskCount(bits);
            yield {pos:pos-shift,length,bits:count&&count!==length?bits:null,count,
              whole:count===length,filtered:true,data:null,via:'diskIndex'};
            continue;
          }
          let full=true;
          for(let w=0;w*32<length;w++)if(mask[(from>>>5)+w]!==4294967295){full=false;break}
          if(full){yield {pos:pos-shift,length,whole:true,data:null,via:'diskIndex'};continue}
        }
        const chosen=[];
        if(mask){
          for(let w=0;w*32<length;w++){
            let bits=mask[(from>>>5)+w];
            while(bits){
              const bit=w*32+31-Math.clz32(bits&-bits);
              if(bit<length)chosen.push(bit);
              bits&=bits-1;
            }
          }
        }else for(let i=0;i<length;i++)chosen.push(i);
        if(omit.length){
          if(end>shift){
            let n=0;
            for(const bit of chosen){
              const row=logicalRow(omit,pos+bit);
              if(row>=0)chosen[n++]=row-pos+shift;
            }
            chosen.length=n;length-=end-shift;
          }
          pos-=shift;
        }
        if(!verify||!chosen.length){
          yield {pos,length,chosen,data:null,via:'diskIndex'};continue;
        }
        const start=chosen[0],n=chosen[chosen.length-1]-start+1;
        const data=[];
        if(n>32*chosen.length){
          for(let start=0;start<chosen.length;start+=128){
            const group=chosen.slice(start,start+128);
            const batch=t.tree&&await sparseRows(t,group.map(i=>pos+i),indices);
            for(let j=0;j<group.length;j++){
              const i=group[j];
              data[i]=batch?batch[j]:(await portion(t,pos+i,1,indices))[0];
            }
          }
        }else{
          const all=await portion(t,pos+start,n,indices);
          for(const i of chosen)data[i]=all[i-start];
        }
        yield {pos,length,data,via:'diskCheck'};
      }
    }
  }finally{if(native)native.close();idx.readAhead=null}
}
