// The converter never calls the normal index, merge or sort builders. Validate
// the original data, copy reusable pages, and read only missing column values.
function conversionStatus(text,percent){
  postMessage({tag:'converting',text,percent});
}
async function saveConversion(t,scope,body){
  const res=await fetch(t.file.localBase+'save?i='+t.file.slot,{
    method:'POST',headers:await indexHeaders(scope),body
  });
  if(!res.ok)problem('השמירה נכשלה. בדקו שיש מקום פנוי והרשאת כתיבה בתיקייה.');
  const item=await res.json();
  checkIndex(item.packed&&item.size===body.size);
}
function copyLegacyLinks(idx,part,dirs,out){
  const bytes=indexSlice(idx.file,part.at,part.info+part.len);
  const local=part.dir==null?linkDirectory(idx,part,bytes.slice(0,part.info)):null;
  let prev=0;
  for(let key=0;key<8192;key++){
    const k=local?key:Math.floor(key/linkWidth)*idx.meta.linkDirs.count*linkStride+part.dir*linkStride+key%linkWidth;
    const offsets=local?.offset||dirs;
    const end=offsets[k+1];
    checkIndex(offsets[k]===prev&&end>=prev&&end<=part.len);
    if(end>prev)checkIndex(indexCheck(bytes.subarray(part.info+prev,part.info+end))===
      (local?local.checks[k]:dirs[k+linkWidth+1]));
    prev=end;
  }
  checkIndex(prev===part.len);
  const at=out.size;
  out.write(bytes);
  return {...part,at};
}
function copyLegacyPart(idx,part,lexMap,out){
  const bytes=indexSlice(idx.file,part.at,part.info+part.len);
  const lex=idx.meta.lex[part.lex],input=new Map([[part.at,bytes.slice(0,part.info)]]);
  if(!lexMap.has(lex)){
    const data=indexSlice(idx.file,lex.at,lex.len);
    input.set(lex.at,data);
    lexMap.set(lex,out.lex.length);
    out.lex.push({...lex,at:out.size});out.write(data);
  }
  const {names,physical,checks}=loadCompactDirectory(idx,part,input);
  for(let i=0;i<checks.length;i++)
    checkIndex(indexCheck(bytes.subarray(part.info+physical[i],part.info+physical[i+1]))===checks[i]);
  const at=out.size;
  out.write(bytes);
  return {desc:{...part,at,lex:lexMap.get(lex)},populated:names.some(hasCellValue)};
}
async function convertTable(t,file,m,identity){
  const old=readIndex(file),idx={file,meta:old,cache:new Map(),used:0};
  const ids=[...new Set(idxFields.map(k=>m[k]).filter(Number.isInteger))];
  const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  const relations=linkMapping(m);
  if(old.version!==2||old.linksOnly||!same(relations,old.relations??null))
    problem('גרסת האינדקס או שיוך עמודות הקשרים אינם תואמים.');
  const pieces=[],out={size:0,lex:[],shared:new Map(),write(b){
    pieces.push(new Blob([b]));this.size+=b.byteLength;
  }};
  out.write(idxEncoder.encode(indexMagic));
  const meta={version:3,identity,compact:2,numeric:true,ids,relations,linksOnly:false,
    phoneColumn:m.phone??null,numberColumn:m.number??null,nameColumns:nameMapping(m),
    populated:t.cols.map(()=>false),segments:[],lex:out.lex};
  const omit=[],lexMap=new Map();
  let dirs;
  if(old.linkDirs){
    const p=old.linkDirs,b=indexSlice(file,p.at,p.len),width=p.count*linkStride*4;
    for(let i=0;i<p.crc.length;i++)checkIndex(indexCheck(b.subarray(i*width,(i+1)*width))===p.crc[i]);
    meta.linkDirs={...p,at:out.size};out.write(b);
    dirs=new Uint32Array(b.buffer);
  }
  const stored=ids.filter(i=>i!==m.person&&old.segments.every(seg=>seg.parts[i]));
  // A non-numeric identity (including a banner) invalidated the original
  // segment's number pages. Only those editions require reading that column.
  const copyNumbers=m.number!=null&&old.numberColumn===m.number&&old.segments.every(seg=>seg.numbers);
  const copyName=m.person!=null&&same(meta.nameColumns,old.nameColumns)&&old.segments.every(seg=>seg.parts[-3]);
  const missing=t.cols.map((_,i)=>i).filter(i=>{
    if(i===m.number)return !copyNumbers;
    if(i===m.person)return !copyName;
    if(!copyName&&m.person!=null&&(i===m.first||i===m.last))return true;
    return !stored.includes(i)&&old.populated?.[i]!==false;
  });
  // Read the physical SQLite order of the old edition, including any banner.
  if(!t.db&&t.count+Number(!!t.leadingHeader)!==old.total)problem('מספר השורות השתנה מאז בניית האינדקס.');
  const raw=t.db?{...t,count:old.total,keys:new Map(),from:visibleSource(t.tableName,t.keySQL,null)}:t;
  async function* physicalBlocks(){
    // The text loader has already removed its leading header. Restore an
    // empty slot for the legacy posting positions, then omit it below.
    const shift=!t.db&&t.leadingHeader?1:0;
    if(shift)yield {pos:0,data:[[]]};
    for await(const {pos,data} of searchBlocks(raw,missing,{qs:{},custom:[],building:true},{},true))
      yield {pos:pos+shift,data};
  }
  const blocks=missing.length?physicalBlocks():null;
  let headerPending=t.leadingHeader;
  if(headerPending&&!blocks)omit.push(0);
  let rows=[],p=0,pos=0,last=0;
  const unseen=new Set(missing);
  for(const seg of old.segments){
    const build=new IndexSegment(seg.start,ids.filter(i=>!stored.includes(i)),true,null,false,m.phone,m);
    if(copyName){build.names=null;build.groups.delete(-3)}
    if(copyNumbers)build.identities=null;
    if(!blocks){build.n=seg.n;pos+=seg.n}
    while(build.n<seg.n){
      if(p===rows.length){
        const {value}=await blocks.next();
        checkIndex(value&&value.pos===pos&&value.data?.length);
        rows=value.data;p=0;
      }
      const count=Math.min(seg.n-build.n,rows.length-p);
      const slice=rows.slice(p,p+count);
      for(let n=0;n<count;n++){
        const row=slice[n],projected=[];
        if(creditRow(row,m.number))omit.push(pos+n);
        else if(headerPending){omit.push(pos+n);headerPending=false}
        else for(const i of missing)projected[i]=row[i];
        slice[n]=projected;
      }
      for(const i of unseen)if(slice.some(row=>hasCellValue(row[i]))){
        meta.populated[i]=true;unseen.delete(i);
      }
      build.append(slice,missing.length,missing);
      pos+=count;p+=count;
      if(performance.now()-last>150){
        conversionStatus(t.label+' · השלמת '+missing.length+' עמודות מתוך '+t.cols.length,100*pos/old.total);
        last=performance.now();
      }
    }
    const desc=await build.store(out);
    for(const i of copyName?[...stored,-3]:stored){
      const {desc:part,populated}=copyLegacyPart(idx,seg.parts[i],lexMap,out);
      desc.parts[i]=part;
      if(i>=0)meta.populated[i]||=populated;
      else meta.populated[m.person]||=old.populated?.[m.person]??populated;
    }
    if(copyNumbers){
      const values=new Float64Array(seg.n);
      let used=0;
      gatherRanges(file,seg.numbers.map(part=>({at:part.at,n:part.len,apply:b=>{
        const page=decodeNumbers(part,b);
        checkIndex(used+page.length<=seg.n);
        values.set(page,used);used+=page.length;
      }})));
      if(used)meta.populated[m.number]=true;
      await storeIdentityPages(desc,values.subarray(0,used),out);
    }
    if(seg.links)desc.links=copyLegacyLinks(idx,seg.links,dirs,out);
    meta.segments.push(desc);
  }
  checkIndex(!blocks||p===rows.length&&(await blocks.next()).done);
  if(omit.length)meta.omit=omit;
  meta.total=old.total-omit.length;
  meta.keys=old.keys.map(([i,k])=>[logicalRow(omit,i),k]).filter(([i])=>i>=0).sort((a,b)=>a[0]-b[0]);
  checkIndex((t.count==null||t.count===meta.total)&&await indexIdentity(t)===identity);
  const doc=idxEncoder.encode(JSON.stringify(meta)),tail=new Uint8Array(16),view=new DataView(tail.buffer);
  view.setUint32(0,doc.length,true);view.setUint32(4,indexCheck(doc),true);
  tail.set(idxEncoder.encode(indexMagic),8);
  conversionStatus(t.label+' · שמירת האינדקס',100);
  const body=new Blob([...pieces,doc,tail]);
  await saveConversion(t,['auto',t.label],body);
  meta.outputSize=body.size;
  return meta;
}

function excludedPositions(tables,starts){
  return tables.flatMap((t,s)=>(t?.omit||[]).map(i=>starts[s]+i));
}
function translatePeople(index,omit){
  if(!omit.length||index.lines===1)return index;
  const next=new Uint32Array(index.next.length-omit.length);
  for(let i=0,k=0;i<index.next.length;i++){
    const edge=index.next[i];
    if(i===omit[k]){checkIndex(!edge);k++;continue}
    if(edge){
      const previous=logicalRow(omit,edge-1);
      checkIndex(previous>=0);next[i-k]=previous+1;
    }
  }
  return {...index,next};
}
function translateOrder(result,omit){
  if(!omit.length)return result;
  const order=new Uint32Array(result.order.length-omit.length);
  let filled=0,n=0;
  for(let i=0;i<result.order.length;i++){
    const pos=logicalRow(omit,result.order[i]);
    if(pos<0)continue;
    order[n++]=pos;
    if(i<result.filled)filled++;
  }
  checkIndex(n===order.length);
  return {order,filled};
}
async function convertPositions(ctx,maps,before,after){
  const columns=maps.map(m=>m.number??null);
  const participating=items=>items.map((t,s)=>columns[s]==null?null:t);
  const tables=participating(before),current=participating(after);
  const sources=current.filter(Boolean);
  let group=null;
  if(sources.length>=2&&columns.every((c,i)=>c==null||current[i])){
    const key=await peopleIdentity(tables,columns);
    const file=ctx.old.get(key);
    if(file){
      conversionStatus('העברת איחוד הרשומות');
      const {index}=restorePeople(file,key,tables);
      if(index.lines>1)group={...index,columns};
      const identity=await peopleIdentity(current,columns);
      if(!ctx.done.has(identity)){
        const counts=current.map(t=>t?.count??null);
        const omitted=excludedPositions(current,index.starts);
        const translated=translatePeople(index,omitted);
        const body=index.lines>1?packPeople(identity,translated,counts):
          packPositions({kind:'people',identity,counts,backward:true,total:counts.reduce((n,c)=>n+(c||0),0)},new Uint8Array());
        await ctx.write(sources[0],['people',sources.map(t=>t.label)],body,file);
      }else ctx.ready++;
    }
  }
  if(!ctx.orders)return;
  conversionStatus('העברת מיוני העמודות');
  for(let src=-1;src<collections.length;src++){
    const active=(t,s)=>src<0||s===src;
    const list=after.filter(active);
    if(list.some(t=>!t))continue;
    const layout=orderLayout({src,people:!!group},before,group);
    const omit=excludedPositions(after.map((t,s)=>active(t,s)?t:null),layout.starts);
    for(const f of sheetFields(collections,maps,src)){
      const kind=f.src?'source':f.mapped;
      if(kind==='age')continue; // Historical stored ages cannot order calculated ages.
      const ids=maps.map((m,s)=>kind==='person'?nameMapping(m):[f.idx?.get(s)]);
      const msg={src,field:f.key,kind,ids};
      const oldKey=await orderIdentity(msg,layout,before),file=ctx.old.get(oldKey);
      if(!file)continue;
      const identity=await orderIdentity(msg,layout,after);
      if(ctx.done.has(identity)){ctx.ready++;continue}
      const {order,filled}=translateOrder(readOrder(file,oldKey,layout),omit);
      const body=packPositions({kind:'order',identity,total:order.length,filled},new Uint8Array(order.buffer));
      await ctx.write(list[0],['order',f.key,list.map(t=>t.label)],body,file);
      ctx.done.set(identity,true);
    }
  }
}
async function convertIndexes(files){
  const inputs=files.filter(f=>!/\.agidx$/i.test(f.name));
  const ctx={old:new Map(),done:new Map(),orders:0,ready:0,converted:0,oldBytes:0,newBytes:0,
    async write(t,scope,body,file){
      await saveConversion(t,scope,body);
      this.converted++;this.oldBytes+=file.size;this.newBytes+=body.size;
    }};
  const notes=[];
  conversionStatus('בדיקת קובצי האינדקס');
  for(const input of files.filter(f=>/\.agidx$/i.test(f.name)).sort((a,b)=>b.lastModified-a.lastModified)){
    const file=asFile(input);
    try{
      const {meta}=indexHeader(file);
      if(!file.packed&&meta.kind==='order')ctx.orders++;
      const store=file.packed?ctx.done:ctx.old;
      if(!store.has(meta.identity))store.set(meta.identity,file);
    }catch{
      notes.push(file.name+' · לא ניתן לקרוא את האינדקס');
    }
  }
  await importFiles(inputs);
  notes.push(...warnings);
  const maps=collections.map(t=>infer(t.cols));
  const before=[],after=[];
  for(const [s,t] of collections.entries()){
    before.push(null);after.push(null);
    try{
      conversionStatus(t.label+' · בדיקת התאמה');
      const prev=await indexIdentity(t,true),identity=await indexIdentity(t);
      const file=ctx.old.get(prev),packed=ctx.done.get(identity);
      let meta;
      if(packed){
        meta=readIndex(packed);ctx.ready++;
      }else if(file){
        meta=await convertTable(t,file,maps[s],identity);
        ctx.converted++;ctx.oldBytes+=file.size;ctx.newBytes+=meta.outputSize;
      }else{
        notes.push(t.label+' · לא נמצא אינדקס מתאים');continue;
      }
      const base={label:t.label,file:t.file};
      before[s]={...base,identity:prev,count:meta.total+(meta.omit?.length||0),indexFile:{meta:{identity:prev}}};
      after[s]={...base,identity,count:meta.total,omit:meta.omit,indexFile:{meta:{identity}}};
    }catch(e){notes.push(t.label+' · '+reason(e))}
  }
  try{await convertPositions(ctx,maps,before,after)}catch(e){notes.push('איחוד ומיונים · '+reason(e))}
  const {converted,ready,oldBytes,newBytes}=ctx;
  postMessage({tag:'converted',converted,ready,oldBytes,newBytes,notes,
    skipped:Math.max(0,ctx.old.size-converted-ready)});
}
