const $=id=>document.getElementById(id);
let sheetMode=true,sheet=null;
const icons={
 bolt:'M13 2L3 14h8l-1 8 11-12h-9l1-8z',
 table:'M3 4h18v16H3zM3 9h18M3 14.5h18M9 9v11m6-11v11',
 toTop:'M5 4h14M12 8v12m-5-7 5-5 5 5',
 toEnd:'M5 20h14M12 16V4m-5 7 5 5 5-5',
 expand:'M4 10V4h6m4 0h6v6m0 4v6h-6m-4 0H4v-6',
 shrink:'M10 4v6H4m16 0h-6V4m0 16v-6h6M4 14h6v6',
 people:'M15 21v-2a5 5 0 0 0-5-5H7a5 5 0 0 0-5 5v2M12.5 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0M17 3.4a4 4 0 0 1 0 7.3M17.5 14a5 5 0 0 1 4.5 5v2',
 upload:'M12 16V3m-5 5 5-5 5 5M4 14v5a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5',
 settings:'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18M12 3v18M15 5v14m3-11v8',
 help:'M21.5 12a9.5 9.5 0 1 1-19 0 9.5 9.5 0 0 1 19 0M9.3 9a2.8 2.8 0 1 1 4.6 2.1c-1 .8-1.9 1-1.9 2.6m0 3h.01',
 search:'M18.5 10.6a7.8 7.8 0 1 1-15.6 0 7.8 7.8 0 0 1 15.6 0M16.4 16.4l5 5',
 shield:'M12 2 4 5v6c0 5 3 8 8 11 5-3 8-6 8-11V5zM8.8 11.6l2.2 2.2 4.4-4.6',
 lock:'M7 10V7a5 5 0 1 1 10 0v3M5 10h14v11H5zM12 14v3',
 db:'M20 6c0 4.5-16 4.5-16 0s16-4.5 16 0Zm0 0v12c0 4.5-16 4.5-16 0V6m0 6c0 4.5 16 4.5 16 0',
 columns:'M4 4h16v16H4zM4 9h16m-10 0v11',
 sliders:'M3 5h3m4 0h11M3 12h11m4 0h3M3 19h5m4 0h9M6 5a2 2 0 1 0 4 0 2 2 0 1 0-4 0m8 7a2 2 0 1 0 4 0 2 2 0 0 0-4 0m-6 7a2 2 0 1 0 4 0 2 2 0 0 0-4 0',
 reset:'M4 10a8.1 8.1 0 1 1 1.9 8.1M4 4v6h6',
 layers:'m12 3 10 5-10 5L2 8l10-5ZM2 12l10 5 10-5M2 16l10 5 10-5',
 plus:'M5 12h14M12 5v14',close:'M6 6l12 12M6 18 18 6',
 left:'m15 5-7 7 7 7',right:'m9 5 7 7-7 7',
 list:'M3 5h2M3 12h2M3 19h2M9 5h12M9 12h12M9 19h12',
 grid:'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
 star:'m12 2 3.1 6.4 7 1-5 5 1.1 7-6.2-3.3-6.3 3.3 1.2-7-5-5 7-1z',
 copy:'M9 9h12v12H9zM5 15H3V3h12v2',
 pin:'M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 0 1 16 0M15 10a3 3 0 1 0-6 0 3 3 0 1 0 6 0',
 download:'M12 3v12m-5-5 5 5 5-5M4 15v6h16v-6',check:'m4 12 5 5L20 6'
};
function icon(name){
  const ns='http://www.w3.org/2000/svg',svg=document.createElementNS(ns,'svg'),p=document.createElementNS(ns,'path');
  svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('class','ic');svg.setAttribute('aria-hidden','true');
  for(const [k,v] of Object.entries({d:icons[name],fill:'none',stroke:'currentColor','stroke-width':'1.85','stroke-linecap':'round','stroke-linejoin':'round'}))p.setAttribute(k,v);
  svg.append(p);return svg;
}
document.querySelectorAll('[data-i]').forEach(el=>el.prepend(icon(el.dataset.i)));
const el=(tag,c,t)=>{let a=document.createElement(tag);if(c)a.className=c;if(t!=null)a.textContent=t;return a};
function btn(t,cls,fn,ic,aria){
  const b=el('button',cls,t);b.type='button';if(ic)b.prepend(icon(ic));if(aria){b.setAttribute('aria-label',aria);b.title=aria}b.onclick=fn;return b;
}
const num=n=>n.toLocaleString('en-US');
const empty=x=>x.replaceChildren();
function select(items,v,label){
  const sel=el('select');
  for(const [id,t] of items)sel.add(new Option(t,id));sel.value=v;if(label)sel.setAttribute('aria-label',label);
  return sel;
}
const modal=$('modal'),body=$('mbody'),foot=$('mfoot');
function pop(title){
  $('mtitle').textContent=title;empty(body);empty(foot);body.scrollTop=0;
  if(!modal.open)modal.showModal();
}
function closePop(){modal.close()}
$('mclose').onclick=closePop;
modal.onclick=e=>{if(e.target===modal&&!editing&&!transfer&&!indexJob){const r=modal.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom){abandon();closePop()}}};
let toastId;
function toast(msg){
  const t=$('toast');(modal.open?modal:document.body).append(t);t.textContent=msg;t.hidden=false;clearTimeout(toastId);toastId=setTimeout(()=>t.hidden=true,msg.length>38?5200:2300);
}
let updateCheck=null,pendingUpdateInfo=null;
function showUpdatePrompt(){
  if(!pendingUpdateInfo||modal.open)return;
  const info=pendingUpdateInfo;pendingUpdateInfo=null;
  pop('עדכון זמין');
  body.append(el('p',null,'נמצאה גרסה חדשה של אגרון מקומי: '+info.version+'. אפשר לעדכן עכשיו או להמשיך לעבוד ולעדכן מאוחר יותר.'));
  body.append(el('p','zipHint','העדכון מחליף רק את קובץ ההפעלה. קובצי המאגרים, תיקיית Indexes וההעדפות נשארים במקומם.'));
  const install=btn('עדכון עכשיו','primary',async()=>{
    install.disabled=true;later.disabled=true;
    body.append(el('p','updateStatus','מוריד את העדכון ובודק את תקינותו…'));
    try{
      const response=await fetch(new URL('update',location.href),{method:'POST',headers:{'X-Index':'agron-v10'},cache:'no-store'});
      if(!response.ok)throw new Error('update');
      const result=await response.json();
      if(!result.restart)throw new Error('update');
      const status=body.querySelector('.updateStatus');
      if(status)status.textContent='העדכון אומת. התוכנה נסגרת ותיפתח מחדש עם הגרסה החדשה.';
    }catch{
      const status=body.querySelector('.updateStatus');
      if(status)status.textContent='העדכון לא הושלם. לא הוחלף קובץ ההפעלה; אפשר לנסות שוב מאוחר יותר.';
      install.disabled=false;later.disabled=false;
    }
  },'download');
  const later=btn('אחר כך','outlined',closePop);
  foot.append(install,later);
}
modal.addEventListener('close',()=>{if(pendingUpdateInfo)showUpdatePrompt()});
async function checkForUpdates(manual=false){
  if(updateCheck){
    const result=await updateCheck;
    if(manual&&!result.available)toast(result.error?'בדיקת העדכונים לא הצליחה. בדקו את החיבור לאינטרנט.':'לא נמצאה גרסה חדשה.');
    return result;
  }
  updateCheck=(async()=>{
    try{
      const response=await fetch(new URL('update',location.href),{headers:{'X-Index':'agron-v10'},cache:'no-store',signal:AbortSignal.timeout(10000)});
      if(!response.ok)throw new Error('check');
      const result=await response.json();
      return result.available?{available:true,version:String(result.version||'') ,error:false}:{available:false,error:false};
    }catch{return {available:false,error:true}}
  })();
  const result=await updateCheck;updateCheck=null;
  if(result.available){pendingUpdateInfo=result;if(!modal.open)showUpdatePrompt()}
  else if(manual)toast(result.error?'בדיקת העדכונים לא הצליחה. בדקו את החיבור לאינטרנט.':'לא נמצאה גרסה חדשה.');
  return result;
}
function sample(){
  const head=['first_name','last_name','city','street','house_number','מספר קלפי','מקום הצבעה','כתובת הקלפי','נגישות','birth_date','email','notes','record_id','parent1_id','parent2_id','spouse_id','children'];
  const names=['אורי לוין','דוד מזרחי','יעקב כהן','משה ברק','אריאל אדרי','אברהם גולן','יוסף לביא','רפאל דגן','יונתן שרון','מאיר צור','חיים לוי','נתן שרעבי','הלל אלון','שלמה גבאי','אליהו כהן','יואל אלדר','אהרן לוין','שלמה ברק','שמעון בן דוד','דניאל ארז','ישראל דהן','איתן לוי','נחום גפן','מרדכי אילן'];
  const towns=[['נווה הדס','הגפן','12','בית הרימון','דרך הנחל 3'],['גבעת אשל','התמר','8','מרכז אופק','הארז 17'],['נאות אביב','הדקל','31','אולם שקד','הגבעה 4'],['נווה הדס','הרקפת','14','ספריית אור','החרוב 11'],['רמת הדרים','הברוש','5','בית הגפן','האורן 28'],['גבעת אשל','הזית','18','מרכז הדס','הכרם 6']];
  names[2]='טל כהן';names[6]='יוסף לוין';names[7]='שחר לוין';names[8]='דניאל לוין';names[9]='מנחם לוין';
  const demoLinks={0:['P07','P08','P03','P09, P10'],2:['','','P01','P09, P10'],6:['','','','P01, P16'],7:['','','','P01, P16'],8:['P01','P03','',''],9:['P01','P03','',''],15:['P07','P08','','']};
  return [head,...names.map((name,i)=>{const [a,...rest]=name.split(' '),[city,street,box,place,dest]=towns[[6,7,8,9].includes(i)?0:i%towns.length];return [a,rest.join(' '),city,street,String([6,7,8,9].includes(i)?2:2+i),box,place,dest,i%3?'כן':'לא צוין',({6:1950,7:1954,8:2001,9:2003}[i]||1980+i%20)+'-'+String(i%12+1).padStart(2,'0')+'-'+String(i+1).padStart(2,'0'),'demo'+(i+1)+'@example.org','רשומה בדויה להדגמה בלבד','P'+String(i+1).padStart(2,'0'),...(demoLinks[i]||['','','',''])]})];
}
const prefKey='agron.saved.v2.';
let remember=false;
try{remember=localStorage.getItem(prefKey+'enabled')==='yes'}catch{}
function restorePrefs(s){
  if(!remember||demo||!dbs[s]?.signature)return;
  try{
    const read=key=>portableMode?viewPrefs.records.get(key):JSON.parse(localStorage.getItem(prefKey+key));
    let saved=read(dbs[s].signature);
    if(!saved&&dbs[s].previousSignature){
      const old=read(dbs[s].previousSignature);
      if(Array.isArray(old?.stars))saved={...old,stars:old.stars.filter(i=>i>0).map(i=>i-1)};
    }
    if(!saved||!Array.isArray(saved.stars))return;
    const m={};
    for(const [field,i] of Object.entries(saved.map||{})){
      if(Object.hasOwn(fields,field)&&Number.isInteger(i)&&i>=0&&i<dbs[s].cols.length)m[field]=i;
    }
    if(saved.map){
      for(const k of ['apartment','postalCode','entrance']){
        const col=maps[s][k];
        if(m[k]==null&&col!=null&&!Object.values(m).includes(col))m[k]=col;
      }
      maps[s]=m;
    }
    for(const i of saved.stars)if(Number.isSafeInteger(i)&&i>=0&&(dbs[s].count==null||i<dbs[s].count))favorites.add(s+':'+i);
  }catch{}
}
function storePrefs(s){
  if(!remember||demo||!dbs[s]?.signature)return;
  const stars=[...favorites].filter(k=>k.startsWith(s+':')).map(k=>+k.split(':')[1]);
  if(portableMode){
    viewPrefs.records.set(dbs[s].signature,{stars,map:maps[s]});
    savePrefs();return;
  }
  try{localStorage.setItem(prefKey+dbs[s].signature,JSON.stringify({stars,map:maps[s],quick:true}))}
  catch{toast('היישום לא הצליח לשמור את ההעדפות.')}
}
function rememberBox(){
  const wrap=el('div','remember'),label=el('label','check'),check=el('input');
  check.type='checkbox';check.checked=remember;check.id='remember';
  label.append(check,portableMode?'זכירת מועדפים ושיוך עמודות בתיקיית התוכנה':'זכירת מועדפים ושיוך עמודות במכשיר זה');
  wrap.append(label,el('small',null,'נשמרים סימוני שורות ושיוך עמודות, ללא תוכן הרשומות. יש לפתוח שוב את אותו קובץ. כיבוי האפשרות מוחק את הסימונים השמורים מכל המקורות.'));
  check.onchange=()=>{
    if(portableMode){
      remember=check.checked;
      if(remember)dbs.forEach((_,i)=>storePrefs(i));
      else viewPrefs.records.clear();
      savePrefs();return;
    }
    try{
      if(check.checked){
        localStorage.setItem(prefKey+'enabled','yes');remember=true;
        dbs.forEach((_,i)=>storePrefs(i));
      }else{
        const keys=[];
        for(let i=0;i<localStorage.length;i++){
          const key=localStorage.key(i);if(key&&key.startsWith(prefKey))keys.push(key);
        }
        keys.forEach(k=>localStorage.removeItem(k));remember=false;
      }
    }catch{check.checked=remember;toast('אחסון מקומי אינו זמין במחשב הזה.')}
  };
  return wrap;
}
function anotherSource(item){
  const m=maps[item.s],available=[];
  const canSearch=(map,k)=>map[k]!=null||map.address!=null&&homeFields.includes(k);
  const fieldValue=k=>homeFields.includes(k)?itemHome(item,m)[k]:value(item.row,m,k);
  for(const k of ['number','person','email','phone','booth',...homeFields]){
    const v=fieldValue(k);
    if(!v)continue;
    if(maps.some((a,s)=>s!==item.s&&canSearch(a,k)))available.push([k,fields[k][0]+' · '+v]);
  }
  if(!available.length)return;
  const wrap=el('details','otherTable'),summary=el('summary',null,'חיפוש ערך בטבלה אחרת');
  const col=select(available,available[0][0],'שדה להשוואה');
  const tables=el('select');tables.setAttribute('aria-label','טבלת יעד');
  col.onchange=()=>{
    empty(tables);
    maps.forEach((map,s)=>{if(s!==item.s&&canSearch(map,col.value))tables.add(new Option(dbs[s].label,s))});
  };
  col.onchange();
  const go=btn('חיפוש מדויק','outlined',()=>{
    const key=col.value,q=fieldValue(key),target=Number(tables.value);
    if(!q||!dbs[target]||!canSearch(maps[target],key))return;
    closePop();source=target;$('source').value=String(source);onlyFav=false;
    setup();
    const inp=$('dynamic').querySelector('[name="'+key+'"]');
    if(inp)inp.value=q;
    else{
      addCustom(maps[target][key]);
      const w=$('custom').lastChild;w.querySelector('input').value=q;
      w.querySelectorAll('select')[1].value='equal';
    }
    $('exact').checked=true;
    if(inp)inp.scrollIntoView({block:'nearest',inline:'nearest'});
    else{$('filters').classList.add('show');$('mobileFilters').setAttribute('aria-expanded','true')}
    searchNow(true);
    $('files').scrollIntoView({block:'start'});
  },'search');
  wrap.append(summary,col,tables,go);body.append(wrap);
}

let executor,pending,url,dbs=[],maps=[],source=0,serial=0,index=0,pageSize=10,rows=[],count=0,demo=true,favorites=new Set(),onlyFav=false,cardView=false,isDeep=false,delay,waiting=false;
const post=msg=>executor?.postMessage(msg);
let standby=null;
function makeWorker(){
  if(standby){const w=standby;standby=null;return w}
  if(!url)url=URL.createObjectURL(new Blob([$('worker').textContent],{type:'text/javascript'}));
  return new Worker(url);
}
function warning(msg){
  const a=$('warning');empty(a);a.hidden=!msg;
  if(msg){a.append(el('span',null,msg),' ',btn('סגירה','link',()=>warning('')))}
}
function abandon(){
  if(pending){pending.terminate();pending=null}
}
modal.addEventListener('cancel',abandon);
$('mclose').addEventListener('click',abandon);
let editing=null;
function primeReader(){
  if(!demo||standby||editing||pending||transfer)return;
  const w=standby=makeWorker();
  w.onerror=()=>{if(standby===w){standby=null;w.terminate()}};
  w.postMessage({op:'warm'});
}
function listSources(){
  const sel=$('source');empty(sel);
  dbs.forEach((it,i)=>sel.add(new Option(it.label+(it.count==null?'':(' ('+num(it.count)+')')),i)));
  if(dbs.length>1)sel.add(new Option('כל המאגרים · '+num(dbs.length)+' טבלאות',-1),0);
  $('chooseSources').hidden=dbs.length<2;
  if(dbs.length>1)sel.add(new Option('בחירת כמה מאגרים…','choose'),1);
  if(source===-2)sel.add(new Option('נבחרו '+num(chosenSources.length)+' מתוך '+num(dbs.length),-2),0);
  sel.value=String(source);
}
function amend(msg){
  if(editing)return;
  stopPeople();stopCounting();clearTimeout(delay);serial++;editing=msg;
  warning('');pop(msg.op==='append'?'הוספת קבצים':'סגירת הטבלה');
  $('mclose').hidden=true;
  const info=el('div','row');info.append(el('div','spinner'),el('span',null,'מעדכן את רשימת המקורות…'));body.append(info);
  post(msg);
}
modal.addEventListener('cancel',e=>{if(editing)e.preventDefault()});
function doneAmend(){
  editing=null;$('mclose').hidden=false;closePop();queueAutomatic();
}
function amendResult(d){
  const msg=editing;
  if(d.tag==='progress'){body.firstElementChild.lastChild.textContent='קורא את '+d.name+'…';return}
  if(d.tag==='error'){doneAmend();preparePeople();warning(d.text);searchNow();return}
  if(d.tag!=='complete')return;
  doneAmend();
  const prev=dbs.length;
  if(msg.op==='remove'){
    const removed=msg.removeList||[msg.src];
    maps=maps.filter((_,i)=>!removed.includes(i));
    const f=new Set();
    for(const k of favorites){
      const [s,i]=k.split(':').map(Number);
      if(!removed.includes(s))f.add((s-removed.filter(n=>n<s).length)+':'+i);
    }
    favorites=f;

  }else{
    if(d.items.length<=prev){preparePeople();warning(d.warnings.join(' • ')||'לא נמצאו נתונים חדשים.');searchNow();return}
    for(const table of d.items.slice(prev))maps.push(infer(table.cols));
  }
  dbs=d.items;onlyFav=false;
  if(msg.op==='append')for(let i=prev;i<dbs.length;i++)restorePrefs(i);
  restoreViewScope();
  if(msg.op==='remove'&&!demo&&dbs.length){
    viewPrefs.sources=sheetSources().map(i=>tableIdentity(dbs[i]));
    savePrefs();
  }
  listSources();setup();restorePrevious();window.scrollTo(0,0);
  if(d.warnings.length)warning(d.warnings.slice(0,5).join(' • '));
  if(msg.loadedNote)toast(msg.loadedNote);
  else if(!d.warnings.length)toast(msg.op==='remove'?'הטבלה נסגרה':'הנתונים נוספו');
}
function load(files,loadedNote='',prepared=null){
  const isDemo=!files;
  if(files&&!files.length)return;
  abandon();clearTimeout(delay);warning('');
  const current=prepared||makeWorker();pending=current;
  if(!isDemo){
    pop('טעינת קבצים');
    const info=el('div','row');info.append(el('div','spinner'),el('span',null,'קורא את הנתונים במכשיר…'));body.append(info);
    foot.append(btn('ביטול','outlined',()=>{abandon();closePop()}));
  }
  function fail(text){
    if(current!==pending)return;
    abandon();if(modal.open)closePop();warning(text);
  }
  current.onerror=()=>fail('לא ניתן לטעון את הנתונים. פתחו מחדש את התוכנה ובחרו קובץ נתמך.');
  current.onmessage=({data:d})=>{
    if(current!==pending)return;
    if(d.tag==='progress'){body.firstElementChild.lastChild.textContent='קורא את '+d.name+'…';return}
    if(d.tag==='error')return fail(d.text);
    if(d.tag!=='complete')return;
    if(!d.items.length)return fail(d.warnings.slice(0,5).join(' • ')||'לא נמצאו רשומות לקריאה בקובץ הזה.');
    stopAutomatic(true);stopCounting();pending=null;executor?.terminate();executor=current;dbs=d.items;demo=isDemo;source=0;
    if(modal.open)closePop();
    executor.onmessage=received;
    executor.onerror=()=>{if(indexJob)indexFail(indexJob,'העיבוד נעצר. נסו לבנות אינדקס בלי מספרים או סגרו כרטיסיות אחרות.');if(editing)doneAmend();stopBusy();warning('העיבוד הופסק. ניתן לטעון מחדש את הקובץ או לנסות קובץ קטן יותר.')};
    maps=dbs.map(d=>infer(d.cols));favorites.clear();onlyFav=false;dbs.forEach((_,i)=>restorePrefs(i));
    $('hero').hidden=!demo;$('files').hidden=demo;
    restoreViewScope();
    listSources();
    if(d.warnings.length)warning('חלק מהנתונים לא נטענו. '+d.warnings.slice(0,5).join(' • ')+(d.warnings.length>5?' ועוד '+(d.warnings.length-5):''));
    setup();restorePrevious();window.scrollTo(0,0);
    if(demo)setTimeout(primeReader,0);
    if(!modal.open&&!document.body.classList.contains('tableExpanded'))$('q').focus({preventScroll:true});
    if(loadedNote)toast(loadedNote);
    else if(!demo&&dbs.some(t=>t.count==null))toast('המאגר פתוח לחיפוש');

  };
  current.postMessage(isDemo?{op:'demo',data:sample()}:{op:'open',files});
}
function askLoad(files){
  if(!files.length)return;
  if(files.length===1&&/\.agidx$/i.test(files[0].name)){
    if(demo){warning('בחרו יחד את קובץ הנתונים ואת קובץ האינדקס שלו.');return}
    useIndex(files[0]);return;
  }
  if(demo)return prepareFiles(files);
  pop('החלפת הקבצים או הוספה');
  body.append(el('p',null,'אפשר להוסיף את הקבצים לרשימה הפתוחה, או להחליף את כל המקורות הפתוחים. הקבצים המקוריים יישארו ללא שינוי.'));
  foot.append(btn('הוספה לרשימה','primary',()=>prepareFiles(files,true),'plus'),btn('החלפת הכול','outlined',()=>prepareFiles(files)),btn('ביטול','outlined',closePop));
}
$('open').onclick=()=>$('pick').click();
$('pick').onchange=e=>{const files=Array.from(e.target.files);e.target.value='';askLoad(files)};
$('source').onchange=e=>{
  const key=e.target.value;
  if(key==='choose'){e.target.value=String(source);chooseSources();return}
  if(key==='-2')return;
  useSources(key==='-1'?dbs.map((_,s)=>s):[Number(key)]);
};
$('remove').onclick=()=>{
  pop('סגירת הקבצים');body.append(el('p',null,'הטבלאות ייסגרו ותוצג רשימת הדוגמה. הקבצים במכשיר יישארו ללא שינוי.'));
  if(dbs.length>1&&source>=0){body.lastChild.textContent='אפשר לסגור רק את הטבלה הנוכחית או את כל הטבלאות. קובצי המקור יישארו ללא שינוי.';foot.append(btn('סגירת הטבלה','outlined',()=>amend({op:'remove',src:source})))}
  foot.append(btn('סגירה וחזרה לדוגמה','primary',()=>{closePop();load()}),btn('ביטול','outlined',closePop));
};
let drag=0;
document.addEventListener('dragenter',e=>{if(e.dataTransfer.types.includes('Files')&&!modal.open){e.preventDefault();drag++;$('drop').hidden=false}});
document.addEventListener('dragover',e=>e.preventDefault());
document.addEventListener('dragleave',()=>{if(--drag<=0){drag=0;$('drop').hidden=true}});
document.addEventListener('drop',e=>{e.preventDefault();$('drop').hidden=true;drag=0;if(!modal.open)askLoad(Array.from(e.dataTransfer.files))});
// A missing total means the bounded preview found more than 200 records.
let counting=null,restoreTimer=0;
function sourceCount(){
  if(source>=0)return dbs[source]?.count??null;
  const items=sheetSources().map(s=>dbs[s]);
  return items.some(t=>t.count==null)?null:items.reduce((sum,t)=>sum+t.count,0);
}
function countScope(){
  return sheetSources().filter(s=>dbs[s].count==null);
}
function showSize(){
  const n=sourceCount(),amount=$('srcCount'),action=$('totalRows');
  amount.hidden=n==null;
  amount.textContent=n==null?'':n===1?'רשומה אחת':num(n)+(source<0?' רשומות מקור':' רשומות');
  action.hidden=n!=null&&!counting;
  action.textContent=counting?'ביטול ספירה':'ספירת רשומות';
  action.classList.toggle('running',!!counting);
  if(sheet?.direct)updateExtent();
  else if(sheet)resumeOrder(sheet);
  action.title=counting?'סופר רשומות ברקע. לחיצה תבטל את הספירה.':'ספירת כל השורות בלי לשנות את מסנני החיפוש';
}
function stopCounting(){
  clearTimeout(restoreTimer);
  if(!counting)return;
  counting.worker.terminate();counting=null;showSize();
}
function learnTotal(d){
  const t=dbs[d.s];
  if(!t||t.fileId!==d.fileId||t.label!==d.label)return;
  t.count=d.count;t.countFile=null;
  listSources();showSize();
  // Earlier versions included the total in the key for saved stars and field choices.
  if(portableMode||!remember||!d.previous||!t.signature)return;
  try{
    const old=localStorage.getItem(prefKey+d.previous);
    if(!old||localStorage.getItem(prefKey+t.signature))return;
    localStorage.setItem(prefKey+t.signature,old);restorePrefs(d.s);storePrefs(d.s);
    tabs();
    if((source===d.s||source<0)&&!editing&&!waiting&&!modal.open){
      const inUse=onlyFav||isDeep||$('custom').children.length||Array.from($('searchForm').querySelectorAll('input:not([type=checkbox])')).some(x=>x.value);
      if(!inUse)setup();else render();
    }
  }catch{}
}
function countRows(indices,expand=false){
  if(!indices.length)return;
  if(counting&&indices.join(',')===counting.key){
    if(expand)counting.expandAt=serial;
    return;
  }
  stopCounting();
  const worker=makeWorker();
  const job=counting={worker,key:indices.join(','),expandAt:expand?serial:null};
  showSize();
  const fail=msg=>{
    if(job!==counting)return;
    stopCounting();warning(msg);
  };
  worker.onerror=()=>fail('לא ניתן לספור את הרשומות. ודאו שהקובץ עדיין זמין.');
  worker.onmessage=({data:d})=>{
    if(job!==counting)return;
    if(d.tag==='error')return fail(d.text);
    if(d.tag==='anchors'){
      const t=dbs[d.index];
      if(t&&t.count==null){
        t.reached=Math.max(t.reached||0,d.total);
        post({op:'anchors',index:d.index,points:d.points});
        if(sheet?.direct)updateExtent();
      }
    }
    if(d.tag==='counted'){
      const t=dbs[d.index];
      if(t&&t.count==null){
        t.count=d.count;t.countFile=null;
        post({op:'learn',s:d.index,count:d.count});
        listSources();showSize();
      }
    }
    if(d.tag==='countDone'){
      stopCounting();
      if(job.expandAt===serial&&sourceCount()!=null&&!editing)searchNow(true);
    }
  };
  worker.postMessage({op:'count',items:indices.map(index=>({index,tableName:dbs[index].tableName,from:dbs[index].from,file:dbs[index].countFile,key:dbs[index].keySQL}))});
}
function restorePrevious(){
  if(portableMode||!remember||demo)return;
  try{
    if(!Object.keys(localStorage).some(k=>k.startsWith(prefKey)&&k!==prefKey+'enabled'&&!JSON.parse(localStorage.getItem(k))?.quick))return;
    const indices=dbs.flatMap((t,i)=>t.count==null&&t.signature&&!localStorage.getItem(prefKey+t.signature)?[i]:[]);
    if(!indices.length)return;
    const prior=executor;
    restoreTimer=setTimeout(()=>{
      if(remember&&executor===prior&&!waiting&&!editing&&!pending&&!counting&&!modal.open){
        const scope=indices.filter(i=>dbs[i]?.count===null);
        if(scope.length)countRows(scope);
      }
    },1300);
  }catch{}
}
$('totalRows').onclick=()=>{if(counting)stopCounting();else countRows(countScope())};
function progressText(d){
  const info=d.size>0?Math.min(100,Math.round(100*d.n/d.size))+'%':'נסרקו '+num(d.n)+' רשומות';
  return 'מחפש… '+info+' · '+num(d.hits)+' התאמות';
}

function choices(){
  if(source<0)return Object.assign({},...sheetSources().map(s=>maps[s]));
  return maps[source];
}
function setup(){
  preparePeople();syncPeopleScope();queueAutomatic();refreshIndexButton();stopCounting();showSize();
  $('run').lastChild.textContent=sheetMode?'סינון הטבלה':source===-2?'חיפוש במאגרים שנבחרו':source<0?'חיפוש בכל המאגרים':'חיפוש עד 200 תוצאות';
  $('deep').hidden=sheetMode||source<0;
  $('diskNote').hidden=demo||!dbs.some(t=>!t.saved&&t.mode==='SQLite');
  $('mapping').disabled=source<0;$('mapping').title=source<0?'לשיוך עמודות יש לבחור טבלה בודדת':'';
  $('add').hidden=source<0||!customFields().length;
  $('filters').classList.remove('show');$('mobileFilters').setAttribute('aria-expanded','false');
  const root=$('dynamic');empty(root);empty($('custom'));
  const m=choices(),fieldsToShow=[];
  $('compatRow').hidden=m.number==null;
  const has=k=>m[k]!=null;
  for(const k of ['number','person','first','last','city','street','house','apartment','booth','place','age','phone','email']){
    if(k==='age'&&!has('born'))continue;
    if(!has(k)&&!(k==='person'&&has('first')&&has('last'))&&!(has('address')&&homeFields.includes(k))&&!(k==='age'&&has('born'))&&!(k==='house'&&(has('min')||has('max'))))continue;
    fieldsToShow.push(k);
  }
  if(!fieldsToShow.length&&source>=0){
    for(const [i] of customFields().slice(0,4))addCustom(i);
  }
  for(const k of fieldsToShow){
    const line=el('label'),input=el('input');
    input.name=k;input.dataset.key=k;input.maxLength=150;input.autocomplete='off';
    input.placeholder=fields[k][0];
    if(['age','number','phone'].includes(k))input.inputMode=k==='phone'?'tel':'numeric';
    line.append(el('span',null,fields[k][0]),input);
    input.setAttribute('aria-label',fields[k][0]);
    root.append(line);
  }
  reset();
}
function customFields(){
  const m=maps[source];
  return dbs[source].cols.flatMap((c,i)=>i===m.address?[]:[[i,labelFor(c,m,i)]]);
}
function addCustom(id){
  const options=customFields();
  if(!options.length)return;
  const w=el('div','more'),sel=select(options,id??options[0][0],'עמודה לסינון'),op=select([['contains','מכיל'],['equal','שווה'],['prefix','מתחיל ב־'],['exclude','לא מכיל'],['blank','ריק']],'contains','אופן ההתאמה');
  const inp=el('input');inp.placeholder='ערך לחיפוש';inp.setAttribute('aria-label','ערך לסינון');
  op.onchange=()=>{inp.hidden=op.value==='blank'};
  w.append(sel,op,btn('','square',()=>{w.remove();queue()},'close','הסרת תנאי'),inp);$('custom').append(w);
}
$('add').onclick=()=>{addCustom();$('custom').lastChild.querySelector('select').focus()};
function reset(){
  resetTiming();
  $('q').value='';$('exact').checked=false;
  for(const a of $('dynamic').querySelectorAll('input'))a.value='';
  hideEmptyFilters();
  if($('dynamic').children.length)empty($('custom'));
  else $('custom').querySelectorAll('.more').forEach(w=>{w.querySelector('input').value='';w.querySelector('input').hidden=false;w.querySelectorAll('select')[1].value='contains'});
  $('dynamic').scrollLeft=0;
  onlyFav=false;searchNow(false);
}
$('clear').onclick=reset;
$('mobileFilters').onclick=()=>{const state=$('filters').classList.toggle('show');$('mobileFilters').setAttribute('aria-expanded',String(state))};
let inputStart=null,measurement=null;
function resetTiming(){
  inputStart=null;measurement=null;$('speedLine').hidden=true;
}
function measureSearch(request){
  const start=inputStart??performance.now();
  resetTiming();
  const {qs,custom,deep}=request;
  const typed=Object.keys(qs).some(k=>k!=='all'&&qs[k])||custom.length>0;
  if(demo||onlyFav||!typed&&!qs.all)return;
  const scope=sheetSources().map(s=>dbs[s]);
  const files=new Map(scope.map(t=>[t.fileId,t.fileSize||0]));
  const db=scope.filter(t=>t.mode==='SQLite').length;
  measurement={serial,start,delay:performance.now()-start,first:null,end:null,deep,
    type:qs.all?(typed?'חיפוש משולב':'חיפוש חופשי'):'חיפוש לפי שדות',
    storage:db===scope.length?'SQLite':!db?'קובץ טבלה':'כמה סוגי קבצים',
    size:[...files.values()].reduce((a,b)=>a+b,0),tables:scope.length,cols:Math.max(...scope.map(t=>t.cols.length))};
}
const elapsed=ms=>ms<1?'פחות מאלפית שנייה':ms<1000?Math.round(ms)+' מ״ש':(ms/1000).toFixed(2)+' שניות';
function timingReply(d,final){
  const m=measurement;if(!m||m.serial!==d.serial)return;
  const ms=performance.now()-m.start;
  if(m.first==null&&d.data?.length){m.first=ms;m.sample=!!d.sample}
  if(!d.sample&&m.ordered==null&&d.data?.length)m.ordered=ms;
  if(final)m.end=ms;
  m.stats=d.stats;m.capped=d.capped;
  $('speedLine').hidden=false;
  $('speedDetails').hidden=!final;
  $('speedTime').textContent=[m.first!=null?'תוצאה ראשונה תוך '+elapsed(m.first):'',
    final?(m.capped?'200 תוצאות תוך ':m.first==null?'החיפוש הסתיים תוך ':'סיום תוך ')+elapsed(ms):''].filter(Boolean).join('  ·  ');
}
$('speedDetails').onclick=()=>{
  const m=measurement;if(!m||m.end==null)return;
  const {path,inspected,bytes,displayMs,queuedMs,checked,indexed,lanes,dispatchMs,busy}=m.stats||{};
  const method={diskIndex:'אינדקס קבוע בכונן',diskCheck:'אינדקס קבוע ואימות מול המאגר',hebrew:'סריקה מהירה בעברית',index:'אינדקס זמני בעברית',repeat:'תוצאות שמורות בזיכרון',narrow:'צמצום תוצאות קודמות',memory:'עמודות בזיכרון',mixed:'שילוב שיטות',scan:'סריקה'}[path]||'סריקה';
  const lines=['אגרון מקומי · גרסה 0.1.5',m.type+' · '+(m.deep?'חיפוש מלא':m.capped?'הגעה ל־200 תוצאות':'חיפוש רגיל'),method,
    m.storage+(m.size?' · '+sizeLabel(m.size):'')+' · מספר טבלאות '+num(m.tables)+' · עד '+num(m.cols)+' עמודות',
    'המתנה לפני הפעלת החיפוש — '+elapsed(m.delay),
    m.first==null?'לא נמצאו התאמות':(m.sample?'תוצאה ראשונה בשמות — ':'תוצאה ראשונה — ')+elapsed(m.first),
    ...(m.sample&&m.ordered!=null?['תוצאות לפי סדר המקור — '+elapsed(m.ordered)]:[]),
    'סיום — '+elapsed(m.end)];
  if(m.mergedDuringSearch)lines.push('האיחוד נטען במהלך החיפוש וזמנו כלול במדידה');
  if(indexed!=null){
    lines.push('טבלאות עם אינדקס קבוע — '+num(indexed)+' מתוך '+num(m.tables));
    if(queuedMs!=null)lines.push('המתנה למנוע החיפוש — '+elapsed(queuedMs));
    if(queuedMs>=100&&dispatchMs!=null){
      lines.push('מתוך ההמתנה, עד קליטת הבקשה — '+elapsed(dispatchMs));
      const activity={search:'חיפוש קודם',window:'טעינת שורות',page:'טעינת שורות',installPeople:'טעינת האיחוד',
        peopleScope:'בחירת מאגרים',columnSeeds:'בדיקת עמודות',order:'מיון',autoAttach:'חיבור האינדקס'};
      if(activity[busy])lines.push('פעולה קודמת במנוע — '+activity[busy]);
    }
    if(lanes)lines.push('תהליכי חיפוש במקביל — '+num(lanes));
    lines.push('קריאת הרשומות הראשונות לתצוגה — '+elapsed(displayMs));
    if(checked)lines.push('רשומות שנבדקו מול המקור — '+num(checked));
  }
  if(inspected)lines.push('שורות שנבדקו או סוננו יחד — '+num(inspected));
  if(bytes!=null&&m.storage!=='קובץ טבלה')lines.push('נפח קריאה שהתבקש — '+(bytes?sizeLabel(bytes):'0'));
  pop('פרטי ביצועים');
  const report=lines.join('\n');
  body.append(el('div','speedReport',report),el('p',null,'הזמן נמדד מההקלדה האחרונה או מהפעלת החיפוש ועד לעדכון התצוגה. נפח הקריאה כולל קריאה מראש ונתונים שהמערכת עשויה לספק מהזיכרון.'),
    el('p',null,'הדוח מכיל רק את השורות המוצגות למעלה. הוא אינו כולל את מילות החיפוש, שמות הקבצים או תוכן הרשומות.'));
  foot.append(btn('העתקת דוח','primary',()=>copyText(report),'copy'));
};
let runningQuery=null;
function queue(event){
  inputStart=performance.now();
  clearTimeout(delay);if(!executor)return;
  if(counting?.expandAt!=null)stopCounting();
  if(waiting){serial++;runningQuery=null;post({op:'cancel'})}
  const instant=demo||!!sourceCount()&&sourceCount()<=45000||dbs.every((d,i)=>source>=0&&source!==i||d.accelerated);
  // Coalesce individual keystrokes on large tables. Paste, Enter and
  // clearing the box keep the immediate path. Timing includes this delay.
  const typing=event?.type==='input'&&event.target.value&&event.inputType!=='insertFromPaste'&&
    (event.data?.length||0)<=1&&sourceCount()>=750000;
  delay=setTimeout(()=>searchNow(false),typing?95:instant?4:65);
}
$('searchForm').oninput=queue;
$('searchForm').onchange=e=>{if(e.target.tagName==='SELECT'||e.target.type==='checkbox')queue()};
$('searchForm').onsubmit=e=>{e.preventDefault();searchNow(false,true)};
$('deep').onclick=()=>searchNow(true,true);
function searchNow(deep=false,move=false){
  if(!executor||editing)return;
  if(linkState?.main)stopLinks();
  sizeSearchFields();
  clearTimeout(delay);
  const qs={all:$('q').value.trim()},custom=[];
  for(const a of $('dynamic').querySelectorAll('input'))if(a.value.trim())qs[a.name]=a.value.trim();
  for(const w of $('custom').children){
    const [field,op]=w.querySelectorAll('select'),v=w.querySelector('input').value.trim();
    if(v||op.value==='blank')custom.push({index:Number(field.value),op:op.value,v});
  }
  const unfiltered=!onlyFav&&!custom.length&&!Object.values(qs).some(v=>v.trim());
  $('recordsLabel').textContent=unfiltered||onlyFav?'כל הרשומות':'תוצאות הסינון';
  const extra=custom.length+Object.keys(qs).filter(k=>k!=='all').length+Number($('exact').checked);
  $('mobileFilters').querySelector('span').textContent='מסננים'+(extra?' · '+num(extra):'');
  if(sheetMode&&unfiltered){
    startBrowsing();
    if(move&&innerWidth<=760)$('results').scrollIntoView({block:'start'});
    return;
  }
  if(sheetMode||source<0&&(!unfiltered||sourceCount()!=null))deep=true;
  if(deep&&!onlyFav&&!custom.length&&!Object.values(qs).some(v=>v.trim())&&sourceCount()==null){
    if(waiting)searchNow(false);
    countRows(countScope(),true);
    if(move&&innerWidth<=760)$('files').scrollIntoView({block:'start'});
    return;
  }
  if(counting?.expandAt!=null)stopCounting();
  const request={src:source,sources:selectedSources(),maps,qs,custom,compat:$('compat').checked,exact:$('exact').checked,onlyFav,favs:onlyFav?[...favorites]:[],sheet:sheetMode,people:sheetMode&&!!sheetPeople(),limit:sheetMode?20:pageSize,deep};
  const key=JSON.stringify(request);
  if(waiting&&runningQuery?.worker===executor&&runningQuery.serial===serial&&runningQuery.key===key){
    if(move&&innerWidth<=760)$('results').scrollIntoView({block:'start'});
    return;
  }
  discardSheet();
  isDeep=deep;index=0;waiting=true;serial++;measureSearch(request);
  runningQuery={worker:executor,serial,key};
  $('notice').hidden=true;$('progress').textContent='מחפש…';$('busy').hidden=false;$('pagination').hidden=true;
  $('results').setAttribute('aria-busy','true');
  count=0;rows=[];empty($('output'));$('counter').textContent='0';tabs();
  if(sheetMode)createSheet(false);
  post({op:'search',serial,...request,sentAt:performance.timeOrigin+performance.now()});
  if(source<0&&unfiltered&&sourceCount()==null&&!deep)countRows(countScope(),true);
  if(move&&innerWidth<=760)$('results').scrollIntoView({block:'start'});
}
function stopBusy(){runningQuery=null;waiting=false;$('busy').hidden=true;$('results').setAttribute('aria-busy','false')}
$('cancel').onclick=()=>{
  discardSheet();clearTimeout(delay);resetTiming();serial++;post({op:'cancel'});stopBusy();count=0;$('counter').textContent='0';
  $('live').textContent='החיפוש בוטל';noRows('החיפוש בוטל','אפשר לשנות את שדות החיפוש או להפעיל שוב.',false);
};
function received({data:d}){
  if(d.tag==='peopleScope'){peopleScopeReady(d);return}
  if(d.tag?.startsWith('order')){orderReply(d);return}
  if(d.tag==='autoReady'){automaticReply(d);return}
  if(d.tag?.startsWith('index')){receiveIndex(d);return}
  if(d.tag==='exactCount'){if(!editing)learnTotal(d);return}
  if(d.link){linkReply(d);return}
  if(editing){amendResult(d);return}
  if(d.serial!=null&&d.serial!==serial)return;
  if(d.tag==='window'||d.tag==='error'&&d.request!=null){receiveWindow(d);return}
  if(d.tag==='error'){
    discardSheet();stopBusy();resetTiming();warning(d.text);
    if(!rows.length)noRows('לא ניתן להשלים את החיפוש','בדקו את מקור הנתונים. אפשר לנתק אינדקס דרך ״אינדקס פעיל״ ולנסות מחדש.',false);
    return;
  }
  if(d.serial!==serial)return;
  if(d.tag==='status'){
    if(sheet?.sample)return;
    $('progress').textContent=d.narrow||d.fav?'החיפוש נמשך · נמצאו '+num(d.hits)+' התאמות':progressText(d);
    if(d.hits>count&&rows.length){
      count=d.hits;$('counter').textContent='+'+num(count);
      if(sheet)updateExtent();
      else if(index+rows.length<count&&rows.length<pageSize)post({op:'page',serial,start:index,limit:pageSize});
      else updatePagination();
    }
    return;
  }
  if(sheet?.sample&&(d.tag==='preview'||d.tag==='found')){
    const selected=sheet.seed[sheet.active];
    sheet.active=selected?d.data.findIndex(r=>keyOf(r)===keyOf(selected)):-1;
    sheet.sample=false;
  }
  if(d.tag==='preview'){
    if(!index)rows=d.data;
    count=d.total;$('counter').textContent='+'+num(count);
    render(true);timingReply(d,false);
    if(sheet)sheet.sample=!!d.sample;
    $('progress').textContent=d.sample?'התאמות בשמות · החיפוש בכל העמודות נמשך':'החיפוש נמשך · נמצאו '+num(count)+' התאמות';
    $('live').textContent='מוצגות התוצאות הראשונות. החיפוש נמשך.';
    $('results').setAttribute('aria-busy','false');
    return;
  }
  if(!['page','found'].includes(d.tag))return;
  if(d.tag==='page'&&waiting){
    rows=d.data;index=d.start;render(true);return;
  }
  stopBusy();
  if(d.tag==='found'){
    mergeShortSearch(d);
    count=d.total;
    $('counter').textContent=(d.capped?'+':'')+num(count);
    $('live').textContent=count===1?'נמצאה תוצאה אחת':'נמצאו '+num(count)+' תוצאות';
    if(d.capped&&source>=0){
      const n=$('notice');empty(n);n.append(el('span',null,'מוצגות 200 ההתאמות הראשונות.'),btn('חיפוש בכל הרשומות','link',()=>searchNow(true)));n.hidden=false;
    }
  }
  const paged=d.tag==='page';
  if(!paged&&index>0&&index<count&&!sheetMode){
    if(rows.length<pageSize&&index+rows.length<count)post({op:'page',serial,start:index,limit:pageSize});
    updatePagination();
  }else{rows=d.data;index=d.start||0;render()}
  if(!paged)timingReply(d,true);
  if(paged&&$('results').getBoundingClientRect().top<0)$('results').scrollIntoView({block:'start'});
}
function setActive(id,state){$(id).classList.toggle('on',state);$(id).setAttribute('aria-pressed',String(state))}
function tabs(){
  setActive('every',!onlyFav);setActive('only',onlyFav);setActive('list',!sheetMode&&!cardView);setActive('grid',!sheetMode&&cardView);setActive('tableView',sheetMode);
  $('favCount').textContent=num([...favorites].filter(k=>source===-1||(source===-2?chosenSources.includes(Number(k.split(':')[0])):k.startsWith(source+':'))).length);
  $('counter').hidden=onlyFav;
}
$('every').onclick=()=>{if(onlyFav){onlyFav=false;searchNow(isDeep)}};
$('only').onclick=()=>{if(!onlyFav){onlyFav=true;searchNow(true)}};
$('grid').onclick=()=>changeView('grid');
$('list').onclick=()=>changeView('list');
$('tableView').onclick=()=>changeView('sheet');
function changePage(delta){
  const start=index+delta*pageSize;
  if(start>=0&&start<count)post({op:'page',serial,start,limit:pageSize});
}
$('next').onclick=()=>changePage(1);$('prev').onclick=()=>changePage(-1);
function keyOf(item){return item.s+':'+item.i}
function favButton(item){
  const members=item.members||[item],on=members.some(m=>favorites.has(keyOf(m)));
  const b=btn('','square fav'+(on?' checked':''),e=>{
    e.stopPropagation();
    if(on){
      for(const member of members)if(favorites.delete(keyOf(member)))storePrefs(member.s);
    }else{
      favorites.add(keyOf(members[0]));storePrefs(members[0].s);
    }
    if(onlyFav)searchNow(true);else render();
    if(modal.open){const f=favButton(item);b.replaceWith(f);f.focus()}
    else if(sheet&& !onlyFav)sheetFrame.focus({preventScroll:true});
    else if(!onlyFav)$('output').querySelectorAll('.fav')[rows.indexOf(item)]?.focus({preventScroll:true});
  },'star',on?'הסרה מהמועדפים':'הוספה למועדפים');
  b.setAttribute('aria-pressed',String(on));return b;
}
function avatar(title,n){
  const t=title.split(/\s+/).filter(Boolean);
  const a=el('span','avatar c'+(n%6),t.length>1?t[0][0]+t.at(-1)[0]:t[0]?.slice(0,2)||'•');
  a.setAttribute('aria-hidden','true');return a;
}
function textLine(tag,text){
  const a=el(tag,null,text);a.dir='auto';a.title=text;return a;
}
function layout(){
  const m=choices();
  const person=['person','first','last'].some(k=>m[k]!=null);
  const place=['booth','place','dest'].some(k=>m[k]!=null);
  const addr=['address','city','street','house'].some(k=>m[k]!=null);
  const contact=m.email!=null||m.phone!=null;
  let cols=person?['person']:place?['place']:addr?['address']:contact?['contact']:[];
  if(addr&&!cols.includes('address'))cols.push('address');
  if(place&&!cols.includes('place'))cols.push('place');
  if(contact&&!cols.includes('contact'))cols.push('contact');
  if(m.born!=null)cols.push('born');
  const names={person:'שם מלא',place:'מקום הצבעה',address:'עיר ורחוב',contact:'פרטי קשר',born:'גיל ותאריך לידה',src:'מקור'};
  if(source<0){if(!cols.length){cols.push('person');names.person='רשומה'}cols.splice(2);cols.push('src')}
  else{
    const assigned=new Set(Object.values(m));
    for(let i=0;i<dbs[source].cols.length&&cols.length<3;i++)if(!assigned.has(i)){
      cols.push('field'+i);names['field'+i]=labelFor(dbs[source].cols[i],m,i);
    }
  }
  if(cols.length<3&&!cols.includes('src'))cols.push('src');
  while(cols.length<3)cols.push('empty');
  return cols.slice(0,3).map(k=>[k,names[k]||'']);
}
function display(item,k){
  const r=item.row,m=maps[item.s],get=id=>displayField(id,value(r,m,id));
  const place=get('place'),booth=get('booth')?'קלפי '+get('booth'):'';
  switch(k){
   case 'person':return [displayName(r,m),get('phone')||get('email')||(source<0?dbs[item.s].label:'')];
   case 'place':return [[booth,place].filter(Boolean).join(' · '),get('dest')];
   case 'address':{
     const a=itemHome(item,m);
     const street=home(r,m,{...a,address:'',city:''});
     return [a.city||street,a.city?street:''];
   }
   case 'contact':return [get('phone')||get('email'),get('phone')?get('email'):''];
   case 'born':{const years=ageLabel(get('born'),get('death'));return [years?'גיל '+years:get('born'),years?get('born'):'']}
   case 'src':return [dbs[item.s].label,''];
   case 'empty':return ['',''];
   default:return [r[+k.slice(5)],''];
  }
}
function noRows(a,b,clear=true){
  const div=el('div','empty'),i=el('i');i.append(icon(onlyFav?'star':'search'));
  div.append(i,el('h3',null,a),el('p',null,b),btn(clear?'איפוס חיפוש':'חיפוש מחדש','outlined',clear?reset:()=>searchNow(isDeep)));
  $('output').className='';$('output').replaceChildren(div);$('pagination').hidden=true;
}
function render(preview=false){
  tabs();if(waiting&&!preview&&!rows.length)return;
  if(sheetMode&&sheet&&!sheet.direct&&!rows.length&&!waiting){
    updateExtent();$('sheetState').textContent='';
    $('sheet').classList.add('emptySheet');
    $('sheetRange').textContent='אין התאמות';
    empty($('output'));
    noRows(onlyFav?'אין מועדפים מתאימים':'לא נמצאו תוצאות','נסו לקצר את מילות החיפוש או להסיר תנאי סינון.');
    return;
  }
  if(sheetMode&&(sheet||rows.length)){
    if(!sheet)createSheet(false);
    else if(!sheet.direct){
      if(!index&&!sheet.sorted)sheet.seed=rows.slice();
      updateExtent();
      if(!preview)repaintSheet();
    }else repaintSheet();
    return;
  }
  const root=$('output');empty(root);root.className=cardView?'cards':'';
  if(!rows.length){
    if(sourceCount()===0){noRows('הטבלה ריקה','הקובץ נפתח בהצלחה אך בטבלה שנבחרה אין שורות. בחרו מקור אחר או טענו קובץ נוסף.');return}
    const noFav=onlyFav&&$('favCount').textContent==='0';
    if(noFav)noRows('עדיין אין מועדפים','לחיצה על הכוכב לצד רשומה תשמור אותה כאן עד לסגירת הקבצים.');
    else noRows('לא נמצאו תוצאות','נסו לקצר את מילות החיפוש או להסיר אחד מהתנאים.');
    return;
  }
  const columns=layout();
  const showContact=columns.some(([k])=>k==='contact');
  if(!cardView){
    const h=el('div','r head');for(const [,t] of columns)h.append(el('div',null,t));root.append(h);
  }
  rows.forEach((item,pos)=>{
    const line=el('div',cardView?'entry':'entry r');line.tabIndex=0;line.setAttribute('role','group');
    const open=()=>details(pos);
    let held=false,longPress=0,point;
    const release=()=>clearTimeout(longPress);
    line.onpointerdown=e=>{
      held=false;release();
      if(e.button!==0||e.target.closest('button'))return;
      point={x:e.clientX,y:e.clientY};
      longPress=setTimeout(()=>{
        if(!line.isConnected)return;
        held=true;const was=favorites.has(keyOf(item));
        line.querySelector('.fav')?.click();toast(was?'הוסר מהמועדפים':'נוסף למועדפים');
      },580);
    };
    line.onpointermove=e=>{if(point&&Math.hypot(e.clientX-point.x,e.clientY-point.y)>9)release()};
    line.onpointerup=line.onpointercancel=line.onpointerleave=release;
    line.oncontextmenu=e=>{if(e.pointerType==='touch'||held)e.preventDefault()};
    line.onclick=()=>{if(!held)open();held=false};line.onkeydown=e=>{if(e.target===line&&(e.key==='Enter'||e.key===' ')){e.preventDefault();open()}};
    columns.forEach(([k,label],idx)=>{
      const cell=el('div','cell'+(idx===0?' who':''));
      let [t,sub]=display(item,k);if(k==='person'&&showContact)sub=source<0?dbs[item.s].label:'';if(!t&&sub){t=sub;sub=''}
      if(!idx&&!t)t=item.row.find(v=>v)||'רשומה '+(item.i+1);
      if(!t)cell.classList.add('gone');
      const lines=el('div');
      if(!idx){
        cell.append(avatar(t,item.i));line.setAttribute('aria-label','פתיחת פרטים עבור '+t);
      }else if(t)lines.append(el('div','hint',label));
      lines.append(textLine('b',t||(label?'—':'')));
      if(sub&&sub!==t)lines.append(textLine('small',sub));
      cell.append(lines);line.append(cell);
    });
    const arrow=el('i','chev');arrow.append(icon('left'));line.append(favButton(item),arrow);root.append(line);
  });
  updatePagination();
}
function updatePagination(){
  $('range').textContent=num(index+1)+'–'+num(index+rows.length)+' מתוך '+num(count);
  $('page').textContent='עמוד '+num(1+index/pageSize)+' מתוך '+num(Math.ceil(count/pageSize));
  $('prev').disabled=index===0;$('next').disabled=index+rows.length>=count;$('pagination').hidden=count<=pageSize;
}
function letters(n){
  if(!Number.isInteger(n)||n<1||n>999)return '';
  let out='';
  while(n>=400){out+='ת';n-=400}
  for(const [v,c] of [[300,'ש'],[200,'ר'],[100,'ק'],[90,'צ'],[80,'פ'],[70,'ע'],[60,'ס'],[50,'נ'],[40,'מ'],[30,'ל'],[20,'כ']])if(n>=v){out+=c;n-=v}
  if(n===15||n===16)out+=n===15?'טו':'טז';
  else{if(n>=10){out+='י';n-=10}if(n)out+='אבגדהוזחט'[n-1]}
  return out.length===1?out+'׳':out.slice(0,-1)+'״'+out.slice(-1);
}
function hebrew(x){
  const date=parseDate(x);if(!date)return '';
  try{
    const parts=new Intl.DateTimeFormat('he-IL-u-ca-hebrew',{year:'numeric',month:'long',day:'numeric'}).formatToParts(date);
    const n=type=>parts.find(p=>p.type===type)?.value;
    const y=Number(n('year'));if(!y||!n('month'))return '';
    const year=(Math.floor(y/1000)===5?'ה׳':letters(Math.floor(y/1000)))+letters(y%1000);
    return letters(Number(n('day')))+' '+n('month').replace(/^ב(?=תשרי|חש|כס|טבת|שבט|אדר|ניסן|אייר|סיו|תמוז|אב|אלול)/,'')+' '+year;
  }catch{return ''}
}
async function copyText(t){
  try{await navigator.clipboard.writeText(t);toast('הועתק ללוח')}
  catch{
    const a=el('textarea');a.value=t;body.append(a);a.select();
    if(document.execCommand('copy')){a.remove();toast('הועתק ללוח')}else toast('אפשר להעתיק את הטקסט המסומן');
  }
}
function details(pos,selected=null,goBack=null,view=null,member=null,choices={}){
  const group=selected||rows[pos];if(!group)return;
  if(group.members)prioritizeHome(group);
  const merged=group.members&&member==null;
  const item=group.members?.[member??0]||group;
  stopLinks();
  const reopen=()=>details(pos,group,goBack,view,member,choices);
  const r=item.row,m=maps[item.s],meta=dbs[item.s];
  const combined=merged?sheetFields(dbs,maps,-1,[...new Set(group.members.map(entry=>entry.s))]):null;
  const v=k=>merged?group.members.map(x=>value(x.row,maps[x.s],k)).find(hasCellValue)||'':value(r,m,k);
  pop('פרטי רשומה');
  if(group.members){
    const label=el('label','sourcePicker','הצגת הפרטים לפי מקור');
    const picker=select([['','כל המקורות יחד'],...group.members.map((m,i)=>[i,dbs[m.s].label])],member??'','מקור הרשומה');
    picker.onchange=()=>details(pos,group,goBack,view,picker.value===''?null:Number(picker.value),choices);
    label.append(picker);body.append(label);
  }
  const nameField=sheetFields(dbs,maps,merged?-1:item.s,merged?[...new Set(group.members.map(x=>x.s))]:[item.s]).find(f=>f.mapped==='person');
  const title=(nameField&&chosenColumn(nameField)&&((merged&&nameParts(group)?.full)||displayName(r,m)))||v('place')||home(r,m,itemHome(item,m))||displayIdentity(r[m.number])||r.find(hasCellValue)||'רשומה';
  const top=el('div','detailtitle'),name=el('div');name.append(textLine('b',title),textLine('small',merged?group.members.map(x=>dbs[x.s].label).join(' · '):meta.label));top.append(avatar(title,item.i),name,el('div','grow'),favButton(group));body.append(top);
  addLinks(item,reopen,group.members,choices,group.homeMembers||group.members);
  if(v('booth')||v('place')||v('dest')){
    const spot=el('div','spot'),pin=el('i'),main=el('div');pin.append(icon('pin'));
    main.append(el('strong',null,[v('booth')?'קלפי '+v('booth'):'',v('place')].filter(Boolean).join(' · ')||'מקום ההצבעה'));
    if(v('dest'))main.append(textLine('div',v('dest')));
    if(v('access'))main.append(el('small',null,'נגישות — '+v('access')));
    if(demo)main.append(el('small',null,'דוגמה בדויה בלבד'));
    spot.append(pin,main);body.append(spot);
  }
  if(dbs.length>1)anotherSource(item);
  const parts=[];
  const add=(key,val)=>{
    if(!hasCellValue(val))return;
    parts.push(key+' — '+val);
    const a=el('div','cardline');a.append(el('span',null,key),textLine('b',val),btn('','square',()=>copyText(val),'copy','העתקת '+key));body.append(a);
  };
  if(merged){
    const full=new Map(group.members.map(({s})=>[s,maps[s].address]));
    if([...full.values()].some(i=>i!=null))combined.push({mapped:'address',idx:full,label:fields.address[0]});
    for(const field of combined){
      if(field.src||!chosenColumn(field))continue;
      const lines=sheetValues(field,group);
      const shown=[...new Set(lines.map(line=>displayField(field.mapped,line.text)).filter(hasCellValue))];
      if(!shown.length)continue;
      add(field.label,shown.join('\n'));
      if(field.mapped==='born'||field.mapped==='death'){
        const dates=[...new Set(lines.map(line=>hebrew(line.text)).filter(Boolean))];
        if(dates.length)add(field.mapped==='born'?'תאריך לידה עברי':'תאריך פטירה עברי',dates.join('\n'));
      }
    }
  }else{
  meta.cols.forEach((c,i)=>{
    if(i===m.age)return;
    const field=sheetFields(dbs,maps,item.s,[item.s]).find(f=>f.idx.get(item.s)===i);
    if(field&&!chosenColumn(field))return;
    if(i===m.address){
      const location=itemHome(item,m);
      // Only show derived address fields whose columns are enabled.
      const visible=sheetFields(dbs,maps,item.s,[item.s]);
      for(const key of ['address',...homeFields]){
        const col=visible.find(f=>f.mapped===key);
        if(!col||chosenColumn(col))add(fields[key][0],location[key]);
      }
      return;
    }
    if(m.address!=null&&homeFields.some(k=>m[k]===i))return;
    const k=m.number===i?'number':Object.keys(m).find(k=>m[k]===i)||c.toLowerCase(),shown=displayField(k,r[i]);
    add(labelFor(c,m,i),shown);
    if(shown&&shown!==r[i]&&k!=='gender'&&k!=='number')add('כפי שנשמר בקובץ',r[i]);
    if(i===m.born||i===m.death){
      add(i===m.born?'תאריך לידה עברי':'תאריך פטירה עברי',hebrew(r[i]));
      if(i===m.born){
        const years=duration(r[i],v('death'));
        if(years)add(v('death')?'גיל בפטירה':'גיל מחושב',years);
      }
    }
  });
  }
  const step=delta=>view?sheetDetails(view,pos+delta):details(pos+delta);
  const prev=btn('','square outlined',()=>step(-1),'right','רשומה קודמת'),next=btn('','square outlined',()=>step(1),'left','רשומה הבאה');
  prev.disabled=pos===0||!!view&&view!==sheet;next.disabled=pos>=(view?view.n:rows.length)-1||!!view&&view!==sheet;
  if(goBack)foot.append(btn('חזרה לרשימה','outlined',goBack,'right'));
  else if(!view?.sample)foot.append(prev,next);
  foot.append(el('div','grow'),btn('העתקת פרטים','primary',()=>copyText(parts.join('\n')),'copy'));
}
$('mapping').onclick=()=>{
  if(source<0)return;
  pop('שיוך עמודות');
  const info=dbs[source],grid=el('div','mapgrid'),p=el('p',null,'בחרו איזו עמודה בקובץ מתאימה לכל שדה. מתחת לכל בחירה מוצג הערך מהשורה הראשונה. השינויים חלים על הטבלה הפתוחה בלבד.');
  body.append(p,grid);
  function draw(map){
    empty(grid);
    const items=[[-1,'ללא שיוך'],...info.cols.map((c,i)=>[i,c])];
    for(const [id,arr] of Object.entries(fields)){
      if(id==='key'){
        const title=el('h3','wide','מזהים לקישור קרובים');
        grid.append(title,el('p','wide','בחרו מזהה רשומה שמתאים למזהים הרשומים בשדות הקשר. בשדה הילדים אפשר להפריד כמה מזהים בפסיקים.'));
      }
      if(id==='access')grid.append(el('h3','wide','שדות נוספים'));
      const label=el('label',null,arr[0]),sel=select(items,map[id]??-1),example=el('small');
      sel.dataset.k=id;
      sel.onchange=()=>example.textContent=sel.value==='-1'?'':info.sample[+sel.value]||'ריק בשורה הראשונה';
      sel.onchange();label.append(sel,example);grid.append(label);
    }
  }
  draw(maps[source]);
  foot.append(btn('שמירת שיוך','primary',()=>{
    const m={};
    for(const sel of grid.querySelectorAll('select'))if(+sel.value>=0)m[sel.dataset.k]=+sel.value;
    maps[source]=m;storePrefs(source);closePop();setup();
  },'check'),btn('זיהוי אוטומטי','outlined',()=>draw(infer(info.cols)),'reset'));
};
function theme(dark,size){
  document.documentElement.classList.toggle('dark',!!dark);
  const px=Math.min(32,Math.max(10,Number(size)||14));
  document.documentElement.style.fontSize=px+'px';
  document.documentElement.classList.toggle('largeText',px>19);
}
try{const opt=JSON.parse(localStorage.getItem('agron_local_display_v1'));if(opt){theme(opt.dark,opt.size);document.documentElement.classList.toggle('black',!!opt.black);cardView=!!opt.cardView}}catch{}

$('prefs').onclick=()=>{
  pop('תצוגה והעדפות');
  const prefs=el('div','prefs'),label=el('label','check'),dark=el('input'),size=el('input'),slabel=el('label'),v=el('span');
  dark.type='checkbox';dark.checked=document.documentElement.classList.contains('dark');label.append(dark,'מצב לילה');
  const blackLabel=el('label','check'),black=el('input');
  black.type='checkbox';black.checked=document.documentElement.classList.contains('black');black.id='black';
  blackLabel.append(black,'רקע שחור מלא במצב לילה');
  size.type='range';size.min=10;size.max=32;size.step=1;size.dir='ltr';size.value=parseInt(getComputedStyle(document.documentElement).fontSize);
  const update=(persist=true)=>{theme(dark.checked,size.value);black.disabled=!dark.checked;document.documentElement.classList.toggle('black',black.checked);v.textContent='גודל טקסט · '+size.value;if(persist)savePrefs()};
  const numeric=el('input');numeric.type='number';numeric.min=10;numeric.max=32;numeric.value=size.value;numeric.setAttribute('aria-label','גודל טקסט במספרים');
  numeric.onchange=()=>{size.value=numeric.value;numeric.value=size.value;update()};
  size.oninput=()=>{numeric.value=size.value;update()};black.onchange=dark.onchange=update;update(false);slabel.append(v, size);const sizing=el('div','sizeRow');sizing.append(slabel,numeric);prefs.append(label,blackLabel,sizing,rememberBox());prefs.append(btn('בדיקת עדכונים','link',()=>checkForUpdates(true),'download'));body.append(prefs,el('p','zipHint','התצוגה ובחירת המאגרים נשמרות אוטומטית. כל הפעלה מתחילה בחיפוש ריק.'));
  foot.append(btn('סיום','primary',closePop),btn('ברירת מחדל','outlined',()=>{dark.checked=false;black.checked=false;size.value=numeric.value=14;update()},'reset'));
};
function template(){
  const header=['מזהה רשומה','מזהה הורה ראשון','מזהה הורה שני','מזהה בן או בת זוג','מזהי ילדים','שם פרטי','שם משפחה','עיר','רחוב','מספר בית','טלפון','דוא״ל','תאריך לידה','מספר קלפי','מקום הצבעה','כתובת הקלפי','נגישות','הערות'];
  const blob=new Blob(['\uFEFF'+header.join(',')+'\r\n'],{type:'text/csv;charset=utf-8'});
  const a=el('a');a.href=URL.createObjectURL(blob);a.download='agron-template.csv';body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(a.href),2000);
}
function help(){
  pop('עבודה עם אגרון מקומי');
  const note=el('div','offline');note.append(icon('shield'),el('span',null,'החיפוש מתבצע במכשיר בלבד. יש לטעון קבצים שיש לכם הרשאה לעיין בהם.'));body.append(note);
  const section=(h,p)=>body.append(el('h3',null,h),el('p',null,p));
  section('טעינת נתונים','כברירת מחדל מוצגים כל המאגרים הפתוחים יחד. לחיפוש בקובץ בודד בחרו אותו במקור הנתונים. לבחירה משותפת לחצו על סמל השכבות ליד הרשימה וסמנו את המאגרים הרצויים. לטעינה ידנית בחרו קובץ אחד או כמה קבצים יחד. אפשר לגרור אותם לחלון או לבחור ZIP רגיל שמכיל אותם. בעת טעינה נוספת אפשר להוסיף קבצים או להחליף את הרשימה. הזיהוי של SQLite ושל ZIP נעשה לפי תוכן הקובץ ואין צורך לשנות את שמו. בתפריט מקור הנתונים אפשר לעבור בין טבלאות או לחפש בכולן.');
  section('חילוץ קבוע מתוך ZIP','טענו את ה־ZIP, סמנו את המסדים הדרושים ובחרו ״בחירת תיקייה וחילוץ״. מומלץ לבחור תיקייה ייעודית בכונן מקומי. המסדים יישמרו כקבצים רגילים וייפתחו ישירות. הארכיון המקורי יישאר במקומו. בבחירת אותה תיקייה ייבדקו קבצים קיימים לפי גודל ו־CRC32. שם תפוס יוביל לשם חדש אם התוכן שונה. אפשר גם לחלץ בסייר הקבצים ולפתוח את המסד. פתיחה זמנית מתוך ZIP עשויה לצרוך שטח אחסון זמני גדול.');
  section('תיקייה ניידת','שמרו את התוכנה, המאגרים וקובצי האינדקס יחד באותה תיקייה. התוכנה מזהה אותם בפתיחה. להעברה למחשב אחר סגרו את החלון והעתיקו את כל התיקייה.');
  section('פורמטים נתמכים','מסד SQLite רגיל בכל סיומת או ללא סיומת, חוברות Excel מסוג XLSX ו־XLS, קובצי CSV או TSV עם כותרות בשורה הראשונה, JSON של רשומות ו־vCard. הקבצים צריכים להיות ללא סיסמה. אין תקרת גודל קבועה בכלי. פתיחה של Excel,‏ JSON ו־vCard דורשת מספיק זיכרון עבור התוכן המלא.');
  section('טבלה בגלילה רציפה','הקלדה בשורה העליונה מסננת את הטבלה בכל המאגרים. אפשר לשלב בין חיפוש חופשי לכמה שדות, ולהרחיב את ״מסננים״ לשדות נוספים. איפוס מחזיר את כל הרשומות. לחצו Ctrl+F למעבר לחיפוש, ו־Esc לניקוי החיפוש החופשי.');
  section('שדות החיפוש','אפשר לגלול בין השדות באמצעות החצים, גלגלת העכבר או משטח המגע. שדות שמכילים טקסט מתרחבים ונשארים גלויים בקצה. לחיצה על ״מסננים״ מציגה את כל השדות יחד.');
  section('עמודות','הכפתור ״עמודות״ בתחתית הטבלה מאפשר להציג ולהסתיר טורים בחלון הנוכחי. המזהה הפנימי מוסתר כברירת מחדל. היישום מציג רק עמודות עם נתונים בתוצאות ומוסיף עמודות כשהוא מוצא בהן ערכים ברקע. בצד שמאל של השם המלא מופיע הסימון ז או נ לפי שדה המין, כשיש ערך מזוהה.');
  section('איחוד לפי תעודת זהות','בתצוגת טבלה של כל המאגרים, רשומות ממקורות שונים עם אותה תעודת זהות יוצגו בשורה אחת. בפתיחה חוזרת התוכנית טוענת את הקישורים השמורים באינדקס. אם המאגרים או שיוך השדות השתנו, היא מעדכנת את האיחוד ברקע. ערכים שונים מוצגים זה מתחת לזה. בריחוף על ערך אפשר לראות מהיכן הגיע. לחצו על השורה ובחרו מקור לצפייה בפרטים המקוריים.');
  section('ניווט בטבלה','גללו למטה בין הרשומות ולצדדים בין העמודות. אפשר לגרור את קצה כותרת העמודה לשינוי רוחב, וללחוץ עליה פעמיים בקצה לאיפוס הרוחב. השתמשו בחצים וב־Enter לפתיחת רשומה או הקלידו מספר שורה למטה. Home ו־End מעבירים להתחלה ולסוף.');
  section('קבצים גדולים','מומלץ לפתוח קובץ DB ישירות ולהשאיר את הכונן מחובר. הכלי קורא אותו במקטעים בלי לשנות את המקור. גם קובצי CSV ו־ZIP נקראים בהדרגה. גודל הקבצים הניתן לעיבוד בפועל תלוי בזיכרון ובשטח הזמני הזמין.');
  section('קרובים ושכנים','בכרטיס הרשומה בחרו סוג קשר. גללו ברשימה ברצף עד ההתאמה האחרונה. אחרי פתיחת פרטים, ״חזרה לרשימה״ מחזירה למיקום הקודם. החיפוש מתבצע בטבלה של הרשומה בלבד. לקשרי משפחה נדרשים מזהה ייחודי ומזהי קשר תואמים באותה שיטת מספור. שמות זהים אינם יוצרים קשר. לשכנים נדרשת התאמה ביישוב, ברחוב ובמספר בית יחיד. אין בכך אישור שאנשים מתגוררים שם כיום.');
  section('האצת קרובים ושכנים','קשרי משפחה וכתובות נכללים באינדקס אוטומטית כאשר העמודות קיימות. אם שיניתם את שיוך העמודות הכלי יתאים את האינדקס האוטומטי. כל התאמה נבדקת מול הרשומה המקורית.');
  section('שיוך עמודות','הכלי מזהה כותרות בעברית ובאנגלית. אם חסר שדה בחרו טבלה יחידה ולחצו על ״שיוך עמודות״. אפשר לסנן כל עמודה נוספת דרך ״הוספת שדה חיפוש״. לחיפוש לפי טווחי בתים משייכים את עמודות ״מבית״, ״עד בית״ ו״זוגיות״.');
  section('אינדקס אוטומטי','האינדקס נבנה לכל טבלה ברקע, ואפשר לחפש בזמן ההכנה. בגרסה הניידת האינדקס, המיון ונתוני ההאצה נשמרים יחד בקובץ Agron.agpack בתיקיית Indexes. התוכנה מאחדת קובצי עזר תואמים בפתיחה עם הרשאת כתיבה. העבירו את כל התיקייה עם המאגרים. להוספת קבצים מתיקיית התוכנה לחצו על ״מאגרים״ ואז ״עדכון אינדקסים מהתיקייה״. האינדקס מכיל ערכי שדות ואינו מוצפן. שמרו עליו כמו על קובצי הנתונים. אם אין הרשאת כתיבה יופעל אינדקס זמני.');
  section('האצת חיפוש','אם ידוע באיזה שדה נמצא הערך, הקלידו אותו בשדה המתאים כדי לחסוך בדיקת עמודות נוספות. תוצאות ראשונות עשויות להופיע בזמן הסריקה. חיפושים אחרונים וחלק מהשדות שנקראו נשמרים זמנית בזיכרון בלבד. כשהחיפוש הושלם, הוספת מילה יכולה לצמצם את הרשימה בלי לקרוא שוב את כל המאגר. בחיפוש חופשי של שלוש אותיות עבריות רצופות ומעלה בטבלאות SQLite מתאימות, נבנה במהלך הסריקה אינדקס זמני שמאפשר לדלג על חלקים מהטבלה בחיפושים הבאים. סגירת המאגרים מנקה את זיכרון החיפוש. זמנים בפועל מופיעים מעל התוצאות. לחצו על ״פרטי ביצועים״ כדי לראות איך בוצע החיפוש.');
  section('חיפוש מהיר ומלא','כאשר כל המאגרים נבחרים, החיפוש כולל את כולם ומציג את כל ההתאמות. בטבלה יחידה בתצוגת רשימה או כרטיסים הקלדה מציגה עד 200 התאמות. חיפוש מלא סורק את כל השורות ומאפשר לדפדף בכל ההתאמות. כל תנאי החיפוש צריכים להתקיים יחד. לביטוי מדויק בחיפוש החופשי השתמשו במירכאות כפולות. בהפעלת כללי החיפוש של האפליקציה אפשר להזין תחילת מספר זהות, והגיל מחושב בשנים שלמות לפי תאריך הלידה עד היום או עד תאריך הפטירה. מספר קלפי נבדק במלואו.');
  section('תוצאות בזמן החיפוש','עם ההתאמות הראשונות אפשר לדפדף, לגלול או לפתוח פרטים. מספר התוצאות ממשיך להתעדכן עד סיום החיפוש. בטבלה אפשר לגלול בין התוצאות שכבר נמצאו.');
  section('תאריכים ופרטים','לחיצה על תוצאה מציגה את כל השדות שאינם ריקים. התאריך העברי מחושב לפי היום האזרחי. לתוצאות צפויות השתמשו בתאריכים בתבנית YYYY-MM-DD או DD/MM/YYYY. נתוני מקום ההצבעה מוצגים כפי שהם בקובץ, ללא אימות מול גורם רשמי.');
  section('סגירה ומועדפים','אפשר להוסיף או להסיר מועדף דרך הכוכב או בלחיצה ארוכה. המועדפים כפופים למסננים הנוכחיים. כברירת מחדל סגירת הטבלה או רענון הדף מנקים את המועדפים. בתפריט תצוגה אפשר לזכור סימונים ושיוך עמודות לפתיחה חוזרת של אותו קובץ. הקבצים המקוריים נשארים ללא שינוי.');
  section('אודות','אגרון מקומי 12 ל־Windows. הממשק נבנה בהשראת אגרון 1.1 לאנדרואיד. הקרדיט למפתח האפליקציה המקורית, ״משוגע שמח המדובר״. הכלי אינו מכיל מאגרים או קישורים להורדתם.');
  foot.append(btn('הורדת תבנית CSV','outlined',template,'download'),btn('סגירה','primary',closePop));
}
$('help').onclick=$('moreformats').onclick=help;
document.addEventListener('keydown',e=>{
  if(modal.open)return;
  if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='k'){e.preventDefault();$('q').focus()}
  if(e.key==='Escape'&&$('results').classList.contains('expandedSheet')){saveExpansion(false);return}
  if(e.key==='Escape'&&waiting)$('cancel').click();else if(e.key==='Escape'&&counting)stopCounting();
});
let linkState=null,linkToken=0;
function stopLinks(){
  if(linkState){
    const wasMain=!!linkState.main;
    linkState=null;post({op:'cancelLink'});
    if(wasMain){
      $('filters').hidden=false;
      const notice=$('notice');
      if(notice.dataset.relationMode==='true'){notice.hidden=true;notice.replaceChildren();delete notice.dataset.relationMode;}
    }
  }
}
modal.addEventListener('close',()=>{if(!modal.open&&!linkState?.main)stopLinks()});
function preferredMember(members,building){
  const pattern=building?/elector|אלקטור/i:/agron|אגרון/i;
  const named=members.findIndex(({s})=>pattern.test([dbs[s].origin,dbs[s].label].join(' ')));
  if(named>=0)return named;
  const usable=members.findIndex(({s,row})=>Object.keys(relNames).some(k=>
    (k==='building')===building&&!linkReason(k,row,maps[s])));
  return Math.max(0,usable);
}
function familyKinds(kind){
  return kind==='parentsFamily'?['parents','siblings']:
    kind==='spouseFamily'?['spouses','kids']:
    ['parents','siblings','spouses','kids'];
}
function familySeeds(members){
  // A seed only needs its identity. The other database may hold the
  // inverse relation (for example, a spouse or child pointing back to it).
  return members.filter(({s,row})=>!!getLinks(row,maps[s]).id);
}
function familyIdentitySources(){
  // Display sources need only the mapped national ID; they do not need family columns.
  return maps.map((m,s)=>m.number!=null?s:null).filter(s=>s!=null);
}
function familySearchSources(kind='family'){
  const kinds=familyKinds(kind);
  return dbs.map((_,s)=>s).filter(s=>{
    const m=maps[s];
    if(m.key==null)return false;
    return kinds.some(k=>k==='parents'?m.parent1!=null||m.parent2!=null||m.kids!=null:
      k==='siblings'?m.parent1!=null||m.parent2!=null:
      k==='spouses'?m.spouse!=null:
      k==='kids'?m.parent1!=null||m.parent2!=null||m.kids!=null:false);
  });
}
function buildingLinkSources(homeMembers){
  return (homeMembers||[]).filter(({s,row})=>hasAddress(maps[s])&&!!building(row,maps[s],itemHome({s,row},maps[s])));
}
function addLinks(item,back,members=[item],choices={},homeMembers=members){
  const panel=el('div','links'),row=el('div','linkheader');
  row.append(icon('people'),el('strong',null,'קרובים ושכנים'),el('div','grow'));
  const mode=el('label','linkSourceOption'),toggle=el('input');
  toggle.type='checkbox';toggle.checked=!!viewPrefs.relationsTable;
  toggle.onchange=()=>{viewPrefs.relationsTable=toggle.checked;savePrefs()};
  mode.title='הצגת קרובים בטבלה';mode.append(toggle,el('span',null,'בטבלה'));row.append(mode);
  const controls=el('div','choices'),msg=el('div','linkmsg'),settings=el('div','linkSettingsPanel');
  const familyRelationAll=familySearchSources(),familyIdentityAll=familyIdentitySources();
  const familyAll=[...new Set([...familyRelationAll,...familyIdentityAll])].sort((a,b)=>a-b),addressAll=buildingLinkSources(homeMembers);
  const addressCandidates=addressAll;
  const addressSources=maps.map((m,s)=>hasAddress(m)?s:null).filter(s=>s!=null);
  msg.hidden=true;msg.setAttribute('role','status');settings.hidden=true;
  function selectedFamily(){
    const allowed=choices.familySources;
    return familyAll.filter(s=>!Array.isArray(allowed)||allowed.includes(s));
  }
  function selectedAddress(){
    const source=choices.buildingSource;
    return source==null?addressAll[0]:addressCandidates.find(m=>m.s===source);
  }
  function drawSettings(){
    empty(settings);
    settings.append(el('strong','linkSettingsTitle','מאגרי חיפוש לקרובים'));
    if(!familyAll.length)settings.append(el('small','linkSettingsHint','לא נמצאו מאגרים עם תעודת זהות או פרטי קשר משפחתיים מתאימים.'));
    for(const s of familyAll){
      const label=el('label','linkSourceOption'),input=el('input');
      input.type='checkbox';input.checked=selectedFamily().includes(s);
      input.onchange=()=>{
        if(!Array.isArray(choices.familySources))choices.familySources=[...familyAll];
        choices.familySources=input.checked?[...new Set([...choices.familySources,s])]:choices.familySources.filter(x=>x!==s);
        draw();drawSettings();
      };
      label.append(input,el('span',null,dbs[s].label));settings.append(label);
    }
    settings.append(el('strong','linkSettingsTitle','הרשומה שממנה נלקחת כתובת המגורים'));
    const addressPicker=select([['auto','הכתובת שנבחרה אוטומטית'],...addressCandidates.map(m=>[String(m.s),dbs[m.s].label])],
      choices.buildingSource==null?'auto':String(choices.buildingSource),'מקור כתובת המגורים');
    addressPicker.onchange=()=>{choices.buildingSource=addressPicker.value==='auto'?null:Number(addressPicker.value);draw()};
    settings.append(addressPicker);
    settings.append(el('small','linkSettingsHint','השכנים יחופשו בכל המאגרים שיש בהם שדות כתובת מתאימים.'));
    settings.append(btn('חזרה לבחירה אוטומטית','linkReset',()=>{
      delete choices.familySources;delete choices.buildingSource;draw();drawSettings();
    }));
  }
  function draw(){
    msg.hidden=true;empty(controls);
    row.querySelectorAll('.kinBadge').forEach(x=>x.remove());
    const family=selectedFamily(),address=selectedAddress();
    if(family.length)row.append(el('small','kinBadge',family.length+' מאגרי חיפוש'));
    if(address)row.append(el('small','kinBadge','כתובת: '+dbs[address.s].label));
    for(const [kind,title] of [
      ['parentsFamily','הורים – אחים'],
      ['spouseFamily','בני זוג – ילדים'],
      ['family','כל המשפחה'],
      ['building','שכנים בבניין']
    ]){
      const isBuilding=kind==='building';
      const seeds=isBuilding?(address?[address]:[]):familySeeds(members,kind);
      const relationSources=isBuilding?addressSources:familySearchSources(kind).filter(s=>family.includes(s));
      // Include identity-only databases in the result scope. The worker finds
      // relatives in relation sources, then expands each relative by national ID.
      const sources=isBuilding?addressSources:[...new Set([...relationSources,...family.filter(s=>maps[s].number!=null)])].sort((a,b)=>a-b);
      const entry=isBuilding?address:seeds[0];
      const button=btn(title,'relbtn',()=>{
        if(!sources.length||!relationSources.length||!entry){
          msg.textContent=isBuilding?'לא נמצאה כתובת מגורים תקינה שממנה אפשר לאתר שכנים.':'לא נמצאו רשומות מקור עם פרטי קשר משפחתיים מתאימים.';
          msg.hidden=false;return;
        }
        if(isBuilding){
          const location=itemHome(address,maps[address.s]);
          openLinks({...address,members,home:location,homeMap:maps[address.s]},kind,back,0,seeds,sources);
        }else{
          // Discover relatives in one relationship database, then expand each
          // matched identity into all selected databases for the displayed cards.
          const searchSource=relationSources.find(s=>seeds.some(seed=>seed.s===s&&sameLinkMap(dbs[s]?.accelerated?.relations,maps[s],false)))
            ??relationSources.find(s=>seeds.some(seed=>seed.s===s));
          const searchSeed=seeds.find(seed=>seed.s===searchSource);
          if(!searchSeed){
            msg.textContent='לא נמצאה רשומת מקור מתאימה לחיפוש קשרים משפחתיים.';
            msg.hidden=false;return;
          }
          openLinks({...searchSeed,members},kind,back,0,[searchSeed],sources,[searchSource]);
        }
      });
      button.dataset.link=kind;
      if(!entry){button.classList.add('noData');button.title=isBuilding?'לא נמצאה כתובת מגורים תקינה':'לא נמצאו עמודות קשר מתאימות'}
      controls.append(button);
    }
  }
  const settingsButton=btn('','linkSettingsButton',()=>{
    settings.hidden=!settings.hidden;
    if(!settings.hidden)drawSettings();
  },'sliders','הגדרות מקורות');
  row.append(settingsButton);
  panel.append(row,controls,settings,msg);body.append(panel);
  draw();
}
function recordTitle(item){
  if(item.members){
    const names=nameParts(item);
    if(names)return names.full;
    const namesBySource=[...new Set(item.members.map(x=>displayName(x.row,maps[x.s])).filter(hasCellValue))];
    if(namesBySource.length)return namesBySource.join(' / ');
  }
  const m=maps[item.s];
  return displayName(item.row,m)||value(item.row,m,'place')||home(item.row,m,itemHome(item,m))||'רשומה '+num(item.i+1);
}
// Backwards compatible access to copies made in older releases.
let shelfDB,libraryToken=0;
function openShelf(){
  if(!('indexedDB' in window))return Promise.reject(new Error('storage'));
  if(shelfDB)return Promise.resolve(shelfDB);
  return new Promise((resolve,reject)=>{
    const req=indexedDB.open('agron.offline.1.'+location.pathname,1);
    req.onupgradeneeded=()=>{
      req.result.createObjectStore('list',{keyPath:'id'});
      req.result.createObjectStore('bytes');
    };
    req.onerror=()=>reject(req.error);
    req.onsuccess=()=>{
      const db=req.result;shelfDB=db;
      db.onversionchange=()=>{db.close();shelfDB=null};
      resolve(db);
    };
  });
}
async function shelfRead(store,id){
  const db=await openShelf();
  return new Promise((resolve,reject)=>{
    const tx=db.transaction(store,'readonly'),items=tx.objectStore(store);
    const req=id==null?items.getAll():items.get(id);
    req.onsuccess=()=>resolve(req.result);
    req.onerror=()=>reject(req.error);
  });
}
async function shelfWrite(action,entry){
  const db=await openShelf();
  return new Promise((resolve,reject)=>{
    const tx=db.transaction(['list','bytes'],'readwrite');
    const list=tx.objectStore('list'),bytes=tx.objectStore('bytes');
    tx.oncomplete=resolve;
    tx.onabort=()=>reject(tx.error||new Error('transaction'));
    try{
      if(action==='link'){list.put(entry)}
      else if(action==='remove'){list.delete(entry.id);bytes.delete(entry.id)}
      else if(action==='clear'){const req=list.getAll();req.onsuccess=()=>{for(const f of req.result)if(!f.handle)list.delete(f.id)};bytes.clear()}
      else tx.abort();
    }catch(e){tx.abort();reject(e)}
  });
}
const sizeLabel=n=>n>=1000000000?(n/1000000000).toFixed(2)+' GB':n>=1000000?(n/1000000).toFixed(1)+' MB':Math.ceil(n/1000)+' KB';
function unit(id){return dbs.findIndex(t=>t.fileId===id)}
function storageWarning(){
  return 'היישום לא הצליח לגשת לאחסון המקומי. בדקו את המקום הפנוי ואת הגדרות הפרטיות, או פתחו את הקובץ ישירות.';
}
function manageLine(name,sub){
  const row=el('div','manageRow'),title=el('div','manageName');
  title.append(textLine('b',name),textLine('small',sub));row.append(title);return row;
}
function closeGroup(group){
  const ids=dbs.flatMap((t,i)=>t.fileId===group?[i]:[]);
  if(ids.length===dbs.length){closePop();load();return}
  amend({op:'remove',src:ids[0],removeList:ids});
}
async function manager(){
  const token=++libraryToken;
  pop('ניהול מאגרים');
  const active=el('section','manageList'),saved=el('section','manageList');
  body.append(active,saved);
  if(portableMode)active.append(updateFolderButton());
  active.append(el('h3',null,'פתוחים עכשיו'));
  if(demo)active.append(el('p',null,'כעת מוצגים נתוני הדגמה. אפשר לפתוח מסד שחולץ או לבחור ZIP לחילוץ חד־פעמי לתיקייה.'));
  else{
    const ids=[...new Set(dbs.map(t=>t.fileId))];
    for(const id of ids){
      const primary=dbs.findIndex(t=>t.fileId===id&&t.primary);
      const s=primary<0?unit(id):primary,t=dbs[s],tables=dbs.filter(o=>o.fileId===id);
      const row=manageLine(t.origin||t.label,(tables.length===1?'טבלה אחת':num(tables.length)+' טבלאות')+' · '+sizeLabel(t.fileSize));
      const choose=btn('הצגה','link',()=>{closePop();useSources([s])});
      const quit=btn('','square',()=>{pop('סגירת מאגר');body.append(el('p',null,'כל הטבלאות של '+t.origin+' ייסגרו. קובץ המקור וכל עותק ששמרתם יישארו ללא שינוי.'));foot.append(btn('סגירת המאגר','primary',()=>closeGroup(id)),btn('חזרה','outlined',manager))},'close','סגירת מאגר');
      row.append(choose,quit);active.append(row);
    }
    const bar=el('div','manageBar');
    if(dbs.length>1)bar.append(btn('בחירת מאגרים להצגה','link',chooseSources,'layers'));
    bar.append(btn('כל המועדפים','link',()=>{
      closePop();source=dbs.length>1?-1:0;$('source').value=String(source);setup();onlyFav=true;searchNow(true);
    },'star'),btn('סגירת כל המאגרים','link',()=>$('remove').click()));
    active.append(bar);
  }
  saved.append(el('h3',null,'קיצורי דרך לקבצים'),el('p',null,'אפשר לזכור היכן הקובץ נמצא בלי להעתיק אותו ליישום. הכונן צריך להיות מחובר בעת הפתיחה.'));
  if(typeof window.showOpenFilePicker==='function'){
    const add=btn('בחירת קובץ ושמירת קיצור דרך','outlined',newShortcut,'plus');add.id='addShortcut';saved.append(add);
  }
  const waitingLine=el('p',null,'טוען את הרשימה…');
  saved.append(waitingLine);
  foot.append(btn('פתיחת קבצים','primary',()=>{closePop();$('pick').click()},'upload'),btn('סגירה','outlined',closePop));
  try{
    const all=await shelfRead('list');
    if(!modal.open||token!==libraryToken)return;
    waitingLine.remove();
    const files=all.filter(f=>!f.handle),links=all.filter(f=>f.handle).sort((a,b)=>b.time-a.time);
    for(const f of links)showLink(saved,f);
    if(!files.length)return;
    saved.append(el('h3','legacyHeading','עותקים מלאים מגרסה קודמת'),el('p',null,'עותקים אלה תופסים '+sizeLabel(files.reduce((n,f)=>n+f.size,0))+' ביישום. מחיקתם לא תשנה קבצים בכונן או קיצורי דרך.'));
    files.sort((a,b)=>b.time-a.time);
    for(const f of files){
      const row=manageLine(f.name,sizeLabel(f.size)+' · '+new Date(f.time).toLocaleString('he-IL'));
      const open=btn('פתיחה','outlined',()=>openCopies([f]));open.dataset.saved=f.id;
      row.append(open,btn('מחיקה','textbtn',()=>forgetSaved(f)));saved.append(row);
    }
    const bar=el('div','manageBar');
    if(files.length>1)bar.append(btn('פתיחת כל העותקים','link',()=>openCopies(files)));
    bar.append(btn('מחיקת כל העותקים','link',()=>forgetSaved(null)));
    saved.append(bar,el('p',null,'העותקים זמינים בפרופיל המקומי שבו נשמרו. ניקוי נתוני היישום עלול למחוק אותם.'));
  }catch{waitingLine.textContent=storageWarning()}
}
function forgetSaved(f){
  pop(f?'מחיקת העותק מהיישום':'מחיקת כל העותקים מהיישום');
  body.append(el('p',null,(f?'העותק של '+f.name+' יימחק':'כל העותקים שיצרתם כאן יימחקו')+' מהיישום בלבד. קובצי המקור לא ישתנו. טבלאות פתוחות יישארו זמינות עד לסגירתן.'));
  foot.append(btn('אישור מחיקה','outlined danger',async()=>{
    try{await shelfWrite(f?'remove':'clear',f);await manager()}catch{body.append(el('p',null,storageWarning()))}
  }),btn('ביטול','primary',manager));
}
async function openCopies(files){
  const token=++libraryToken;
  pop('פתיחת עותקים');body.append(el('p',null,'קורא מהאחסון המקומי…'));
  try{
    const selected=[];
    for(const f of files){
      const b=await shelfRead('bytes',f.id);
      if(token!==libraryToken||!modal.open)return;
      if(!b||b.size!==f.size)throw new Error('size');
      selected.push(new File([b],f.name,{lastModified:f.modified,type:'application/x-agron-local-copy'}));
    }
    askLoad(selected);
  }catch{if(modal.open&&token===libraryToken)body.append(el('p',null,storageWarning()))}
}
// Remember handles on request. The old bytes store is read/deletion only.
async function saveShortcut(handle,file){
  const links=(await shelfRead('list')).filter(f=>f.handle);
  for(const old of links){
    try{if(await old.handle.isSameEntry(handle))return}catch{}
  }
  const id='link-'+Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-');
  await shelfWrite('link',{id,name:file.name,size:file.size,time:Date.now(),handle});
}
async function newShortcut(){
  let handles;
  try{handles=await window.showOpenFilePicker({multiple:true,id:'agron-direct'})}
  catch(e){if(e.name!=='AbortError')toast('בחירת קובץ אינה זמינה. אפשר לפתוח אותו דרך טעינת קבצים.');return}
  const files=[];let failed=false;
  for(const h of handles){
    try{
      const f=await h.getFile();
      files.push(f);await saveShortcut(h,f);
    }catch{failed=true}
  }
  if(!modal.open)return;
  if(failed){
    pop('לא כל הקיצורים נשמרו');
    body.append(el('p',null,'היישום לא הצליח לזכור את קיצור הדרך. קובצי המקור לא שונו.'));
    if(files.length)foot.append(btn('פתיחה ישירה','primary',()=>askLoad(files)));
    foot.append(btn('חזרה','outlined',manager));return;
  }
  if(files.length)askLoad(files);
}
async function openShortcut(f){
  try{
    const permission=await f.handle.requestPermission({mode:'read'});
    if(permission!=='granted')throw new Error();
    const file=await f.handle.getFile();
    if(modal.open)askLoad([file]);
  }catch{toast('לא ניתן לגשת לקובץ. בדקו שהכונן מחובר ואשרו גישה, או בחרו שוב את הקובץ.')}
}
function showLink(saved,f){
  const row=manageLine(f.name,'קיצור דרך · '+sizeLabel(f.size)+' בעת השמירה');
  const open=btn('פתיחה','outlined',()=>openShortcut(f));open.dataset.shortcut='open';
  const remove=btn('הסרה','textbtn',async()=>{
    try{await shelfWrite('remove',f);await manager();toast('קיצור הדרך הוסר. הקובץ נשאר במקומו.')}
    catch{toast(storageWarning())}
  });remove.dataset.shortcut='remove';
  row.append(open,remove);saved.append(row);
}
modal.addEventListener('close',()=>{if(!modal.open)libraryToken++});
$('manage').onclick=manager;

// Check GitHub Releases quietly after the initial interface has appeared.
setTimeout(()=>checkForUpdates(false),1800);
