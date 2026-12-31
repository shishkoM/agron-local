// The scroll bar represents the full logical height. Only a small moving window
// has DOM rows. Using a bounded surface also works past browser element limits.
const sheetFrame=$('sheetFrame'),sheetBody=$('sheetBody'),sheetHead=$('sheetHead');
const savedWidths=new Map();
const windowSize=64,physicalLimit=8000000;
let requestSeq=0;
const clamp=(v,lo,hi)=>Math.max(lo,Math.min(hi,v));
function changeView(mode){
  const was=sheetMode;
  sheetMode=mode==='sheet';
  cardView=mode==='grid';
  savePrefs();
  if(sheetMode===was){if(!sheetMode)render();else sheetFrame.focus({preventScroll:true});return}
  discardSheet();
  $('run').lastChild.textContent=sheetMode?'סינון הטבלה':source===-2?'חיפוש במאגרים שנבחרו':source<0?'חיפוש בכל המאגרים':'חיפוש עד 200 תוצאות';
  $('deep').hidden=sheetMode||source<0;
  $('filters').classList.toggle('tableFilters',sheetMode);
  tabs();
  searchNow(false);
}
function expandSheet(on){
  $('results').classList.toggle('expandedSheet',on);
  document.body.classList.toggle('tableExpanded',on);
  const b=$('sheetExpand');
  b.title=on?'חזרה לגודל רגיל':'הגדלת הטבלה';
  b.setAttribute('aria-label',b.title);b.setAttribute('aria-pressed',String(on));
  b.replaceChildren(icon(on?'shrink':'expand'));
  if(sheet)sheetFrame.focus({preventScroll:true});
}
function discardSheet(){
  const old=sheet;
  if(!old)return;
  if(old.sortJob||old.sorted)post({op:'cancelOrder'});
  stopColumnCheck(old);sheet=null;
  if(old.raf)cancelAnimationFrame(old.raf);
  if(old.direct&&counting?.autoTable)stopCounting();
  if($('results').classList.contains('expandedSheet'))expandSheet(false);
  $('sheet').hidden=true;empty(sheetBody);empty(sheetHead);
  $('sheetRow').value='';$('sheetState').textContent='';
}
function startBrowsing(){
  if(sheet?.direct&&sheet.serial===serial&&sheet.src===source&&sheet.meta===dbs&&sheet.people===sheetPeople()&&!sheet.failed){
    sheet.jump=null;sheet.active=-1;setSheetTop(sheet,0);sheetFrame.scrollLeft=0;
    if(!sheet.complete&&!counting)resumeTableCount();
    return;
  }
  discardSheet();
  post({op:'cancel'});serial++;stopBusy();resetTiming();
  isDeep=true;index=0;rows=[];count=0;
  $('notice').hidden=true;$('pagination').hidden=true;empty($('output'));tabs();
  if(sourceCount()===0){
    $('counter').textContent='0';noRows('הטבלה ריקה','בחרו מקור נתונים אחר.');return;
  }
  createSheet(true);
  if(sourceCount()==null)resumeTableCount();
}
function resumeTableCount(){
  const prior=counting;
  countRows(countScope());
  if(counting&&prior!==counting)counting.autoTable=true;
  updateExtent();
}
function sheetSources(){return selectedSources()||(source<0?dbs.map((_,s)=>s):[source])}
function getSheetColumns(){return sheetFields(dbs,maps,source,sheetSources())}
function createSheet(direct){
  empty($('output'));$('pagination').hidden=true;$('sheet').hidden=false;
  $('sheet').classList.remove('emptySheet');
  sheetFrame.scrollTop=0;sheetFrame.scrollLeft=0;
  const v=sheet={direct,people:sheetPeople(),serial,src:source,meta:dbs,n:direct?0:count,allColumns:getSheetColumns(),columns:[],present:new Set(),cache:new Map(),
    seed:direct?[]:rows.slice(),active:-1,top:0,native:0,raf:0,logical:0,physical:0,
    busy:0,nodes:new Map(),jump:null,complete:!direct,axis:'',rebuild:true,failed:false};
  $('sheetSurface').setAttribute('aria-colcount','1');
  if(viewPrefs.expanded)expandSheet(true);
  measureSheet(v);
  updateExtent();
}
function updateExtent(){
  const v=sheet;
  if(!v||v.serial!==serial||v.src!==source||v.meta!==dbs)return;
  if(!v.direct){v.n=count;v.complete=!waiting}
  if(v.direct){
    let n=0,complete=true;
    for(const s of sheetSources()){
      const t=dbs[s];
      if(t.count==null){n+=Math.max(201,t.reached||0);complete=false;break}
      n+=t.count-(v.people?.removed[s]||0);
    }
    v.n=n;v.complete=complete;count=n;
    $('counter').textContent=(complete?'':'+')+num(n);
  }
  noteColumns(v,v.seed);
  resumeOrder(v);
  $('sheetResume').hidden=!v.direct||v.complete||!!counting;
  $('sheetSurface').setAttribute('aria-rowcount',v.complete?v.n+1:-1);
  if(v.jump!=null&&(v.complete||v.jump<v.n)){
    if(v.jump!==Infinity&&v.jump>=v.n)toast('המספר גדול מכמות הרשומות. מוצגת השורה האחרונה.');
    v.active=clamp(v.jump,0,v.n-1);v.jump=null;
    v.top=v.active*v.step;
  }
  syncHeight(v);
  schedulePaint(v);
}
function measureSheet(v){
  const size=parseFloat(getComputedStyle(sheetFrame).fontSize);
  const oldStep=v.step;
  v.step=Math.max(32,Math.round(size*2.23),Math.ceil(size*(1.26*(v.people?.lines||1)+.4)));
  if(oldStep)v.top=v.top/oldStep*v.step;
  v.head=Math.max(Math.round(size*2.23),40);
  v.pin=Math.max(90,Math.ceil(size*6.1));
  v.space=Math.max(v.step,sheetFrame.clientHeight-v.head);
  let width=v.pin;
  for(const f of v.columns){
    f.offset=width;
    f.width=savedWidths.get(f.key)||Math.round(size*(f.src?16:f.mapped==='age'?14:f.mapped==='person'?13:clamp(Math.max(7.6,f.label.length*.54+2.6),7.6,18)));
    width+=f.width;
  }
  if(width<sheetFrame.clientWidth&&v.columns.length){
    let left=sheetFrame.clientWidth-width;
    let flexible=v.columns.filter(f=>!savedWidths.has(f.key)).length;
    for(const f of v.columns){
      f.offset+=sheetFrame.clientWidth-width-left;
      if(savedWidths.has(f.key))continue;
      const extra=Math.floor(left/flexible--);
      f.width+=extra;left-=extra;
    }
    width=sheetFrame.clientWidth;
  }
  $('sheetSurface').style.width=width+'px';
  sheetHead.style.height=v.head+'px';
  v.rebuild=true;
  syncHeight(v);schedulePaint(v);
}
function syncHeight(v){
  const logicalHeight=v.n*v.step;
  const physicalHeight=Math.min(physicalLimit,logicalHeight);
  sheetBody.style.height=physicalHeight+'px';
  v.logical=Math.max(0,logicalHeight-v.space);
  v.physical=Math.max(0,physicalHeight-v.space);
  setSheetTop(v,v.top);
}
function setSheetTop(v,value){
  v.top=clamp(value,0,v.logical);
  const px=v.logical?Math.round(v.top/v.logical*v.physical):0;
  if(Math.abs(px-sheetFrame.scrollTop)>.5)sheetFrame.scrollTop=px;
  v.native=sheetFrame.scrollTop;
  schedulePaint(v);
}
function schedulePaint(v){
  if(!v||v!==sheet||v.raf)return;
  v.raf=requestAnimationFrame(()=>{v.raf=0;if(v===sheet&&v.serial===serial)paintSheet(v)});
}
function repaintSheet(){
  if(sheet){sheet.rebuild=true;schedulePaint(sheet)}
}
function visibleFields(v){
  const x=Math.abs(sheetFrame.scrollLeft),end=x+sheetFrame.clientWidth+350;
  let first=0,last=v.columns.length;
  if(last>12){
    while(first<last&&v.columns[first].offset+v.columns[first].width<x-280)first++;
    while(last>first&&v.columns[last-1].offset>end)last--;
  }
  const key=first+':'+last;
  if(v.axis!==key){v.axis=key;v.rebuild=true}
  v.firstCol=first;v.lastCol=last;
}
function tableCell(parent,f,i,value,heading){
  const c=el('div','stCell');
  c.style.insetInlineStart=f.offset+'px';c.style.width=f.width+'px';
  c.setAttribute('role',heading?'columnheader':'cell');
  c.setAttribute('aria-colindex',i+2);
  if(heading)value=[{text:value,title:f.raw!==value?value+' · '+f.raw:value}];
  if(value.length>1)c.classList.add('stacked');
  for(const {text,title} of value){
    const inner=el('bdi',null,text.length>320?text.slice(0,320)+'…':text);
    inner.dir='auto';inner.title=title;c.append(inner);
    if(value.length===1)c.title=title;
  }
  if(!i&&sheetFrame.clientWidth>620&&f.width<sheetFrame.clientWidth*.45)c.classList.add('anchorCell');
  if(heading){
    const grip=el('span','resizeColumn');
    grip.title='גרירה לשינוי רוחב · לחיצה כפולה לאיפוס';
    grip.onpointerdown=e=>resizeColumn(e,f);
    grip.ondblclick=()=>{savedWidths.delete(f.key);measureSheet(sheet);savePrefs()};
    sortable(c,f);
    c.draggable=true;
    c.ondragstart=e=>{e.dataTransfer.setData('text/plain',f.key);e.dataTransfer.effectAllowed='move'};
    c.ondragover=e=>{e.preventDefault();e.dataTransfer.dropEffect='move'};
    c.ondrop=e=>{
      e.preventDefault();const v=sheet,key=e.dataTransfer.getData('text/plain');
      if(!v||key===f.key||!v.columns.some(x=>x.key===key))return;
      const keys=v.columns.map(x=>x.key),from=keys.indexOf(key),to=keys.indexOf(f.key);
      if(from<0||to<0)return;keys.splice(from,1);keys.splice(to,0,key);
      viewPrefs.columnOrder=keys;savePrefs();refreshColumns(v);
    };
    grip.onclick=e=>e.stopPropagation();
    c.append(grip);
  }
  parent.append(c);return c;
}
function markName(cell,item){
  const marks=new Map();
  for(const {row,s} of item.members||[item]){
    const column=maps[s].gender??dbs[s].genderColumn;
    const letter=genderLetter(row[column]);
    if(!letter)continue;
    if(!marks.has(letter))marks.set(letter,[]);
    marks.get(letter).push(dbs[s].label);
  }
  if(!marks.size)return;
  cell.classList.add('markedName');
  const badge=el('small','nameMark');
  for(const [letter,sources] of marks){
    const mark=el('span',null,letter);
    const full=letter==='ז'?'זכר':'נקבה';
    mark.title=full+' · '+sources.join(', ');mark.setAttribute('aria-label',full);
    badge.append(mark);
  }
  cell.append(badge);
}
function sheetPin(parent,heading){
  const pin=el('div','stPin');
  pin.style.width=sheet.pin+'px';
  pin.setAttribute('role',heading?'columnheader':'rowheader');pin.setAttribute('aria-colindex','1');
  parent.append(pin);return pin;
}
function paintHeader(v){
  empty(sheetHead);
  const pin=sheetPin(sheetHead,true);
  pin.append(icon('star'),el('span',null,'שורה'));
  sortable(pin,null);
  for(let i=0;i<v.lastCol;i++){
    if(i&&i<v.firstCol)continue;
    const f=v.columns[i];tableCell(sheetHead,f,i,f.label,true);
  }
}
function rowNode(v,n,item){
  const line=el('div','stRow'+(n%2?' alt':''));
  line.dataset.row=String(n+1);line.setAttribute('aria-rowindex',n+2);
  line.setAttribute('role','row');line.style.height=v.step+'px';
  const pin=sheetPin(line,false);
  // Section labels belong to the main table, not a separate card view.
  if(linkState?.main&&linkState.sections){
    let start=0;
    for(const section of linkState.sections){
      if(section.count&&n===start&&section.kind!=='self'){
        const label=el('strong','familyTableSection',section.label||relNames[section.kind]||'קרובים');
        pin.append(label);line.classList.add('familySectionStart');break;
      }
      start+=section.count;
    }
  }
  if(item){
    const fav=favButton(item);fav.tabIndex=-1;
    pin.append(fav);
    for(let i=0;i<v.lastCol;i++){
      if(i&&i<v.firstCol)continue;
      const f=v.columns[i];
      const cell=tableCell(line,f,i,sheetValues(f,item),false);
      if(f.mapped==='person')markName(cell,item);
    }
    line.onclick=()=>sheetDetails(v,n);
  }else{
    line.classList.add('pendingRow');line.setAttribute('aria-busy','true');
  }
  const label=el('bdi',null,num(n+1));label.dir='ltr';pin.append(label);
  return line;
}
function sheetItem(v,n){
  return v.cache.get(n-n%windowSize)?.[n%windowSize]||v.seed[n];
}
function paintSheet(v){
  visibleFields(v);
  if(v.rebuild){
    v.nodes.clear();empty(sheetBody);paintHeader(v);v.rebuild=false;
  }
  const first=Math.floor(v.top/v.step),last=Math.min(v.n,Math.ceil((v.top+v.space)/v.step));
  const lo=Math.max(0,first-5),hi=Math.min(v.n,last+7);
  for(const [n,r] of v.nodes)if(n<lo||n>=hi){r.node.remove();v.nodes.delete(n)}
  let next=null;
  for(let n=hi-1;n>=lo;n--){
    const item=sheetItem(v,n);
    let r=v.nodes.get(n);
    if(!r||r.item!==item){
      r?.node.remove();
      const node=rowNode(v,n,item);
      sheetBody.insertBefore(node,next);
      r={node,item};v.nodes.set(n,r);
    }
    next=r.node;
    const pos=Math.round((n-first)*v.step-(v.top-first*v.step)+v.native);
    r.node.style.top=pos+'px';
    r.node.classList.toggle('selected',n===v.active);
  }
  const range=last===first+1?'שורה '+num(last):'שורות \u2066'+num(first+1)+'–'+num(last)+'\u2069';
  $('sheetRange').textContent=!v.n?(waiting?'מחפש…':'אין התאמות'):range+(v.complete?' מתוך '+num(v.n):'');
  $('sheetRow').placeholder=num(first+1);
  $('peopleState').hidden=!!linkState?.main||source>=0||!peopleJob?.worker;
  if(!$('peopleState').hidden)$('peopleState').textContent=peopleStatus()+'…';
  $('sheetState').textContent=v.sortJob?v.sortJob.status:v.failed?'שגיאה בקריאה':v.jump!=null?(v.direct?'ממתין לסיום הספירה…':'ממתין לתוצאות נוספות…'):
    !v.direct&&!v.complete?num(v.n)+' נמצאו עד כה':
    !v.complete?(counting?'בספירה · '+num(v.n)+' זמינות':'הספירה הופסקה'):
    v.n&&!sheetItem(v,first)?'טוען שורות…':'';
  if(v.pendingDetail!=null&&sheetItem(v,v.pendingDetail)){
    const n=v.pendingDetail;v.pendingDetail=null;
    if(modal.open)sheetDetails(v,n);
  }
  if(v.busy||v.failed)return;
  // Coalesce rapid thumb changes. One read at a time and a small prefetch margin.
  const needed=[v.pendingDetail,first];
  for(let n=first-first%windowSize+windowSize;n<last;n+=windowSize)needed.push(n);
  const down=first>=(v.lastFirst||0);v.lastFirst=first;
  needed.push(lo,hi-1,down?hi+32:lo-32,down?lo-8:hi+8);
  if(v.direct)needed.push(down?hi+windowSize:lo-windowSize);
  for(const n of needed){
    if(n==null||n<0||n>=v.n)continue;
    const start=n-n%windowSize;
    const cached=v.cache.get(start);
    if(!v.direct&&waiting&&!start&&first===0&&v.seed.length<20&&v.n>v.seed.length)continue;
    if(!v.direct&&!start&&v.seed.length>=Math.min(windowSize,v.n))continue;
    // Do not fetch 44 more scattered records while the initial result
    // already covers the viewport. Scroll and keyboard navigation still
    // request the next window immediately.
    if(!v.direct&&first===0&&v.pendingDetail==null&&last<=v.seed.length&&v.active<v.seed.length)continue;
    if(cached&&cached.length>=Math.min(windowSize,v.n-start))continue;
    v.busy=++requestSeq;v.expected=Math.min(windowSize,v.n-start);
    const skip=!start&& !v.direct?Math.min(v.expected,v.seed.length):0;
    v.skip=skip;
    post({op:'window',request:v.busy,serial:v.serial,start:start+skip,limit:v.expected-skip,src:source,sources:selectedSources(),direct:v.direct,link:linkState?.main?linkState.kind:null,people:!!v.people,order:v.sorted?.request,desc:v.sorted?.desc});
    break;
  }
}
function receiveWindow(d){
  const v=sheet;
  if(!v||d.request!==v.busy||d.serial!==v.serial)return;
  v.busy=0;
  if(d.tag==='error'||d.data.length+v.skip!==v.expected){
    v.failed=true;warning(d.text||'לא ניתן לקרוא את השורות. בדקו שהקובץ מחובר וזמין.');
  }else{
    noteColumns(v,d.data);
    v.cache.set(d.start-v.skip,v.skip?v.seed.slice(0,v.skip).concat(d.data):d.data);
    if(v.cache.size>Math.max(6,Math.ceil(v.space/v.step/windowSize)+4)){
      let far=-1,key=null;
      for(const k of v.cache.keys()){
        const distance=Math.abs(k-v.top/v.step);
        if(distance>far&&k!==d.start-v.skip){key=k;far=distance}
      }
      v.cache.delete(key);
    }
  }
  schedulePaint(v);
}
function sheetDetails(v,n){
  if(v!==sheet||n<0||n>=v.n)return;
  v.active=n;
  const top=n*v.step;
  if(top<v.top||top+v.step>v.top+v.space)setSheetTop(v,top);
  const item=sheetItem(v,n);
  if(item){v.pendingDetail=null;details(n,item,null,v)}
  else v.pendingDetail=n;
  schedulePaint(v);
}
modal.addEventListener('close',()=>{if(sheet&&!modal.open)sheet.pendingDetail=null});
function seekRow(n){
  const v=sheet;if(!v)return;
  if(!v.n&&v.complete)return;
  if(!v.complete&&n>=v.n){
    v.jump=n;
    if(v.direct&&!counting)resumeTableCount();
    schedulePaint(v);return;
  }
  v.jump=null;v.active=clamp(n,0,v.n-1);
  setSheetTop(v,v.active*v.step);
}
$('sheetJump').onsubmit=e=>{
  e.preventDefault();if(!sheet)return;
  const x=$('sheetRow').value.replace(/[\s,]/g,'');
  if(!/^\d+$/.test(x)||!Number.isSafeInteger(+x)||+x<1||sheet.complete&&+x>sheet.n){
    toast(sheet.complete?'בחרו שורה בין 1 ל־'+num(sheet.n):'הקלידו מספר שורה חיובי');return;
  }
  seekRow(Number(x)-1);$('sheetRow').value='';sheetFrame.focus({preventScroll:true});
};
$('sheetStart').onclick=()=>seekRow(0);
$('sheetEnd').onclick=()=>seekRow(Infinity);
$('sheetResume').onclick=resumeTableCount;
$('sheetExpand').onclick=()=>saveExpansion(!$('results').classList.contains('expandedSheet'));
sheetFrame.addEventListener('scroll',()=>{
  const v=sheet;if(!v)return;
  const physical=sheetFrame.scrollTop;
  if(Math.abs(physical-v.native)>.5){
    v.top=v.physical?clamp(physical/v.physical,0,1)*v.logical:0;
    v.native=physical;v.jump=null;
  }
  schedulePaint(v);
},{passive:true});
sheetFrame.addEventListener('wheel',e=>{
  const v=sheet;
  if(!v||v.logical<=v.physical||e.ctrlKey||e.shiftKey||!e.deltaY||Math.abs(e.deltaX)>Math.abs(e.deltaY))return;
  const dy=e.deltaY*(e.deltaMode===1?v.step:e.deltaMode===2?v.space:1);
  if(v.top<=0&&dy<0||v.top>=v.logical&&dy>0)return;
  e.preventDefault();v.jump=null;setSheetTop(v,v.top+dy);
},{passive:false});
sheetFrame.addEventListener('keydown',e=>{
  const v=sheet;if(!v||e.target!==sheetFrame||e.altKey||e.metaKey)return;
  if(e.key==='ArrowLeft'||e.key==='ArrowRight'){
    e.preventDefault();sheetFrame.scrollBy({left:(e.key==='ArrowLeft'?-1:1)*Math.max(120,Math.floor(sheetFrame.clientWidth/3))});return;
  }
  const first=Math.floor(v.top/v.step),last=Math.min(v.n-1,Math.floor((v.top+v.space)/v.step)-1);
  const active=v.active>=first&&v.active<=last?v.active:first;
  if(e.key==='Home')seekRow(0);
  else if(e.key==='End')seekRow(Infinity);
  else if(e.key==='Enter')sheetDetails(v,active);
  else if(e.key==='PageDown'||e.key==='PageUp')seekRow(first+Math.max(1,last-first)*(e.key==='PageUp'?-1:1));
  else if(e.key==='ArrowDown'||e.key==='ArrowUp'){
    v.jump=null;v.active=clamp(active+(e.key==='ArrowDown'?1:-1),0,v.n-1);
    const top=v.active*v.step;
    setSheetTop(v,clamp(v.top,top+v.step-v.space,top));
  }else return;
  e.preventDefault();
});
// Preserve finger travel on very large datasets even when the native track is scaled.
let finger=null;
sheetFrame.addEventListener('touchstart',e=>{
  const touch=e.touches[0];
  finger=e.touches.length===1&&sheet?.logical>sheet?.physical?{x:touch.clientX,y:touch.clientY,top:sheet.top,view:sheet}:null;
},{passive:true});
sheetFrame.addEventListener('touchmove',e=>{
  if(!finger||finger.view!==sheet||e.touches.length!==1||!e.cancelable)return;
  const touch=e.touches[0],dy=finger.y-touch.clientY;
  if(!finger.vertical){
    if(Math.abs(dy)<=Math.abs(finger.x-touch.clientX)||Math.abs(dy)<3)return;
    if(finger.top===0&&dy<0||finger.top===sheet.logical&&dy>0)return;
    finger.vertical=true;
  }
  e.preventDefault();sheet.jump=null;setSheetTop(sheet,finger.top+dy);
},{passive:false});
for(const event of ['touchend','touchcancel'])sheetFrame.addEventListener(event,()=>{finger=null},{passive:true});
new ResizeObserver(()=>{if(sheet)measureSheet(sheet)}).observe(sheetFrame);


// Keep the search controls in the same place when changing the visible columns.
function resizeColumn(e,f){
  if(e.button!==0||!sheet)return;
  e.preventDefault();
  const v=sheet,x=e.clientX,start=f.width;
  document.body.classList.add('sizing');
  let frame=0;
  const move=ev=>{
    if(v!==sheet)return;
    savedWidths.set(f.key,clamp(Math.round(start+x-ev.clientX),78,800));
    if(!frame)frame=requestAnimationFrame(()=>{frame=0;if(v===sheet)measureSheet(v)});
  };
  const stop=()=>{
    document.body.classList.remove('sizing');savePrefs();
    window.removeEventListener('pointermove',move);
    for(const event of ['blur','pointerup','pointercancel'])window.removeEventListener(event,stop);
  };
  window.addEventListener('pointermove',move);
  for(const event of ['blur','pointerup','pointercancel'])window.addEventListener(event,stop);
}
document.addEventListener('keydown',e=>{
  if(modal.open)return;
  if((e.ctrlKey||e.metaKey)&&e.code==='KeyF'){
    e.preventDefault();
    if(document.body.classList.contains('tableExpanded'))saveExpansion(false);
    $('q').focus();$('q').select();
  }
  if(e.key==='Escape'&&e.target===$('q')&&$('q').value){
    e.preventDefault();$('q').value='';searchNow();
  }
});
