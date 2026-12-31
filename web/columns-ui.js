// Remember choices across searches and source switches. Empty columns never
// override a user's preference for a later result that does contain data.
const columnChoices=new Map();
function chosenColumn(f){
  return columnChoices.get(f.key)??!f.internal;
}
function hideEmptyFilters(){
  const sources=sheetSources();
  for(const label of $('dynamic').children){
    const input=label.querySelector('input');
    if(!input)continue;
    const k=input.name;
    const ids=k==='age'?['born']:k==='person'?['person','first','last']:k==='house'?['house','min','max']:[k];
    label.hidden=!input.value&&!sources.some(s=>{
      const m=maps[s],a=dbs[s].accelerated;
      if(homeFields.includes(k)&&m.address!=null){
        if(sameHome(a?.home,m)&&a.homeFilled)return a.homeFilled[k]||k==='house'&&(m.min!=null||m.max!=null);
        if(a?.populated?.[m.address]!==false)return true;
      }
      return ids.some(id=>m[id]!=null&&a?.populated?.[m[id]]!==false);
    });
  }
  sizeSearchFields();
}
function refreshColumns(v){
  if(v!==sheet)return;
  const cols=v.allColumns.filter(f=>v.present.has(f.key)&&chosenColumn(f));
  const order=viewPrefs.columnOrder||[];
  const rank=f=>{const i=order.indexOf(f.key);return i<0?order.length:i};
  cols.sort((a,b)=>rank(a)-rank(b));
  if(v.columns.length===cols.length&&cols.every((f,i)=>f===v.columns[i]))return;
  v.columns=cols;
  $('sheetSurface').setAttribute('aria-colcount',cols.length+1);
  measureSheet(v);
}
function noteColumns(v,items){
  const before=v.present.size;
  for(const field of v.allColumns){
    if(v.present.has(field.key))continue;
    if(items.some(item=>sheetValues(field,item).length))
      v.present.add(field.key);
  }
  if(before!==v.present.size)refreshColumns(v);
  scheduleColumnCheck(v);
}
function stopColumnCheck(v){
  clearTimeout(v.checkTimer);
  v.columnWorker?.terminate();v.columnWorker=null;
}
function scheduleColumnCheck(v){
  if(v!==sheet||!v.complete||v.checkTimer||v.n<=(v.direct?windowSize:v.seed.length)||v.present.size===v.allColumns.length)return;
  // Let fast successive searches settle before probing unseen columns.
  v.checkTimer=setTimeout(()=>checkColumns(v),550);
}
function checkColumns(v){
  if(v!==sheet||v.serial!==serial||editing)return;
  const missing=v.allColumns.filter(f=>!v.present.has(f.key)&&!f.src);
  const sources=[];
  for(const s of sheetSources()){
    const t=dbs[s],fields=[],guarded=[];
    let age;
    const derived=[];
    for(const f of missing){
      if(homeFields.includes(f.mapped)&&maps[s].address!=null){
        const a=t.accelerated;
        if(sameHome(a?.home,maps[s])&&a.homeFilled){
          if(!a.homeFilled[f.mapped])continue;
          if(v.direct){v.present.add(f.key);continue}
        }
        derived.push(f.mapped);
        continue;
      }
      if(f.mapped==='age'){
        const {born,death}=maps[s];
        if(v.direct&&t.accelerated?.ageSource&&ageColumns(maps[s]).every((v,j)=>v===t.accelerated.ageSource[j])){
          v.present.add(f.key);continue;
        }
        if(born!=null&&t.accelerated?.populated?.[born]!==false)age={born,death};
        continue;
      }
      const i=f.idx.get(s);
      const ids=f.mapped==='person'?[i,maps[s].first,maps[s].last]:[i];
      for(const id of ids){
        if(id==null||t.emptyColumns?.has(id))continue;
        const populated=t.accelerated?.populated?.[id];
        if(populated===false)continue;
        const restricted=v.people&&residenceFields.includes(f.mapped)&&maps[s].address==null&&
          sheetSources().some(j=>maps[j].address!=null);
        if(restricted)guarded.push(id);
        if(!restricted&&v.direct&&populated&&t.accelerated.compact>=2)v.present.add(f.key);
        else fields.push([id,f.key]);
      }
    }
    if(fields.length||age||derived.length)sources.push({s,fields,guarded,age,derived,home:derived.length?maps[s]:null,id:t.fileId,label:t.label});
  }
  refreshColumns(v);
  if(!sources.length)return;
  let worker;
  const fail=()=>{
    if(v!==sheet||v.serial!==serial||worker&&worker!==v.columnWorker)return;
    stopColumnCheck(v);
    if(!v.columnRetry){
      v.columnRetry=true;
      v.checkTimer=setTimeout(()=>checkColumns(v),1100);
    }else v.columnFallback=true;
  };
  try{
    worker=v.columnWorker=makeWorker();
    worker.onerror=fail;
    worker.onmessage=({data:d})=>{
      if(sheet!==v||v.serial!==serial||worker!==v.columnWorker)return;
      if(d.tag==='error')return fail();
      if(d.tag==='filled'){
        for(const key of d.keys)v.present.add(key);
        if(v.direct&&d.empty)dbs[d.s].emptyColumns=new Set([...(dbs[d.s].emptyColumns||[]),...d.empty]);
        refreshColumns(v);
      }
      if(d.tag==='columnsDone')d.failed?fail():stopColumnCheck(v);
    };
    const channels=sources.map(()=>new MessageChannel());
    const ports=channels.map(c=>c.port1),seeds=channels.map(c=>c.port2);
    worker.postMessage({op:'checkColumns',sources,ports},ports);
    executor.postMessage({op:'columnSeeds',sources,ports:seeds,serial:v.serial,direct:v.direct},seeds);
  }catch{fail()}
}
$('sheetColumns').onclick=()=>{
  const v=sheet;if(!v)return;
  pop('עמודות בטבלה');
  const grid=el('div','columnChoices'),checks=[];
  body.append(el('p',null,'סמנו את העמודות שיוצגו. עמודות ריקות מוסתרות אוטומטית. הבחירה נשמרת גם להפעלה הבאה.'),grid);
  if(v.columnFallback)body.append(el('p','zipHint','בדיקת הרקע לא הושלמה. עמודות עם נתונים נוספים יופיעו בגלילה.'));
  for(const f of v.allColumns){
    if(!v.present.has(f.key))continue;
    const label=el('label'),check=el('input');check.type='checkbox';check.checked=chosenColumn(f);
    const title=el('span',null,f.internal?'ID · מזהה פנימי':f.label);
    label.title=f.raw;label.append(check,title);
    grid.append(label);checks.push([f,check]);
  }
  foot.append(btn('ברירת מחדל','link',()=>{for(const [f,c] of checks)c.checked=!f.internal}),
    btn('הצגת הכול','link',()=>{for(const [,c] of checks)c.checked=true}),el('div','grow'),
    btn('ביטול','outlined',closePop),btn('אישור','primary',()=>{
      for(const [f,c] of checks)columnChoices.set(f.key,c.checked);
      savePrefs();
      if(sheet)refreshColumns(sheet);
      closePop();
    },'check'));
};
