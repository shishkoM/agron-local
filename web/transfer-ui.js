// Transfer one block at a time. No archive contents are written to web storage.
let transfer=null;
const cancelled=()=>new DOMException('Cancelled','AbortError');
function assertRunning(job){if(job.cancelled||job!==transfer)throw cancelled()}
function stopTransfer(){
  const job=transfer;
  if(!job||job.finishing)return;
  job.cancelled=true;
  job.abort?.();
  if($('zipCancel')){$('zipCancel').disabled=true;$('zipCancel').textContent='מבטל…'}
}
modal.addEventListener('cancel',e=>{if(transfer){e.preventDefault();stopTransfer()}});
function endTransfer(job,keep=false){
  if(transfer!==job)return;
  transfer=null;$('mclose').hidden=false;
  if(!keep)job.worker.terminate();
}
function fileRequest(job,msg,receive){
  return new Promise((resolve,reject)=>{
    const worker=job.worker;
    const finish=(fn,x)=>{job.abort=null;worker.onmessage=worker.onerror=null;fn(x)};
    job.abort=()=>finish(reject,cancelled());
    worker.onerror=()=>finish(reject,new Error('קריאת הקובץ נכשלה. בדקו את החיבור לכונן.'));
    worker.onmessage=async({data:d})=>{
      if(job.cancelled)return;
      try{
        if(d.tag==='error'){finish(reject,new Error(d.text));return}
        if(d.tag==='inspected'||d.tag==='streamEnd'){finish(resolve,d);return}
        await receive?.(d);
        if(!job.cancelled&&d.tag==='bytes')worker.postMessage({op:'written'});
      }catch(e){if(!job.cancelled)finish(reject,e)}
    };
    worker.postMessage(msg);
  });
}
function beginTransfer(title){
  pop(title);$('mclose').hidden=true;
  const job={worker:makeWorker(),cancelled:false};
  transfer=job;
  const stop=btn('ביטול','outlined',stopTransfer);stop.id='zipCancel';foot.append(stop);
  return job;
}
function openSet(files,append,loadedNote=''){if(append)amend({op:'append',files,loadedNote});else load(files,loadedNote)}
async function prepareFiles(files,append=false){
  const job=beginTransfer('בדיקת קבצים');
  const line=el('div','row');line.append(el('i','spinner'),el('span',null,'מזהה מסדי נתונים וארכיונים…'));body.append(line);
  try{
    const {archives}=await fileRequest(job,{op:'inspect',files});
    assertRunning(job);
    const direct=!archives.length&&!append;
    endTransfer(job,direct);
    if(direct){load(files,'',job.worker);return}
    if(!archives.length){openSet(files,append);return}
    showArchive(files,archives,append);
  }catch(e){
    endTransfer(job);closePop();
    if(!job.cancelled)warning(e.message);
  }
}
const inlineSize=n=>'\u2066'+sizeLabel(n)+'\u2069';
const supportsFolder=()=>typeof window.showDirectoryPicker==='function';
function showArchive(files,archives,append){
  pop('פתיחת מאגר מתוך ZIP');
  const canWrite=supportsFolder();
  const zipFiles=new Set(archives.map(a=>a.index));
  const entries=archives.flatMap(a=>a.db.map(entry=>({entry,file:files[a.index]})));
  const extra=archives.reduce((n,a)=>n+a.skipped.length,0);
  const zipBytes=archives.reduce((n,a)=>n+files[a.index].size,0);
  const sizes=el('div','zipSizes');
  function card(label,sz){
    const a=el('div'),amount=el('b');amount.dir='ltr';amount.textContent=sizeLabel(sz);
    a.append(el('span',null,label),amount);sizes.append(a);return amount;
  }
  card('הארכיון המקורי',zipBytes);
  const out=card('נפח לחילוץ',0);
  body.append(sizes);
  const note=el('p','zipNote',canWrite?'חילוץ חד־פעמי ישמור את המסד בתיקייה שתבחרו ויפתח אותו ישירות משם. ה־ZIP המקורי נשאר במקומו.':'בחירת תיקייה לכתיבה אינה זמינה. לחילוץ קבוע אפשר לחלץ בסייר הקבצים ולשים את המסד ליד התוכנה.');
  body.append(note);
  const pick=el('div','zipPick'),checks=[];
  const space=el('p','zipHint');
  const rememberLabel=el('label','check'),rememberLink=el('input');
  rememberLink.type='checkbox';rememberLink.id='zipRemember';
  rememberLabel.append(rememberLink,'שמירת קיצור דרך ב״מאגרים״ ללא העתקת הקובץ ליישום');
  const selected=()=>entries.filter((_,i)=>checks[i].checked);
  const extract=btn('בחירת תיקייה וחילוץ','primary',async()=>{
    let dir;
    try{dir=await window.showDirectoryPicker({mode:'readwrite',id:'agron-db'})}
    catch(e){if(e.name!=='AbortError')space.textContent='לא התקבלה הרשאת כתיבה. אפשר לבחור תיקייה אחרת או לחלץ בסייר הקבצים ולפתוח את המסד ישירות.';return}
    if(!modal.open||!extract.isConnected)return;
    const items=selected();
    if(items.length)await extractDB(dir,items,files.filter((_,i)=>!zipFiles.has(i)),append,rememberLink.checked);
  },'download');
  extract.id='extractZip';
  const update=()=>{
    const list=selected(),sum=list.reduce((n,f)=>n+f.entry.size,0);
    out.textContent=sizeLabel(sum);extract.disabled=!list.length;
    space.textContent=!list.length?'בחרו לפחות מסד אחד.':'נדרש מקום פנוי של '+inlineSize(sum)+' לפחות. '+(list.some(f=>f.entry.size>4294967295)?'לקובץ מעל 4 ג״ב יש לבחור כונן שתומך בגודל הזה, למשל NTFS או exFAT. ':'')+'הכלי יבדוק אם המאגר כבר חולץ לתיקייה. קבצים קיימים יישארו ללא שינוי.';
  };
  for(const {entry,file} of entries){
    const l=el('label','zipItem'),check=el('input'),n=el('span',null,(archives.length>1?file.name+' / ':'')+entry.name);
    n.dir='auto';n.title=n.textContent;check.type='checkbox';check.checked=true;check.onchange=update;
    const b=el('b',null,sizeLabel(entry.size));b.dir='ltr';
    l.append(check,n,b);pick.append(l);checks.push(check);
    check.hidden=!canWrite;
  }
  body.append(pick);update();
  if(canWrite)body.append(space,rememberLabel);
  if(extra)body.append(el('small','zipHint','לחילוץ מוצגים רק מסדי SQLite. לפתיחת קבצים נתמכים נוספים בארכיון בחרו פתיחה זמנית.'));
  body.append(el('p','zipHint','פתיחה זמנית עשויה לצרוך מקום נוסף ביישום עד לסגירת המאגר. בארכיון גדול מומלץ לחלץ לתיקייה.'));
  if(canWrite)foot.append(extract);
  const temp=btn('פתיחה זמנית','outlined',()=>openSet(files,append));
  temp.id='temporaryZip';foot.append(temp,btn('ביטול','textbtn',closePop));
}
function diskName(raw,version){
  const base=raw.split(/[\\/]/).pop().normalize('NFC').replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069<>:"|?*]/g,'_').replace(/^\.+|[ .]+$/g,'');
  const suffix=base.match(/\.(?:db3?|sqlite3?)$/i)?.[0]||'';
  let stem=Array.from(suffix?base.slice(0,-suffix.length):base).slice(0,55).join('').replace(/[ .]+$/g,'')||'database';
  if(/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(stem))stem='_'+stem;
  return stem+(version>1?' ('+version+')':'')+(suffix||'.db');
}
async function extractDB(dir,items,other,append,remember){
  const job=beginTransfer('חילוץ ישירות לתיקייה');
  const status=el('b','zipStatus'),meter=el('progress','zipMeter'),summary=el('div','zipSummary'),picked=el('div','zipLog');
  meter.max=100;meter.value=0;meter.setAttribute('aria-label','התקדמות החילוץ');
  status.setAttribute('role','status');status.dir='auto';
  body.append(status,meter,summary,el('p','zipHint','תיקיית יעד · '+dir.name+' ׀ ה־ZIP המקורי יישאר ללא שינוי. השאירו את הדף פתוח עד לסיום.'),picked);
  const total=items.reduce((n,item)=>n+item.entry.size,0),results=[];
  let done=0,reused=0,rememberFailed=false;
  const progress=(current=0,verifying=false)=>{
    const bytes=done+current;
    meter.value=Math.min(100,bytes/total*100);
    summary.textContent=(verifying?'בדיקת קובץ קיים · ':'')+Math.floor(meter.value)+'% · '+inlineSize(bytes)+' מתוך '+inlineSize(total);
  };
  const used=[];
  try{
    for(const [i,{entry,file}] of items.entries()){
      let handle,name,existing=false,output,writer,created=false,committed=false;
      const phase=txt=>{status.textContent=(i+1)+' / '+items.length+' · '+txt+' · '+name};
      const onpart=async d=>{
        if(d.tag==='writing')progress(d.count,d.compare);
        if(d.tag==='bytes'){assertRunning(job);await writer.write(d.data)}
      };
      try{
        for(let v=1;;v++){
          assertRunning(job);
          name=diskName(entry.name,v);phase('בודק יעד');progress();
          try{handle=await dir.getFileHandle(name)}
          catch(e){
            if(e.name==='TypeMismatchError')continue;
            if(e.name!=='NotFoundError')throw e;
            assertRunning(job);
            handle=await dir.getFileHandle(name,{create:true});
            const fresh=await handle.getFile();
            if(fresh.size>0)continue;
            created=true;break;
          }
          if(used.some(n=>n===handle.name))continue;
          const prev=await handle.getFile();
          if(prev.size!==entry.size)continue;
          phase('בודק קובץ קיים');
          const check=await fileRequest(job,{op:'streamDB',file:prev,entry,compare:true},onpart);
          assertRunning(job);
          if(check.valid){existing=true;output=prev;break}
        }
        if(!existing){
          assertRunning(job);phase('מחלץ');progress();
          writer=await handle.createWritable({keepExistingData:false});
          assertRunning(job);
          await fileRequest(job,{op:'streamDB',file,entry,compare:false},onpart);
          assertRunning(job);
          job.finishing=true;$('zipCancel').disabled=true;phase('מסיים כתיבה');
          await writer.close();committed=true;writer=null;
          output=await handle.getFile();
          if(output.size!==entry.size)throw new Error('אורך הקובץ שנשמר אינו תקין.');
          job.finishing=false;$('zipCancel').disabled=false;
        }else reused++;
        used.push(handle.name);results.push(output);done+=entry.size;progress();
        const line=el('div','zipDone');line.append(icon('check'),textLine('span',handle.name),el('small',null,existing?'כבר קיים':'נשמר'));picked.append(line);
        if(remember){try{await saveShortcut(handle,output)}catch{rememberFailed=true}}
      }catch(e){
        if(writer)try{await writer.abort()}catch{}
        if(created&&!committed&&handle)try{
          const check=await dir.getFileHandle(name);
          if(await check.isSameEntry(handle)&&(await check.getFile()).size===0)await dir.removeEntry(name);
        }catch{}
        throw e;
      }
    }
    assertRunning(job);endTransfer(job);
    const note=rememberFailed?'קיצור הדרך לא נשמר. אפשר לפתוח את הקובץ מהתיקייה.':reused===results.length?'המסד כבר קיים. נפתח ללא חילוץ נוסף.':'החילוץ הסתיים. אפשר לפתוח את הקובץ מהתיקייה בפעם הבאה.';
    openSet([...results,...other],append,note);
  }catch(e){
    endTransfer(job);
    pop(job.cancelled?'החילוץ בוטל':'החילוץ לא הושלם');
    const reason=job.cancelled?'הכתיבה נעצרה.':e.name==='NotAllowedError'?'לא התקבלה הרשאת כתיבה לתיקייה.':e.name==='QuotaExceededError'?'אין די מקום פנוי בכונן.':e instanceof DOMException?'בדקו את המקום הפנוי, את סוג הכונן ואת הרשאות הכתיבה בתיקייה.':e.message;
    body.append(el('p',null,reason+' ה־ZIP המקורי נשאר ללא שינוי.'));
    if(results.length){
      body.append(el('p',null,'הקבצים שהושלמו זמינים בתיקייה '+dir.name),picked);
      foot.append(btn('פתיחת הקבצים שהושלמו','primary',()=>openSet([...results,...other],append)));
    }
    foot.append(btn('סגירה','outlined',closePop));
  }
}
