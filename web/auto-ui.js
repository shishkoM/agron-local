// One independent builder. The foreground reader always remains available.
const portableMode=document.documentElement.dataset.portable==='1'&&location.hostname==='127.0.0.1'&&location.protocol==='http:';
const localBase=portableMode?new URL('./',location.href).href:'';
let warmTimer=0,autoJob=null,autoToken=0,autoTimer=0,indexDB=null;
const manualOnly=new Set(),autoFailures=new Set();
function openIndexStore(){
  if(!indexDB)indexDB=new Promise((resolve,reject)=>{
    const request=indexedDB.open('agron.local.acceleration.10',1);
    request.onupgradeneeded=()=>request.result.createObjectStore('packed');
    request.onerror=()=>reject(request.error||Error());request.onblocked=()=>reject(Error());
    request.onsuccess=()=>{
      const db=request.result;
      db.onversionchange=()=>{db.close();indexDB=null};
      resolve(db);
    };
  });
  return indexDB;
}
async function indexStorage(key,op='get',value){
  if(!key)throw Error();
  const db=await openIndexStore();
  return new Promise((resolve,reject)=>{
    const tx=db.transaction('packed',op==='get'?'readonly':'readwrite');
    const st=tx.objectStore('packed');
    const req=op==='put'?st.put(value,key):op==='delete'?st.delete(key):st.get(key);
    tx.oncomplete=()=>resolve(req.result);
    tx.onerror=tx.onabort=()=>reject(tx.error||Error());
  });
}
function mappedFields(m){
  return [...new Set(['first','last','person','city','street','house','booth','place','address','dest'].map(k=>m[k]).filter(k=>k!=null))].sort((a,b)=>a-b);
}
const mapProfile=m=>JSON.stringify([m.address!=null?3:2,mappedFields(m),linkMapping(m),m.phone??null,
  m.number??null,nameMapping(m)]);
function matchesProfile(a,m){
  return a?.version>=2&&(m.address==null||sameHome(a.home,m))&&a.populated&&a.numeric&&!a.linksOnly&&
    JSON.stringify([a.compact,a.ids.slice().sort((x,y)=>x-y),a.relations,a.phoneColumn??null,a.numberColumn??null,a.nameColumns])===mapProfile(m);
}
function autoKey(t){return JSON.stringify([t.fileId,t.label,t.signature])}
// One low-priority table at a time. The foreground always has the
// original compact index, even on a read-only drive or an interrupted build.
let quickJob,quickTimer;
const triedQuick=new Set();
function queueQuick(){
  clearTimeout(quickTimer);
  if(!portableMode||quickJob||demo||!executor)return;
  const primary=dbs.find(t=>t.accelerated?.slim&&!triedQuick.has('slim:'+t.accelerated.name));
  const target=primary||dbs.find(t=>t.accelerated?.build&&!triedQuick.has(t.accelerated.name));
  const accel=!primary;
  if(!target)return;
  quickTimer=setTimeout(()=>{
    if(waiting||pending||editing||autoJob||indexJob||peopleJob?.worker){queueQuick();return}
    const live=target.accelerated;
    if(!dbs.includes(target)||!(accel?live?.build:live?.slim))return;
    triedQuick.add(accel?live.name:'slim:'+live.name);
    try{
      const w=quickJob=makeWorker();
      w.compacting=!accel;
      w.targetTable=target;
      refreshStorageStatus();
      const stop=failed=>{
        w.terminate();
        if(quickJob!==w)return;
        if(failed)live[accel?'quickFailed':'slimFailed']=true;
        quickJob=null;
        refreshStorageStatus();queueQuick();
      };
      w.onerror=()=>stop(true);
      w.onmessage=({data:d})=>{
        if(d.tag==='slimDone'&&d.name===live.name){
          live.slim=null;
          if(d.item){notePacked(d.item);live.saved=live.size-d.item.size}
          else live.unchanged=true;
        }else if(d.tag==='quickKept'&&d.name===live.name){
          live.build=null;live.kept=true;
        }else if(d.tag==='quickDone'&&d.name===live.name){
          live.build=null;live.quickSize=d.quick.size;live.quickName=d.quick.name;
          live.quickPacked=!!d.quick.packed;
          if(live.quickPacked)notePacked(d.quick);
          post({...d,op:'attachQuick'});
        }else return stop(true);
        stop(false);
      };
      if(!accel){
        w.postMessage({op:'buildSlim',file:live.slim});return;
      }
      w.postMessage({op:'buildQuick',file:live.build,previous:live.quickSize});
    }catch{
      live[accel?'quickFailed':'slimFailed']=true;
      quickJob?.terminate();quickJob=null;refreshStorageStatus();queueQuick();
    }
  },2500);
}
function stopAutomatic(clear=false){
  clearTimeout(quickTimer);
  if(clear){quickJob?.terminate();quickJob=null;triedQuick.clear()}
  clearTimeout(autoTimer);clearTimeout(warmTimer);
  if(autoJob){autoJob.worker?.terminate();autoJob.controller?.abort();autoJob=null}
  if(clear){manualOnly.clear();autoFailures.clear()}
}
function autoSource(j){
  if(!j||j.owner!==executor)return -1;
  return dbs.findIndex(t=>autoKey(t)===j.key);
}
function validAuto(j){
  const s=autoSource(j);
  return autoJob===j&&s>=0&&mapProfile(maps[s])===j.profile;
}
function queueAutomatic(){
  clearTimeout(autoTimer);
  if(autoJob&&!validAuto(autoJob))stopAutomatic();
  if(!demo&&executor&&!indexJob&&!editing)autoTimer=setTimeout(nextAutomatic,20);
}
function nextAutomatic(){
  if(demo||editing||indexJob||!executor)return;
  if(autoJob){
    if(autoJob.pendingFile)attachAutomatic(autoJob);
    return;
  }
  const needsIndex=(t,i)=>{
    const key=autoKey(t),a=t.accelerated;
    if(manualOnly.has(key)||autoFailures.has(key))return false;
    if(!a)return true;
    const missingFamily=hasFamily(maps[i])&&!sameLinkMap(a.relations,maps[i],false);
    return (!a.populated||a.automatic||missingFamily)&&!matchesProfile(a,maps[i]);
  };
  // Prepare tables with missing family links before upgrading other indexes.
  let s=dbs.findIndex((t,i)=>hasFamily(maps[i])&&!sameLinkMap(t.accelerated?.relations,maps[i],false)&&needsIndex(t,i));
  if(s<0)s=dbs.findIndex(needsIndex);
  if(s<0){
    refreshIndexButton();
    clearTimeout(warmTimer);
    const owner=executor;
    const warm=()=>{
      if(!owner||owner!==executor||demo||editing||autoJob)return;
      if(waiting||pending||peopleJob?.worker){warmTimer=setTimeout(warm,350);return}
      post({op:'warmWords'});
    };
    // Warm dictionaries while the independent reader restores the merged
    // view. Searches still pause background work on every lane.
    post({op:'preparePool',paused:waiting});
    queueQuick();
    warmTimer=setTimeout(warm,500);
    return;
  }
  const t=dbs[s],j=autoJob={owner:executor,key:autoKey(t),profile:mapProfile(maps[s]),token:++autoToken,
    label:t.label,id:t.fileId,slot:t.slot,signature:t.signature,total:0,phase:'lookup',pieces:[]};
  refreshIndexButton();lookupAutomatic(j);
}
async function lookupAutomatic(j){
  let record;
  if(j.slot==null&&j.signature){
    try{record=await indexStorage(j.signature)}catch{}
  }
  if(!validAuto(j))return;
  if(record?.profile===j.profile&&record.file instanceof Blob){
    j.fromSaved=true;j.persistent=true;j.pendingFile=record.file;attachAutomatic(j);
  }else buildAutomatic(j);
}
function buildAutomatic(j){
  if(!validAuto(j))return;
  const s=autoSource(j);
  j.phase='build';j.fromSaved=false;j.pendingFile=null;
  refreshIndexButton();
  try{
    const w=j.worker=makeWorker(),channel=new MessageChannel();
    w.onerror=()=>autoFailed(j);
    w.onmessage=({data:d})=>{
      if(!validAuto(j))return;
      if(d.tag==='indexProgress'){
        j.total=d.total;j.size=d.size;refreshIndexButton();
      }else if(d.tag==='indexBytes'){
        try{j.pieces.push(new Blob([d.data]));w.postMessage({op:'indexAck'})}catch{autoFailed(j)}
      }else if(d.tag==='indexBuilt'){
        w.terminate();j.worker=null;
        finishAutomatic(j,d).catch(()=>autoFailed(j));
      }else if(d.tag==='indexStopped'||d.tag==='error')autoFailed(j);
    };
    w.postMessage({op:'autoBuild',port:channel.port1,mapping:maps[s]},[channel.port1]);
    executor.postMessage({op:'autoSeed',s,id:j.id,label:j.label,port:channel.port2},[channel.port2]);
  }catch{autoFailed(j)}
}
async function finishAutomatic(j,d){
  j.phase='save';refreshIndexButton();
  const file=new File(j.pieces,'אינדקס אוטומטי.agidx');
  j.pieces=null;
  if(file.size!==d.size)throw Error();
  j.persistent=false;j.pendingFile=file;
  try{
    if(j.slot!=null&&portableMode){
      j.controller=new AbortController();
      const res=await fetch(localBase+'save?i='+j.slot,{method:'POST',headers:await indexHeaders(['auto',j.label]),
        body:file,signal:j.controller.signal});
      if(!res.ok)throw Error();
      const item=await res.json();
      if(item.size!==file.size)throw Error();
      notePacked(item);
      j.pendingFile={...item,localBase};
    }else{
      await indexStorage(j.signature,'put',{profile:j.profile,file});
    }
    j.persistent=true;
  }catch{}
  if(validAuto(j))attachAutomatic(j);
}
function attachAutomatic(j){
  if(editing||!validAuto(j)||!j.pendingFile||j.phase==='attach')return;
  j.phase='attach';refreshIndexButton();
  if(linkState&&!linkState.indexed&&!linkState.done&&!linkState.failed&&linkState.item.s===autoSource(j)){
    // A scan can otherwise keep the newly built index queued behind it.
    j.interrupted=linkState;post({op:'cancelLink'});
  }
  post({op:'autoAttach',s:autoSource(j),id:j.id,label:j.label,file:j.pendingFile,
    profile:j.profile,persistent:j.persistent,token:j.token});
}
function automaticReply(d){
  const j=autoJob;
  if(!j||j.token!==d.token||!validAuto(j))return;
  if(j.interrupted&&linkState===j.interrupted&&modal.open){
    const {item,kind,back,restore}=linkState;
    if(!d.failed)dbs[item.s].accelerated=d.accelerated;
    openLinks(item,kind,back,restore);
  }
  if(d.failed){
    if(j.fromSaved){buildAutomatic(j);return}
    autoFailed(j);return;
  }
  const t=dbs[autoSource(j)];
  t.accelerated=d.accelerated;t.count=d.count;t.countFile=null;
  autoJob=null;hideEmptyFilters();refreshIndexButton();listSources();showSize();queueAutomatic();
}
function autoFailed(j){
  if(j!==autoJob)return;
  autoFailures.add(j.key);stopAutomatic();refreshIndexButton();queueAutomatic();
}
function automaticMessage(){
  if(demo)return '';
  const items=source<0?dbs:[dbs[source]].filter(Boolean);
  const done=items.filter(t=>t.accelerated).length;
  if(autoJob&&(source<0||source===autoSource(autoJob))){
    const j=autoJob,s=autoSource(j);
    const suffix=items.length>1?' · '+num(Math.min(items.length,done+1))+' מתוך '+num(items.length):'';
    const detail=j.phase==='build'&&j.total?' · '+num(j.total)+' רשומות':'';
    const step=j.phase==='lookup'?'בודק אינדקס':j.phase==='build'?'מכין אינדקס ברקע':j.phase==='save'?'שומר אינדקס':'מפעיל אינדקס';
    return step+suffix+' · '+(dbs[s]?.label||j.label)+detail+' · אפשר לחפש כעת';
  }
  if(quickJob&&items.includes(quickJob.targetTable)){
    const step=quickJob.compacting?'דוחס את האינדקס הראשי':quickJob.targetTable.accelerated?.quickSize?'מקטין את אינדקס העזר':'מכין אינדקס עזר';
    return step+' · '+quickJob.targetTable.label+' · אפשר להמשיך לחפש';
  }
  if(items.some(t=>t.accelerated?.saved))return 'האינדקס הראשי נדחס. המקום יתפנה בפתיחה הבאה.';
  if(items.some(t=>autoFailures.has(autoKey(t))))return 'הכנת חלק מהאינדקסים נכשלה. החיפוש במקורות אלה ימשיך בסריקה.';
  if(items.some(t=>t.accelerated?.automatic&&!t.accelerated.persistent))return 'אינדקס זמני פעיל. השמירה לא הצליחה ולכן האינדקס ייבנה שוב בפתיחה הבאה.';
  if(!items.some(t=>t.accelerated?.automatic))return '';
  if(items.some(t=>t.slot!=null))return 'האינדקסים המקומיים מוכנים. להעברה למחשב אחר העתיקו את כל התיקייה, כולל תיקיית Indexes.';
  return 'האינדקס הדחוס זמין בחלון זה. לשימוש חוזר אוטומטי הניחו את המאגר ליד התוכנה לפני הפעלתה.';
}
async function openLocalFolder(){
  try{
    const r=await fetch(localBase+'files',{cache:'no-store'});
    if(!r.ok)throw Error();
    const items=(await r.json()).map(f=>({...f,localBase}));
    items.forEach(notePacked);
    oldCompanions=items.filter(f=>!f.packed&&/^agron-(?:auto|people|order-[0-9a-f]{16})-[0-9a-f]{32}\.agidx$/.test(f.name));
    peopleFiles=items.filter(f=>/^agron-people-.*\.agidx$/i.test(f.name)).sort((a,b)=>b.lastModified-a.lastModified);
    orderFiles=items.filter(f=>/^agron-order-.*\.agidx$/i.test(f.name)).sort((a,b)=>b.lastModified-a.lastModified);
    const files=items.filter(f=>!f.name.endsWith('.agfast')&&!/^agron-(?:people|order)-.*\.agidx$/i.test(f.name));
    if(files.some(f=>!f.name.toLowerCase().endsWith('.agidx'))){
      load(files);return;
    }
    load();
  }catch{load();warning('לא ניתן לקרוא את תיקיית המאגרים. פתחו שוב את התוכנה מהכונן.')}
}
async function startApplication(){
  await loadViewPrefs();
  if(portableMode)return openLocalFolder();
  load();
}
startApplication().catch(()=>warning('טעינת הממשק נכשלה. יש לפתוח מחדש את התוכנה.'));

if(typeof window!=='undefined'&&portableMode){
  const checkRelease=async(method='GET')=>{
    const r=await fetch(localBase+'update',{method,headers:{'X-Index':'agron-v10'}});
    if(!r.ok)throw Error('update');
    return r.json();
  };
  window.addEventListener('load',async()=>{
    if(!navigator.onLine)return;
    try{
      const result=await checkRelease();
      if(!result.available||modal.open)return;
      pop('עדכון אגרון מקומי');
      body.append(el('p',null,'פורסמה גרסה חדשה: '+result.version+'. הנתונים והאינדקסים יישמרו.'));
      foot.append(btn('אחר כך','outlined',closePop),btn('עדכון והפעלה מחדש','primary',async()=>{
        const status=el('p',null,'מוריד ובודק את העדכון…');body.append(status);
        foot.replaceChildren();
        try{await checkRelease('POST')}catch{status.textContent='העדכון נכשל. בדקו חיבור והרשאות כתיבה.';foot.append(btn('סגירה','outlined',closePop))}
      }));
    }catch{}
  });
}
