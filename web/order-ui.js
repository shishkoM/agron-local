// Sorting is independent of the viewport and of the source order used for
// favorites and relationship lookups. The row-number heading restores it.
let orderFiles=[],wantedOrder=null;
function sortable(cell,field){
  const v=sheet;
  const current=v.sortJob||v.sorted;
  const selected=field&&current?.key===field.key;
  const desc=selected&&current.desc;
  const label=field?(desc?'מיון עולה':selected?'מיון יורד':'מיון לפי '+field.label):'חזרה לסדר המקורי';
  cell.tabIndex=0;
  cell.title=label;
  cell.setAttribute('aria-sort',selected?desc?'descending':'ascending':'none');
  cell.setAttribute('aria-label',(field?field.label:'שורה')+' · '+label);
  if(selected)cell.append(el('span','sortDirection',desc?'↓':'↑'));
  const choose=()=>{
    if(v!==sheet)return;
    if(!field){
      wantedOrder=null;saveOrdering();
      if(v.sortJob||v.sorted){post({op:'cancelOrder'});applyOrder(v,null)}
      return;
    }
    wantedOrder={tables:dbs,src:source,key:field.key,desc:!!selected&&!desc};
    saveOrdering();
    if(v.sortJob){
      post({op:'cancelOrder',keep:!!v.sorted});v.sortJob=null;
    }
    if(v.sorted?.key===field.key){
      applyOrder(v,{...v.sorted,desc:wantedOrder.desc});return;
    }
    resumeOrder(v);
    if(!v.sortJob)toast('המיון יתחיל עם סיום הכנת הרשומות');
  };
  cell.onclick=choose;
  cell.onkeydown=e=>{
    if(e.key==='Enter'||e.key===' '){e.preventDefault();e.stopPropagation();choose()}
  };
}
function resumeOrder(v){
  if(!v.complete||!v.n||v.sortJob||wantedOrder?.tables!==dbs||wantedOrder.src!==v.src||v.sorted?.key===wantedOrder.key)return;
  if(v.src<0&&(peopleJob?.worker||peopleJob?.selecting))return;
  const f=v.allColumns.find(col=>col.key===wantedOrder.key);
  if(!f)return;
  const sources=sheetSources().map(s=>dbs[s]);
  if(sources.some(t=>t.count==null)){if(!counting)countRows(countScope());return}
  const slot=sources.every(t=>t.slot!=null)?sources[0].slot:null;
  const storage=JSON.stringify(['order',f.key,sources.map(t=>[t.label,t.fileSize])]);
  const job=v.sortJob={...wantedOrder,request:++requestSeq,slot,storage,scope:['order',f.key,sources.map(t=>t.label)],status:'מכין מיון לפי '+f.label+'…'};
  v.rebuild=true;schedulePaint(v);
  const start=files=>{
    if(sheet!==v||v.sortJob!==job)return;
    const kind=f.src?'source':f.mapped;
    const ids=dbs.map((t,s)=>homeFields.includes(kind)&&maps[s].address!=null?[maps[s].address,maps[s][kind]??null]:
      kind==='age'?ageColumns(maps[s]):kind==='person'?nameMapping(maps[s]):[f.idx?.get(s)]);
    post({op:'order',request:job.request,src:v.src,sources:selectedSources(),direct:v.direct,n:v.n,people:!!v.people,
      field:f.key,kind,ids,maps,files});
  };
  if(slot!=null||demo)start(orderFiles);
  else indexStorage(storage).then(f=>start(f?[f]:[]),()=>start([]));
}
function applyOrder(v,order){
  v.sorted=order;v.sortJob=null;v.seed=[];v.busy=0;v.failed=false;
  v.cache.clear();v.rebuild=true;v.pendingDetail=null;v.active=-1;
  setSheetTop(v,0);
}
function orderReply(d){
  const v=sheet,job=v?.sortJob;
  if(!job||job.request!==d.request)return;
  if(d.tag==='orderProgress'){
    job.status='מכין מיון · '+Math.floor(100*d.n/d.size)+'%';
    schedulePaint(v);return;
  }
  if(d.tag==='orderFailed'){
    wantedOrder=null;saveOrdering();v.sortJob=null;v.rebuild=true;schedulePaint(v);
    toast('המיון לא הושלם. אפשר לנסות שוב.');return;
  }
  job.fromSaved=d.fromSaved;
  if(d.file)savePositions(job,d.file,orderFiles).then(()=>{
    if(!job.persistent&&v===sheet)toast('המיון פעיל. לא ניתן לשמור אותו להפעלה הבאה.');
  });
  applyOrder(v,job);
}
