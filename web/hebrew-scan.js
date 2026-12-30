// Negative filter for free-text Hebrew searches in ordinary UTF-8 SQLite rowid tables.
// Read the leaf pages in rowid order. Possible hits always go through the ordinary
// SQLite projection and makeTest, including normalization and all other conditions.
const alphabet=27,wordsPerFilter=Math.ceil(alphabet**3/32);
const filtersPerPage=navigator.deviceMemory>=8?4:2,filterRows=batchSize/filtersPerPage;
const gramBudget=(navigator.deviceMemory>=8?96:48)*1048576;
let gramBytes=0;
function gramPlan(msg){
  if(!msg.qs||msg.link||msg.onlyFav)return;
  const terms=splitWords(msg.qs.all||'');
  for(const [k,v] of Object.entries(msg.qs)){
    if(!['all','age','house','phone','number','booth'].includes(k)&&v)terms.push(norm(v));
  }
  for(const c of msg.custom||[])if(!['blank','exclude'].includes(c.op))terms.push(norm(c.v));
  const codes=[];
  for(const run of terms.flatMap(w=>w.match(/[א-ת]{3,}/g)||[])){
    for(let i=2;i<run.length&&codes.length<30;i++){
      const code=((run.charCodeAt(i-2)-1488)*27+run.charCodeAt(i-1)-1488)*27+run.charCodeAt(i)-1488;
      if(!codes.includes(code))codes.push(code);
    }
  }
  if(!codes.length)return;
  const flags=new Uint32Array(27**3);
  codes.forEach((c,i)=>flags[c]=1<<i);
  return {codes,flags,wanted:(1<<codes.length)-1};
}
function readShort(b,i){return b[i]*256+b[i+1]}
function readLong(b,i){return readShort(b,i)*65536+readShort(b,i+2)}
function fileInfo(file){
  const h=readBytes(file,0,100);
  const pageSize=readShort(h,16)||0;
  if(readLong(h,56)!==1||h[20]||readLong(h,52)>Math.floor(file.size/512))return;
  const size=pageSize===1?65536:pageSize;
  if(size<512||size>65536||size&(size-1)||file.size%size)return;
  return {size,pages:file.size/size};
}
function leafReader(t){
  const {size,pages}=t.geometry,file=t.dbFile;
  const todo=[t.rootPage],seen=new Set();
  const unit=2097152,small=65536,windows=new Map();
  let view=null,position=0,prefetched=-1;
  function fetchPart(start,bytes){
    const part={start,end:Math.min(start+bytes,file.size)};
    requestedBytes+=part.end-start;
    part.ready=file.slice(start,part.end).arrayBuffer().then(b=>{
      part.words=new Uint32Array(b,0,Math.floor(b.byteLength/4));
      return part.bytes=new Uint8Array(b);
    },()=>null);
    if(windows.size>=6)windows.delete(windows.keys().next().value);
    windows.set(start,part);
    return part;
  }
  function getWindow(offset){
    const block=windows.get(offset-offset%unit);
    return block&&block.end>offset?block:windows.get(offset-offset%small);
  }
  // A leaf lookup in SQLite can reuse the same bytes during candidate verification.
  leafWindow={file,getWindow};
  async function fill(offset){
    const near=Math.abs(offset-position)<=2*unit;
    const bytes=near?unit:small;
    view=getWindow(offset);
    if(!view){
      const base=offset-offset%bytes;
      view=fetchPart(base,bytes);
    }
    if(!await view.ready)throw Error('read error');
  }
  function ahead(offset){
    // Branch pages can be several windows away. They must not evict the active leaf run.
    const contiguous=offset>=position&&offset-position<=small;
    position=offset;
    if(!contiguous||view.end>=file.size||view.end===prefetched||view.end-offset>unit*0.65)return;
    prefetched=view.end;
    if(!getWindow(view.end))fetchPart(view.end,view.end%unit?small:unit);
  }
  // Stop if a page is malformed and let the standard SQL reader handle it.
  function next(){
    while(todo.length){
      const pg=todo[todo.length-1];
      if(!Number.isInteger(pg)||pg<2||pg>pages||seen.has(pg))throw Error('invalid page');
      const start=(pg-1)*size;
      if(!view||start<view.start||start+size>view.end)return {fetch:start};
      todo.pop();
      const a=start-view.start,b=view.bytes,type=b[a],count=readShort(b,a+3);
      if(type===13){
        if(count*2+8>size)throw Error('invalid leaf');
        ahead(start);return {a,b,count,size,words:view.words};
      }
      if(type!==5||count*2+12>size)throw Error('invalid branch');
      seen.add(pg);
      todo.push(readLong(b,a+8));
      for(let i=count-1;i>=0;i--){
        const off=readShort(b,a+12+i*2);
        if(off<12+count*2||off+5>size)throw Error('invalid pointer');
        todo.push(readLong(b,a+off));
      }
    }
    return null;
  }
  return {next,fill};
}
// Hebrew letters have the UTF-8 byte pair D7 90..AA. Retaining extra
// candidates around punctuation is safe. Presentation forms, exceptional scalar
// mappings and overflow cells are deliberately left to the full SQL reader.
function inspectCell(b,start,end,filter,base,plan,words){
  let x=-1,y=-1,matched=0;
  for(let i=start;i<end;i++){
    const u=b[i];
    if(u===215){
      const v=b[i+1]-144;
      if(v>=0&&v<27){
        if(x>=0){
          const code=x*729+y*27+v;
          if(filter)filter[base+(code>>5)]|=1<<(code&31);
          matched|=plan.flags[code];
        }
        x=y;y=v;i++;
      }
    }else if(u===32||(u>=48&&u<=57)){
      x=y=-1;
      // Skip long runs of ASCII only after a true word boundary.
      if((i&3)===3&&i+16<end){
        let k=(i+1)>>>2;
        while(i+16<end&&!((words[k]|words[k+1]|words[k+2]|words[k+3])&0x80808080)){
          i+=16;k+=4;
        }
      }
    }else if(u===239&&(b[i+1]===172||b[i+1]===173)||u===226&&b[i+1]===132){
      if(filter)filter.fill(0xffffffff,base,base+wordsPerFilter);
      return true;
    }
  }
  return matched===plan.wanted;
}
function consumeLeaf(leaf,group,plan){
  const {b,a,size,count}=leaf;
  while(leaf.at<count&&group.n<batchSize){
    const off=readShort(b,a+8+leaf.at*2);
    if(off<8+count*2||off>=size)throw Error('invalid cell');
    let p=a+off;
    let len=b[p++],num=1;
    if(len&128){
      let z=len&127,byte;
      do{
        if(++num>5)throw Error('length');
        byte=b[p++];z=z*128+(byte&127);
      }while(byte&128);
      len=z;
    }
    let id=0;
    for(let k=0;;k++){
      if(k>=8)throw Error('wide key');
      const c=b[p++];id=id*128+(c&127);
      if(c<128)break;
    }
    if(!Number.isSafeInteger(id)||id<=group.last||p>a+size)throw Error('non-increasing key');
    group.last=id;
    if(!group.n)group.low=id;
    const rank=group.n++,base=Math.floor(rank/filterRows)*wordsPerFilter;
    leaf.at++;
    if(len>size-35){
      if(group.filter)group.filter.fill(0xffffffff,base,base+wordsPerFilter);
      group.indices.push(rank);group.ids.push(id);continue;
    }
    if(p+len>a+size)throw Error('corrupt payload');
    if(inspectCell(b,p,p+len,group.filter,base,plan,leaf.words)){
      group.indices.push(rank);group.ids.push(id);
    }
  }
}
function groupMayContain(g,k,plan){
  if(!g.filter)return true;
  for(const code of plan.codes){
    if(!(g.filter[k*wordsPerFilter+(code>>5)]&(1<<(code&31))))return false;
  }
  return true;
}
async function candidateRows(t,g,ids){
  if(!g.ids.length)return null;
  const fields=sqlProjection(t,ids);
  const rows=[];
  for(let i=0;i<g.ids.length;i+=400){
    const keys=g.ids.slice(i,i+400);
    const sql='SELECT '+fields+t.from+' WHERE '+t.keySQL+' IN ('+keys.map(()=>'?').join(',')+') ORDER BY '+t.keySQL;
    const found=await query(t.db,sql,keys);
    if(found.length!==keys.length)throw Error('row mismatch');
    for(let j=0;j<found.length;j++){
      const row=[];
      for(let k=0;k<ids.length;k++)row[ids[k]]=str(found[j][k]);
      rows[g.indices[i+j]]=row;
    }
  }
  return rows;
}
async function* hebrewBlocks(t,plan,indices,msg,m){
  const ids=indices?.length?indices:t.indices;
  const groups=t.grams||(t.grams=[]);
  let pos=0;
  // Re-read pages sequentially for common terms instead of materializing many full SQL rows.
  let likely=0;
  if(t.gramsDone){
    for(const g of groups)for(let k=0;k*filterRows<g.n;k++)if(groupMayContain(g,k,plan))likely++;
  }
  if(t.gramsDone&&likely<=Math.max(6,groups.length*filtersPerPage/40)){
    for(const g of groups){
      let data=null;
      for(let k=0;k*filterRows<g.n;k++){
        if(!groupMayContain(g,k,plan))continue;
        data??=[];
        const first=k*filterRows;
        const rows=await dbPage(t,pos+first,Math.min(filterRows,g.n-first));
        for(let i=0;i<rows.length;i++)data[first+i]=rows[i];
      }
      yield {pos,length:g.n,data,via:'index'};
      pos+=g.n;
    }
    return;
  }
  if(!msg.qs.all){
    yield* searchBlocks(t,indices,msg,m,true);
    return;
  }
  const r=leafReader(t);
  let leaf=null,prior=-1,done=false;
  try{
    for(;;){
      const index=pos/batchSize;
      const old=groups[index],bytes=4*filtersPerPage*wordsPerFilter;
      const filter=old?.filter||(gramBytes+bytes<=gramBudget?new Uint32Array(filtersPerPage*wordsPerFilter):null);
      const g={n:0,low:null,last:prior,indices:[],ids:[],filter};
      while(g.n<batchSize){
        if(!leaf||leaf.at>=leaf.count){
          leaf=r.next();
          if(!leaf){done=true;break}
          if(leaf.fetch!=null){await r.fill(leaf.fetch);leaf=null;continue}
          leaf.at=0;
        }
        consumeLeaf(leaf,g,plan);
      }
      if(!g.n)break;
      prior=g.last;
      t.keys.set(pos,g.low);
      const data=await candidateRows(t,g,ids);
      if(filter&&!old?.filter)gramBytes+=bytes;
      groups[index]={n:g.n,filter};
      yield {pos,length:g.n,data,via:'hebrew'};
      pos+=g.n;
      if(done)break;
    }
    if(t.count!=null&&t.count!==pos)throw Error('size mismatch');
    groups.length=pos?Math.ceil(pos/batchSize):0;
    t.gramsDone=true;
  }catch(err){
    leafWindow=null;t.noGram=true;
    yield* dbChunks(t,ids,pos);
  }finally{leafWindow=null}
}
