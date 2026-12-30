// Portable reads are restricted to the launcher's pre-enumerated file slots.
// The local HTML continues to use browser File objects without any connection.
class FolderFile{
  constructor(meta){Object.assign(this,meta);this.offset=this.offset||0}
  slice(start=0,end=this.size){
    start=Math.min(this.size,Math.max(0,start));end=Math.min(this.size,Math.max(start,end));
    return new FolderFile({...this,offset:this.offset+start,size:end-start});
  }
  address(list){
    return this.localBase+'read?i='+this.slot+'&r='+list.map(a=>a.offset+'-'+a.size).join(',');
  }
  bytes(list=[this]){
    const n=list.reduce((total,f)=>total+f.size,0);
    if(!n)return new Uint8Array();
    const x=new XMLHttpRequest();x.open('GET',this.address(list),false);x.responseType='arraybuffer';
    x.send();
    if(x.status!==200||x.response?.byteLength!==n)problem('הקובץ השתנה או שהכונן נותק. פתחו שוב את התוכנה.');
    return new Uint8Array(x.response);
  }
  arrayBuffer(){return this.readRanges([this])}
  async readRanges(list,signal){
    const size=list.reduce((n,f)=>n+f.size,0);
    if(!size)return new ArrayBuffer(0);
    const res=await fetch(this.address(list),{cache:'no-store',signal});
    if(!res.ok)problem('קובץ המקור אינו זמין.');
    const block=await res.arrayBuffer();
    if(block.byteLength!==size)problem('קריאה חלקית מהכונן.');
    return block;
  }
  stream(){
    let pos=0;
    return new ReadableStream({pull:async ctl=>{
      if(pos===this.size){ctl.close();return}
      const part=this.slice(pos,pos+2097152);
      ctl.enqueue(new Uint8Array(await part.arrayBuffer()));pos+=part.size;
    }});
  }
}
const asFile=f=>f?.localBase&&!(f instanceof FolderFile)?new FolderFile(f):f;
function provideIndexSource(msg){
  const t=collections[msg.s];
  try{
    if(!t||msg.id!==t.fileId||msg.label!==t.label)throw Error();
    const seed={identity:t.indexFile?.meta.identity,beforeHeader:t.beforeHeader};
    for(const key of ['file','dbFile','label','cols','count','tableName','leadingHeader','from','expr','indices','quoted','keySQL','parts','rows'])seed[key]=t[key];
    if((msg.identities||msg.home&&t.indexFile?.meta.home)&&t.indexFile?.meta.compact)seed.companion=t.indexFile.file;
    if(msg.probe){
      seed.selection=msg.selection;
      seed.blocked=msg.blocked;
      if(msg.selection)seed.anchors=t.keys;
    }
    msg.port.postMessage(seed,seed.selection?[seed.selection.buffer]:[]);
  }catch{msg.port.postMessage(null)}
  finally{msg.port.close()}
}
async function readSeed(port,open=true){
  const t=await new Promise((resolve,reject)=>{
    port.onmessage=e=>resolve(e.data);
    port.onmessageerror=reject;
  });
  port.close();
  if(!t)problem('מקור הנתונים נסגר.');
  t.file=asFile(t.file);
  if(t.dbFile)t.dbFile=asFile(t.dbFile);
  return open?openSeed(t):t;
}
async function openSeed(t){
  if(t.dbFile){
    t.db=await openSQLite(t.dbFile);t.keys=t.anchors||new Map();t.lanes=new Map();
  }
  return t;
}
async function prepareAutomatic(msg){
  const t=await readSeed(msg.port);
  collections=[t];
  await buildPersistent({s:0,mapping:msg.mapping,relations:true,numeric:true});
}
