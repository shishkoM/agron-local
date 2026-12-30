// Keep original source indices in messages and favorite keys, even when only
// non-adjacent tables are visible. A single selection uses normal single-table mode.
let chosenSources=[];
function selectedSources(){return source===-2?chosenSources:undefined}
function useSources(ids){
  const selected=new Set(ids);
  chosenSources=dbs.flatMap((_,s)=>selected.has(s)?[s]:[]);
  if(!chosenSources.length)return;
  source=chosenSources.length===1?chosenSources[0]:chosenSources.length===dbs.length?-1:-2;
  wantedOrder=null;onlyFav=false;saveScope();
  discardSheet();listSources();setup();
}
function chooseSources(){
  pop('בחירת מאגרים להצגה');
  const current=new Set(sheetSources()),boxes=[];
  const toggle=btn('בחירת הכול','link',()=>setAll(true));
  const clear=btn('ניקוי הבחירה','link',()=>setAll(false));
  const line=el('div','row'),status=el('span');
  line.append(status,el('div','grow'),toggle,clear);
  const apply=btn('הצגת הנבחרים','primary',()=>{
    closePop();useSources(boxes.flatMap((box,s)=>box.checked?[s]:[]));
  });
  const list=el('div','sourceList');
  for(const [s,t] of dbs.entries()){
    const row=el('label','check'),box=el('input');
    box.type='checkbox';box.checked=current.has(s);box.onchange=update;
    boxes.push(box);
    const title=el('bdi',null,t.label);title.dir='auto';
    row.append(box,title,el('div','grow'));
    if(t.count!=null)row.append(el('small',null,num(t.count)));
    list.append(row);
  }
  function setAll(checked){for(const box of boxes)box.checked=checked;update()}
  function update(){
    const n=boxes.filter(b=>b.checked).length;
    status.textContent='נבחרו '+num(n)+' מתוך '+num(boxes.length);
    apply.disabled=clear.disabled=!n;toggle.disabled=n===boxes.length;
  }
  body.append(line,list);foot.append(apply,btn('ביטול','outlined',closePop));update();
}
$('chooseSources').onclick=chooseSources;

// Discover new files without reopening existing tables or moving pack offsets.
function updateFolderButton(){
  const button=btn('עדכון אינדקסים מהתיקייה','outlined',async()=>{
    button.disabled=true;
    try{
      const res=await fetch(localBase+'sources',{method:'POST',headers:{'X-Index':'agron-v10'}});
      if(!res.ok)throw Error();
      const entries=(await res.json())||[];
      if(!button.isConnected||!modal.open)return;
      const open=new Map(demo?[]:dbs.map(t=>[t.origin,t.slot]));
      const added=entries.filter(f=>!open.has(f.name)).map(f=>({...f,localBase}));
      const changed=entries.some(f=>open.get(f.name)!=null&&open.get(f.name)!==f.slot);
      if(!added.length){
        autoFailures.clear();queueAutomatic();
        toast(changed?'קובץ פתוח השתנה. פתחו מחדש את אגרון כדי לעדכן אותו.':'אין מאגרים חדשים בתיקייה. אינדקסים חסרים יושלמו ברקע.');
        return;
      }
      const note='נוספו '+num(added.length)+' קובצי מקור. עדכון האינדקס יושלם ברקע.';
      if(demo)load(added,note);else amend({op:'append',files:added,loadedNote:note});
    }catch{toast('לא ניתן לקרוא את תיקיית התוכנה.')}
    finally{button.disabled=false}
  },'plus');
  button.title='הוספת מאגרים חדשים מתיקיית התוכנה ושימוש חוזר באינדקסים הקיימים';
  return button;
}
