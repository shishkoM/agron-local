// Repack a managed companion in an idle worker. Only read the index, never
// the source database. The launcher keeps the current offsets valid until
// the next start, when it reclaims superseded records in a single pass.
function chooseBanks(meta){
  const groups=new Map(),used=new Set();
  for(const seg of meta.segments)for(const [id,p] of Object.entries(seg.parts)){
    const lex=meta.lex[p.lex];
    if(used.has(lex)||!lex.raw||lex.raw>12*1048576||lex.len<2048||p.size>262144)continue;
    used.add(lex);
    if(!groups.has(id))groups.set(id,[]);
    groups.get(id).push(lex);
  }
  return [...groups.values()].filter(group=>group.length>=4);
}
function labelCodes(keys,codes){
  const ordinals=new Uint32Array(keys.length);
  let sorted=true,last=-1;
  for(const [i,key] of keys.entries()){
    const id=codes.get(key);
    checkIndex(id!=null);
    if(id<=last)sorted=false;
    ordinals[i]=last=id;
  }
  const width=32-Math.clz32(codes.size-1);
  const bits=sorted&&codes.size<=width*keys.length?0:width;
  const data=new Uint8Array(Math.ceil((bits?bits*keys.length:codes.size)/8));
  for(let i=0;i<ordinals.length;i++){
    const id=ordinals[i];
    if(bits)putPacked(data,0,i*bits,bits,id);
    else data[id>>>3]|=1<<(id&7);
  }
  return {bits,data};
}
async function buildBank(idx,group,room){
  const words=new Set();
  let stored=0,labels=0,chars=0;
  for(const lex of group){
    const text=lexiconText(idx,lex);
    // Simple quoted labels only. Leave escaped JSON and general-purpose
    // keys (including arrays) in their original independent format.
    if(text.includes('\\'))return;
    const list=JSON.parse(text);
    if(!Array.isArray(list)||list.length>262144||!list.length)return;
    for(const key of list){
      if(typeof key!=='string')return;
      if(words.has(key))continue;
      words.add(key);chars+=key.length+3;
      if(words.size>262144||chars>Math.min(room,12*1048576))return;
    }
    labels+=list.length;stored+=lex.len;
    await waitTick();
  }
  if(words.size<2||labels<words.size*2)return;
  const sorted=[...words].sort(),raw=idxEncoder.encode(JSON.stringify(sorted));
  const weight=raw.length+(words.size+1)*4;
  if(weight>room||raw.length>12*1048576)return;
  const [bytes]=compactBytes(raw);
  if(bytes.length>=stored*.9)return;
  const codes=new Map(sorted.map((key,i)=>[key,i]));
  const bank={count:words.size,raw:raw.length,len:bytes.length,crc:indexCheck(raw)};
  const pages=[];
  let saved=-bytes.length;
  parseBank(raw,bank);
  for(const lex of group){
    const keys=JSON.parse(lexiconText(idx,lex));
    const {bits,data}=labelCodes(keys,codes);
    if(data.length+128>=lex.len)continue;
    const props={count:keys.length,bits,check:indexCheck(data),len:data.length};
    selectedLabels(idx,{...lex,...props,basis:bank},data);
    pages.push({lex,props,data});saved+=lex.len-data.length;
    await waitTick();
  }
  if(saved>65536)return {bank,bytes,pages,weight};
}
async function slimCompanion(file,meta,blocks){
  const idx={file,meta},chunks=[indexMagic],changed=new Map(),digits=new Map();
  const banks=[];
  let size=8,room=32*1048576;
  for(const group of chooseBanks(meta)){
    if(banks.length>=32||room<=0)break;
    const result=await buildBank(idx,group,room);
    if(!result)continue;
    const {bank,bytes,pages,weight}=result;
    room-=weight;
    bank.at=size;chunks.push(bytes);size+=bytes.length;
    for(const {lex,props,data} of pages)changed.set(lex,{props:{...props,bank:banks.length},data});
    bankCache.delete(bank);
    banks.push(bank);
  }
  for(const seg of meta.segments)for(const part of seg.digits)
    if(part.len>=2048&&part.width<=12&&part.width>=3)digits.set(part,seg.n);
  // Coalesce unchanged runs, including posting pages and relationship
  // directories. Blob construction releases each temporary read buffer.
  const last=blocks.at(-1);
  const end=last.at+last.len+(last.info||0);
  let start=8;
  async function copyTo(end){
    while(start<end){
      const next=Math.min(start+8*1048576,end);
      const bytes=await file.slice(start,next).arrayBuffer();
      checkIndex(bytes.byteLength===next-start);
      chunks.push(new Blob([bytes]));start=next;
    }
  }
  for(const block of blocks){
    const {at,len}=block;
    let update=changed.get(block);
    if(digits.has(block)){
      const rows=digits.get(block),input=indexSlice(file,at,len);
      checkIndex(indexCheck(input)===block.crc);
      const raw=digitBytes(input,block,rows);
      const packed=packDecimal(raw,rows,block.width);
      if(packed&&packed.data.length+96<len){
        const {data,decimal}=packed;
        const props={decimal,crc:indexCheck(data),len:data.length};
        const back=unpackDecimal(data,{...block,...props},rows);
        checkIndex(indexCheck(back)===indexCheck(raw));
        update={data,props};
      }
    }
    if(update){
      await copyTo(at);
      chunks.push(update.data);changed.delete(block);
      start=at+len;Object.assign(block,update.props);
    }
    block.at=size;
    size+=block.len+(block.info||0);
  }
  await copyTo(end);
  meta.banks=banks;meta.origin=file.name;meta.sourceSize=file.size;meta.version=5;
  const doc=idxEncoder.encode(JSON.stringify(meta)),tail=new DataView(new ArrayBuffer(8));
  checkIndex(doc.length<128*1048576);
  tail.setUint32(0,doc.length,true);tail.setUint32(4,indexCheck(doc),true);
  const body=new Blob([...chunks,doc,tail.buffer,indexMagic]);
  checkIndex(body.size===size+doc.length+16);
  return body;
}
async function buildSlim(input){
  const file=asFile(input),blocks=[],meta=readIndex(file,blocks);
  checkIndex(quickEligible(file,meta.total)&&meta.compact>=2&&!meta.origin);
  const body=await slimCompanion(file,meta,blocks);
  let item;
  if(body.size<file.size){
    const res=await fetch(file.localBase+'save?i='+file.slot,{method:'POST',body,headers:{'X-Index':'agron-v10'}});
    checkIndex(res.ok);
    item=await res.json();
    checkIndex(item.packed&&item.size===body.size);
  }
  postMessage({tag:'slimDone',name:file.name,item});
}
