async function converterUI(){
  const title='המרת אינדקסים';
  document.title='אגרון מקומי · '+title;
  const panel=el('section','converter box'),brand=el('div','brand','אגרון מקומי');
  brand.prepend(icon('layers'));
  const status=el('h2',null,'בודק את התיקייה…'),bar=el('progress'),note=el('p'),info=el('div','conversionInfo');
  const report=el('div','conversionReport');
  const go=btn('התחלת המרה','primary',start,'bolt');
  go.id='convert';go.disabled=true;
  bar.max=100;bar.hidden=true;bar.setAttribute('aria-label','התקדמות בטבלה הנוכחית');
  info.setAttribute('aria-live','polite');
  info.append(status,bar,note);
  const path=el('bdi',null,'Indexes\\Agron.agpack');
  const target=el('p','conversionTarget','הקובץ החדש יישמר ב־');
  target.append(path);
  panel.append(brand,el('h1',null,title),el('p',null,
    'סגרו את אגרון לפני ההמרה. הכלי יעביר את האינדקסים התואמים וישלים מהמאגר רק את הנתונים החסרים לחיפוש. המאגרים והאינדקסים הישנים יישארו במקומם.'),
    info,report,target,go);
  // Keep the embedded worker and dormant app elements available to shared listeners.
  for(const child of document.body.children)child.hidden=true;
  document.body.append(panel);
  let files,worker;
  function finish(text,details){
    worker?.terminate();
    status.textContent=text;note.textContent=details;
    bar.hidden=true;go.hidden=true;panel.dataset.finished='1';
  }
  try{
    const res=await fetch(localBase+'files',{cache:'no-store'});
    if(!res.ok)throw Error();
    files=(await res.json()).map(f=>({...f,localBase}));
    const old=files.filter(f=>!f.packed&&/\.agidx$/i.test(f.name));
    const sources=files.filter(f=>!/\.agidx$/i.test(f.name));
    if(!old.length||!sources.length){
      finish(!old.length?'לא נמצאו אינדקסים ישנים':'לא נמצאו מאגרים',
        'הניחו את הכלי לצד המאגרים. קובצי ‎.agidx יכולים להיות באותה תיקייה או בתיקיית Indexes. לאחר מכן פתחו את הכלי מחדש.');
      return;
    }
    status.textContent='קובצי אינדקס ישנים · '+num(old.length);
    note.textContent='נפח כולל '+inlineSize(old.reduce((n,f)=>n+f.size,0))+' · קובצי מקור בתיקייה '+num(sources.length);
    go.disabled=false;
  }catch{finish('התיקייה אינה זמינה','פתחו את הכלי מחדש מתיקיית המאגרים.')}
  function start(){
    go.disabled=true;go.textContent='ההמרה מתבצעת…';
    bar.hidden=false;status.textContent='בדיקת התאמה למאגרים';
    note.textContent='השאירו את החלון פתוח עד הסיום.';
    const failed=()=>finish('ההמרה נעצרה','אפשר לנסות שוב. אינדקסים שהומרו בהצלחה יישמרו.');
    try{
      worker=makeWorker();
      worker.onerror=failed;
      worker.onmessage=({data:d})=>{
        if(d.tag==='error'){finish('ההמרה נעצרה',d.text);return}
        if(d.tag==='converting'||d.tag==='progress'){
          status.textContent=d.text||d.name;
          if(d.percent==null)bar.removeAttribute('value');else bar.value=d.percent;
        }
        if(d.tag!=='converted')return;
        if(d.skipped)report.append(el('p',null,'קבצים ללא התאמה או עותקים נוספים · '+num(d.skipped)));
        for(const text of d.notes)report.append(el('p',null,text));
        if(d.ready)report.append(el('p',null,'אינדקסים שכבר היו מוכנים · '+num(d.ready)));
        const saved=d.converted?inlineSize(d.oldBytes)+' לפני · '+inlineSize(d.newBytes+93*d.converted+8)+' אחרי':'לא נכתבו קבצים חדשים.';
        finish(d.converted?'אינדקסים שהומרו · '+num(d.converted):d.ready?'האינדקסים התואמים כבר הומרו':'לא נמצאו אינדקסים מתאימים',saved);
        if(d.converted||d.ready)target.textContent='אפשר לסגור את הכלי ולפתוח את הגרסה החדשה של אגרון.';
        else target.hidden=true;
      };
      worker.postMessage({op:'convert',files});
    }catch{failed()}
  }
}
