// The existing index control reports status and keeps manual export available.
let indexJob=null;
function refreshIndexButton(){
  const s=source<0?dbs:[dbs[source]],active=s.filter(t=>t?.accelerated).length;
  const b=$('idxManage');
  const note=$('autoStatus'),text=[automaticMessage(),source<0&&peopleJob?.persistent===false?peopleStatus():''].filter(Boolean).join(' · ');
  note.textContent=text;note.hidden=!text;
  const building=!!autoJob&&(source<0||source===autoSource(autoJob));
  note.classList.toggle('working',building);
  b.classList.toggle('ready',!!active&&!building);
  b.replaceChildren(icon(active&&!building?'check':'bolt'),el('span',null,building?'מכין אינדקס':!active?'האצת חיפוש':active===s.length?'אינדקס פעיל':num(active)+' אינדקסים פעילים'));
  b.title='הכנה, טעינה וניהול של אינדקס חיפוש';
  b.setAttribute('aria-label',b.textContent);
}
function indexBreakdown(live){
  const node=el('div','indexBreakdown');
  const item=(label,n)=>{
    if(n>0){
      const row=el('div');
      row.append(el('span',null,label),el('b',null,inlineSize(n)));
      node.append(row);
    }
  };
  item('קשרים וכתובות',live.relationsSize);
  item(live.compact>=2?'מספרים וקשרים משותפים':'רשימות מספריות',live.numericSize);
  item(live.linksOnly?'נתוני עזר':'מילים, שדות ונתוני עזר',live.size-live.numericSize-live.relationsSize);
  return node;
}
function indexPickerDialog(){
  if(indexJob||demo)return;
  pop('האצת חיפוש');
  showLocalStorage();
  if(portableMode)body.append(updateFolderButton());
  const s=source,t=dbs[s];
  if(!t){
    body.append(el('p',null,'הכנת האינדקס לכל המאגרים נעשית אוטומטית ברקע. אפשר להמשיך לחפש בזמן ההכנה.'));
    if(peopleJob)body.append(textLine('p',peopleStatus()));
    for(const d of dbs)body.append(textLine('p',d.label+' · '+(d.accelerated?inlineSize(d.accelerated.size):'בהכנה')));
    foot.append(btn('טעינת אינדקס קיים','primary',()=>pickIndex(-1),'upload'),btn('סגירה','outlined',closePop));
    return;
  }
  const live=t.accelerated,box=el('div','indexTarget');
  const label=textLine('b',t.label);
  box.append(label,el('small',null,(t.count==null?'הספירה תתבצע בזמן ההכנה':num(t.count)+' רשומות')+' · '+inlineSize(t.fileSize)));
  body.append(box);
  const possible=linkMapping(maps[s]);
  if(live){
    const name=textLine('b',live.name);
    const items=[inlineSize(live.size)];
    if(!live.linksOnly)items.push('חיפוש חופשי ושדות');
    if(sameHome(live.home,maps[s]))items.push('כתובת מפוצלת');
    if(live.numeric)items.push('מספרים');
    if(sameLinkMap(live.relations,maps[s],false))items.push('קרובים');
    if(sameLinkMap(live.relations,maps[s],true))items.push('שכנים');
    body.append(el('h3',null,'אינדקס פעיל'),name,el('p',null,items.join(' · ')),indexBreakdown(live),
      btn(live.automatic&&t.slot==null?'ניתוק והסרת האינדקס מהיישום':'ניתוק האינדקס בלי למחוק אותו','link',()=>{
        manualOnly.add(autoKey(t));
        if(autoSource(autoJob)===s)stopAutomatic();
        if(live.automatic&&t.slot==null)indexStorage(t.signature,'delete').catch(()=>{});
        post({op:'indexRemove',s});closePop();queueAutomatic()
      }));
    if(live.version===1)body.append(el('p','zipHint','האינדקס הקודם עדיין פעיל. כדי להשתמש בדחיסה החדשה ובהאצת קשרים יש לבנות אינדקס חדש.'));
    else if(possible&&((hasFamily(possible)&&!sameLinkMap(live.relations,maps[s],false))||
      (hasAddress(possible)&&!sameLinkMap(live.relations,maps[s],true))))
      body.append(el('p','zipHint','חלק מעמודות הקשרים או הכתובת אינן באינדקס. להאצת החיפוש בהן סמנו ״קרובים ושכנים״ ובנו אינדקס חדש.'));
  }
  if(autoJob&&autoSource(autoJob)===s)body.append(el('p','kinPlan','האינדקס נבנה כעת ברקע. אפשר לסגור חלון זה ולהמשיך לחפש.'));
  body.append(el('h3',null,'הכנה ידנית של קובץ נפרד'),
    el('p',null,'הכנה חד־פעמית של קובץ ‎.agidx דחוס. בחרו רק את החיפושים הרצויים כדי לחסוך מקום. מומלץ לשמור בכונן SSD מקומי.'));
  function option(id,title,on){
    const line=el('label','check kinOption'),input=el('input');
    input.type='checkbox';input.id=id;input.checked=on;
    line.append(input,title);body.append(line);return input;
  }
  const links=option('idxLinks','קרובים ושכנים',!!possible);
  links.disabled=!possible;
  const tip=el('small','kinHint',!possible?'נדרש שיוך מזהי קשר או יישוב, רחוב ומספר בית.':
    !hasFamily(possible)?'זוהתה כתובת בלבד. לקרובים נדרש שיוך מזהי קשר.':
    !hasAddress(possible)?'זוהו מזהי קשר בלבד. לשכנים נדרש שיוך כתובת.':'כולל אחים, הורים, ילדים, בני זוג ושכנים לפי העמודות ששויכו.');
  body.append(tip);
  const text=option('idxText','חיפוש חופשי ושילוב שדות',true);
  const numeric=option('idxDigits','חיפוש מספרים מ־3 ספרות ומעלה',true);
  numeric.parentElement.classList.add('kinNested');
  const preview=el('div','kinPlan');
  function sync(){
    numeric.disabled=!text.checked;
    if(!text.checked){numeric.wasEnabled=numeric.checked||numeric.wasEnabled||false;numeric.checked=false}
    else if(numeric.wasEnabled){numeric.checked=true;numeric.wasEnabled=false}
    build.disabled=!links.checked&&!text.checked;
    preview.textContent=build.disabled?'יש לבחור לפחות סוג חיפוש אחד.':
      !text.checked?'אינדקס קשרים בלבד. חיפוש חופשי וסינון יישארו זמינים בסריקה.':
      links.checked?'אינדקס משולב בקובץ אחד'+(numeric.checked?' כולל מספרים.':'.'):'אינדקס לחיפוש חופשי ולשדות. קשרים ייבדקו בסריקה.';
  }
  for(const input of [links,text,numeric])input.onchange=sync;
  body.append(preview,el('h3',null,'בפעם הבאה'),el('p',null,'בחרו יחד את המאגר ואת קובץ האינדקס ב״טעינת קבצים״. אחרי שינוי במאגר יש לבנות אינדקס חדש.'));
  const note=el('div','indexNote');note.append(icon('lock'),el('span',null,'האינדקס כולל מידע מהמאגר ואינו מוצפן. שמרו אותו במקום מוגן כמו את המקור.'));
  body.append(note);
  if(!supportsFolder())body.append(el('p','zipHint','בסיום הבנייה האינדקס יישמר בהורדות. אפשר להעביר אותו לתיקייה של התוכנה.'));
  const build=btn(supportsFolder()?'בחירת תיקייה ובנייה':'בנייה והורדה','primary',async()=>{
    let dir=null;
    if(supportsFolder())try{dir=await window.showDirectoryPicker({id:'agron-index',mode:'readwrite'})}
    catch(e){if(e.name!=='AbortError')toast('לא ניתן לכתוב לתיקייה. נסו תיקייה אחרת.');return}
    if(build.isConnected&&modal.open&&s===source)startBuilding(s,dir,text.checked&&numeric.checked,links.checked,!text.checked);
  },'bolt');
  build.id='idxBuild';sync();
  const attach=btn('טעינת אינדקס קיים','outlined',()=>pickIndex(s),'upload');
  attach.id='idxUse';
  foot.append(build,attach);
}
$('idxManage').onclick=indexPickerDialog;
function pickIndex(s){
  $('idxFile').onchange=e=>{
    const file=e.target.files[0];e.target.value='';
    if(file)useIndex(file,s);
  };
  $('idxFile').click();
}
function startIndexDialog(title,s){
  stopAutomatic();clearTimeout(delay);
  if(waiting)$('cancel').click();
  stopCounting();
  pop(title);$('mclose').hidden=true;
  const label=el('b','zipStatus','מכין את הקובץ…'),meter=el('progress','zipMeter'),extra=el('div','zipSummary');
  label.setAttribute('role','status');meter.setAttribute('aria-label','התקדמות ההכנה');
  body.append(label,meter,extra);
  return indexJob={s,label,meter,extra,started:performance.now()};
}
function useIndex(file,s=-1){
  if(indexJob)return;
  const j=startIndexDialog('טעינת אינדקס',s);
  j.label.textContent='בודק התאמה של האינדקס למאגר…';
  post({op:'indexAttach',file,s});
}
async function startBuilding(s,dir,numeric,relations=true,linksOnly=false){
  if(indexJob)return;
  const job=startIndexDialog('בניית אינדקס לחיפוש',s);
  job.dir=dir;
  const t=dbs[s];
  const base=diskName(t.origin,1).replace(/\.(db3?|sqlite3?)$/i,'');
  job.name=base+'-'+(s+1)+'.agidx';
  body.append(el('p','zipHint','השאירו את החלון פתוח ואת הכונן מחובר עד לסיום. אפשר לבטל את הבנייה בלי לשנות את המאגר.'));
  const stop=btn('ביטול הבנייה','outlined',stopIndexBuild);
  stop.id='idxCancel';stop.disabled=true;foot.append(stop);
  try{
    if(dir){
      for(let i=1;;i++){
        const name=base+'-'+(s+1)+(i===1?'':' ('+i+')')+'.agidx';
        try{await dir.getFileHandle(name)}
        catch(e){
          if(e.name==='TypeMismatchError')continue;
          if(e.name!=='NotFoundError')throw e;
          const handle=await dir.getFileHandle(name,{create:true});
          if((await handle.getFile()).size)continue;
          job.handle=handle;job.name=name;break;
        }
      }
      job.writer=await job.handle.createWritable({keepExistingData:false});
    }else job.pieces=[];
    job.running=true;stop.disabled=false;
    post({op:'buildIndex',s,mapping:maps[s],numeric,relations,linksOnly});
  }catch(e){await indexFail(job,'הכתיבה לתיקייה נכשלה. ודאו שיש מקום פנוי והרשאת כתיבה.')}
}
function stopIndexBuild(){
  const j=indexJob;if(!j?.running||j.stopping)return;
  j.stopping=true;
  if($('idxCancel'))$('idxCancel').disabled=true;
  j.label.textContent='מפסיק את הבנייה…';post({op:'abortIndex'});
}
modal.addEventListener('cancel',e=>{if(indexJob){e.preventDefault();stopIndexBuild()}});
async function indexFail(j,text){
  if(j!==indexJob||j.ending)return;
  j.ending=true;
  if(j.writer)try{await j.writer.abort()}catch{}
  if(j.handle&&!j.committed)try{
    const handle=await j.dir.getFileHandle(j.name);
    if(await j.handle.isSameEntry(handle)&&!(await handle.getFile()).size)await j.dir.removeEntry(j.name);
  }catch{}
  indexJob=null;queueAutomatic();$('mclose').hidden=false;
  pop(j.stopping&&!j.error?'הבנייה בוטלה':'פעולת האינדקס לא הושלמה');
  body.append(el('p',null,j.error||text),el('p','zipHint','קובץ המקור נשאר ללא שינוי. אפשר להמשיך לחפש בו.'));
  foot.append(btn('סגירה','primary',closePop));
}
async function receiveIndex(d){
  const j=indexJob;
  if(d.tag==='indexActive'){
    const t=dbs[d.s];t.accelerated=d.accelerated;
    refreshIndexButton();
    if(!j){toast('האינדקס נותק');return}
    indexJob=null;queueAutomatic();$('mclose').hidden=false;
    closePop();showSize();
    if(j.built){
      pop('האינדקס מוכן ופעיל');
      body.append(textLine('b',j.name),el('p',null,num(d.count)+' רשומות · '+inlineSize(d.accelerated.size)),indexBreakdown(d.accelerated),
        el('p',null,'בפתיחה הבאה בחרו את קובץ הנתונים ואת האינדקס יחד. אין צורך לבנות שוב כל עוד המאגר לא השתנה.'));
      foot.append(btn('חזרה לחיפוש','primary',()=>{closePop();$('q').focus()}));
    }else toast('האינדקס פעיל · '+num(d.count)+' רשומות');
    if(!sheet?.direct&&waiting===false&&$('live').textContent==='החיפוש בוטל')searchNow(false);
    return;
  }
  if(!j)return;
  if(d.tag==='indexStopped'){await indexFail(j,d.text);return}
  if(j.stopping){
    if(d.tag==='indexBuilt')await indexFail(j,'בניית האינדקס בוטלה.');
    return;
  }
  if(d.tag==='indexProgress'){
    const total=dbs[j.s].count;
    if(total){j.meter.max=total;j.meter.value=d.total}
    j.label.textContent='עובדו '+num(d.total)+(total?' מתוך '+num(total):'')+' רשומות';
    j.extra.textContent='נכתבו '+inlineSize(d.size)+' · '+Math.floor(d.seconds/60)+' דקות ו־'+Math.floor(d.seconds%60)+' שניות';
  }else if(d.tag==='indexBytes'){
    try{
      if(j.writer)await j.writer.write(d.data);else j.pieces.push(new Blob([d.data]));
      if(!j.stopping)post({op:'indexAck'});
    }catch(e){
      j.error='הכתיבה נכשלה. בדקו את המקום הפנוי ואת החיבור לכונן.';
      stopIndexBuild();
    }
  }else if(d.tag==='indexBuilt'){
    j.running=false;empty(foot);j.label.textContent='מסיים כתיבה ובודק את האינדקס…';
    try{
      let file;
      if(j.writer){
        await j.writer.close();j.committed=true;j.writer=null;
        file=await j.handle.getFile();
      }else{
        file=new File(j.pieces,j.name);j.pieces=null;
        const a=el('a');a.download=j.name;a.href=URL.createObjectURL(file);body.append(a);a.click();a.remove();
        setTimeout(()=>URL.revokeObjectURL(a.href),90000);
      }
      if(file.size!==d.size)throw Error();
      j.built=true;post({op:'indexAttach',s:j.s,file});
    }catch{await indexFail(j,'לא ניתן להשלים את שמירת האינדקס. בדקו את המקום הפנוי ואת הרשאות התיקייה.')}
  }
}

// Legacy files remain untouched until the user explicitly chooses cleanup.
let oldCompanions=[],packedSizes=new Map();
function notePacked(item){
  if(item.packed)packedSizes.set(item.slot,item.size+93);
}
// Refresh only the existing status area. Keep focus and the rest of
// the open index dialog intact as the background jobs change.
function refreshStorageStatus(){
  refreshIndexButton();
  const host=$('storageStatus');
  if(!host)return;
  const live=dbs.map(t=>t.accelerated).filter(Boolean);
  const n=key=>live.reduce((sum,item)=>sum+(item[key]||0),0);
  const bytes=Array.from(packedSizes.values()).reduce((a,b)=>a+b,8);
  const saved=n('saved'),quick=n('quickSize');
  const finished=live.reduce((sum,item)=>sum+(item.originalSize?item.originalSize-item.size:0),0);
  const superseded=live.reduce((sum,item)=>sum+(item.saved?item.size+93:0),0);
  const line=msg=>host.append(textLine('p',msg));
  host.replaceChildren();
  if(packedSizes.size)line('אינדקס מאוחד · Agron.agpack · '+inlineSize(bytes));
  if(quickJob?.compacting)line('דוחס את האינדקס הראשי · '+quickJob.targetTable.label);
  else if(live.some(x=>x.slim&&!x.slimFailed))line('דחיסת האינדקס הראשי ממתינה ברקע.');
  if(finished)line('הדחיסה שכבר נכנסה לתוקף חסכה '+inlineSize(finished)+'.');
  if(saved)line('העותק הקודם עדיין בשימוש. בפתיחה הבאה הגודל הצפוי הוא '+inlineSize(bytes-superseded)+' והחיסכון הנוסף הוא '+inlineSize(saved)+'.');
  if(live.some(x=>x.unchanged))line('חלק מהטבלאות כבר שמורות בגודל הקטן יותר.');
  if(live.some(x=>x.slimFailed))line('דחיסת האינדקס הראשי לא הושלמה. האינדקס הקיים נשמר. בדקו מקום פנוי והרשאת כתיבה בכונן.');
  if(quick){
    const inside=live.reduce((sum,x)=>sum+(x.quickPacked?x.quickSize:0),0);
    if(inside)line('מתוך הקובץ המאוחד, '+inlineSize(inside)+' משמשים להאצת החיפוש.');
    if(quick>inside)line('קובצי עזר חיצוניים · '+inlineSize(quick-inside));
    for(const t of dbs){
      const x=t.accelerated;
      if(!x?.quickName||x.quickPacked)continue;
      const row=el('div','auxFile');
      row.append(textLine('span',t.label+' · '+inlineSize(x.quickSize)),textLine('bdi',x.quickName));
      host.append(row);
    }
  }
  if(quickJob&&!quickJob.compacting)line((quickJob.targetTable.accelerated?.quickSize?'מקטין את אינדקס העזר':'מכין אינדקס עזר')+' · '+quickJob.targetTable.label);
  else if(live.some(x=>x.build&&!x.quickFailed))line('הכנת נתוני ההאצה ממתינה ברקע.');
  if(live.some(x=>x.kept))line('נתוני ההאצה הקודמים נשמרו כי לא נמצאה חלופה קטנה שמתאימה למחשב הזה.');
  if(live.some(x=>x.quickFailed))line('עדכון נתוני ההאצה לא הושלם. אפשר להמשיך לחפש באינדקס הראשי.');
}
function showLocalStorage(){
  if(!portableMode||!dbs.some(t=>t.slot!=null))return;
  const host=el('div');host.id='storageStatus';host.setAttribute('aria-live','polite');
  body.append(host);refreshStorageStatus();
  if(!oldCompanions.length)return;
  const size=oldCompanions.reduce((n,f)=>n+f.size,0);
  const ready=dbs.every(t=>t.slot==null||t.accelerated?.packed&&t.accelerated.persistent)&&
    (!peopleJob||peopleJob.persistent)&&!autoJob;
  const cleanup=btn('פינוי אינדקסים ישנים · '+inlineSize(size),'outlined',()=>{
    pop('פינוי אינדקסים ישנים');
    body.append(el('p',null,'נמצאו '+num(oldCompanions.length)+' קובצי אינדקס אוטומטיים מהגרסה הקודמת בתיקיית התוכנה ובתיקיית Indexes. אפשר למחוק אותם לצמיתות. מיונים חסרים ייבנו לפי הצורך. המאגרים, הקובץ המשותף ואינדקסים שיוצאו ידנית יישארו במקומם.'));
    const report=el('p');body.append(report);
    const go=btn('מחיקת הקבצים הישנים','primary',async()=>{
      go.disabled=true;
      const candidates=oldCompanions.slice();
      let reclaimed=0;
      for(const [i,f] of candidates.entries()){
        report.textContent='בודק קובץ '+num(i+1)+' מתוך '+num(candidates.length);
        try{
          const res=await fetch(localBase+'retire?i='+f.slot,{method:'POST',headers:{'X-Index':'agron-v10'}});
          if(!res.ok)continue;
          reclaimed+=f.size;
          oldCompanions=oldCompanions.filter(x=>x!==f);
          peopleFiles=peopleFiles.filter(x=>x!==f);
          orderFiles=orderFiles.filter(x=>x!==f);
        }catch{}
      }
      toast('התפנו '+inlineSize(reclaimed)+(oldCompanions.length?' · קבצים שלא אומתו נשמרו':''));
      if(go.isConnected)indexPickerDialog();
    });
    foot.append(btn('ביטול','outlined',indexPickerDialog),go);
  });
  cleanup.disabled=!ready;
  body.append(cleanup);
  if(!ready)body.append(el('small',null,'הפינוי יהיה זמין אחרי שמירת האינדקס המשותף לכל המאגרים.'));
}
