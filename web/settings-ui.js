// Save explicit choices only. Search inputs, result sets, selections of
// individual rows, filters and viewport positions never enter this object.
const viewKey='agron.view.v1';
const viewPrefs={sources:[],sort:null,expanded:false,records:new Map()};
const settingsHeaders={'X-Index':'agron-v10'};
let prefReady=false,prefWriting=false,prefPending=null,prefNotice=false;
const tableIdentity=t=>JSON.stringify([t.origin||'',t.label]);
function viewSnapshot(){
  const root=document.documentElement;
  return {
    version:1,relationsTable:!!viewPrefs.relationsTable,size:parseInt(root.style.fontSize)||14,
    dark:root.classList.contains('dark'),black:root.classList.contains('black'),
    mode:sheetMode?'sheet':cardView?'grid':'list',expanded:viewPrefs.expanded,
    widths:Object.fromEntries(savedWidths),columns:Object.fromEntries(columnChoices),columnOrder:viewPrefs.columnOrder||[],
    sources:viewPrefs.sources,sort:viewPrefs.sort,remember,
    records:portableMode&&remember?Object.fromEntries(viewPrefs.records):{}
  };
}
function preferenceWarning(detail=''){
  if(prefNotice)return;
  prefNotice=true;
  const reason=String(detail||'').trim().slice(0,220);
  toast(portableMode?`שמירת ההעדפות נכשלה${reason?': '+reason:'. בדקו את תיקיית Indexes.'}`:'שמירת ההעדפות אינה זמינה בדפדפן זה.');
}
// Coalesce slider changes while the previous file is being committed.
async function savePrefs(){
  if(!prefReady)return;
  prefPending=JSON.stringify(viewSnapshot());
  if(prefWriting)return;
  prefWriting=true;
  try{
    while(prefPending){
      const body=prefPending;prefPending=null;
      try{
        if(portableMode){
          const response=await fetch(localBase+'settings',{method:'POST',headers:settingsHeaders,
            body,keepalive:body.length<15000});
          if(!response.ok){const detail=(await response.text()).trim();throw Error(detail||`HTTP ${response.status}`)}
        }else localStorage.setItem(viewKey,body);
        prefNotice=false;
      }catch(error){preferenceWarning(error?.message)}
    }
  }finally{prefWriting=false}
}
function applyPrefs(p){
  if(!p||p.version!==1)return;
  theme(p.dark,p.size);
  document.documentElement.classList.toggle('black',!!p.black);
  sheetMode=!['grid','list'].includes(p.mode);
  cardView=p.mode==='grid';
  $('filters').classList.toggle('tableFilters',sheetMode);
  viewPrefs.expanded=!!p.expanded;
  viewPrefs.relationsTable=!!p.relationsTable;
  if(Array.isArray(p.columnOrder))viewPrefs.columnOrder=p.columnOrder.filter(k=>typeof k==='string');
  for(const [key,width] of Object.entries(p.widths||{}))
    if(Number.isInteger(width)&&width>=78&&width<=800)savedWidths.set(key,width);
  for(const [key,visible] of Object.entries(p.columns||{}))
    if(typeof visible==='boolean')columnChoices.set(key,visible);
  if(Array.isArray(p.sources))viewPrefs.sources=p.sources.filter(k=>typeof k==='string');
  if(typeof p.sort?.key==='string')viewPrefs.sort={key:p.sort.key,desc:!!p.sort.desc};
  if(portableMode){
    remember=!!p.remember;
    if(remember)viewPrefs.records=new Map(Object.entries(p.records||{}));
  }
}
async function loadViewPrefs(){
  if(portableMode)remember=true;
  try{
    if(portableMode){
      const r=await fetch(localBase+'settings',{headers:settingsHeaders,cache:'no-store'});
      if(!r.ok)throw Error();
      if(r.status!==204)applyPrefs(await r.json());
    }else applyPrefs(JSON.parse(localStorage.getItem(viewKey)));
  }catch{
    toast('ההעדפות אינן זמינות. התוכנה תיפתח עם הגדרות ברירת המחדל.');
  }finally{prefReady=true}
}
// An empty selection means all present and future sources. A missing
// source never transfers its selection to a different table at that slot.
function restoreViewScope(){
  chosenSources=[];wantedOrder=null;
  source=dbs.length>1?-1:0;
  if(demo)return;
  const wanted=new Set(viewPrefs.sources);
  if(wanted.size){
    chosenSources=dbs.flatMap((t,i)=>wanted.has(tableIdentity(t))?[i]:[]);
    if(!chosenSources.length)return;
    source=chosenSources.length===1?chosenSources[0]:chosenSources.length===dbs.length?-1:-2;
  }
  if(viewPrefs.sort&&getSheetColumns().some(f=>f.key===viewPrefs.sort.key))
    wantedOrder={tables:dbs,src:source,...viewPrefs.sort};
}
function saveScope(){
  if(demo)return;
  viewPrefs.sources=source===-1?[]:sheetSources().map(i=>tableIdentity(dbs[i]));
  viewPrefs.sort=null;
  savePrefs();
}
function saveOrdering(){
  if(demo)return;
  viewPrefs.sort=wantedOrder?{key:wantedOrder.key,desc:!!wantedOrder.desc}:null;
  savePrefs();
}
function saveExpansion(on){
  viewPrefs.expanded=on;
  expandSheet(on);
  savePrefs();
}
