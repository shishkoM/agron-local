// Keep browsing and filtering available while a separate reader matches IDs.
// The UI keeps counts only. Transfer the linked positions to the search worker.
let peopleJob=null,peopleFiles=[];
function peopleStatus(){
  if(!peopleJob)return '';
  if(peopleJob.worker&&!peopleJob.phase)return 'בודק אם קיים איחוד שמור';
  if(peopleJob.worker)return peopleJob.phase==='build'?'מאחד רשומות לפי תעודת זהות':
    peopleJob.phase==='address'?'מעדכן כתובות באינדקס':'טוען את האיחוד השמור מהאינדקס';
  if(peopleJob.reused&&peopleJob.persistent)return 'האיחוד עודכן בעזרת '+num(peopleJob.reused)+' אינדקסים קיימים';
  if(peopleJob.fromSaved)return 'איחוד הרשומות נטען מהאינדקס';
  if(peopleJob.persistent==null)return 'שומר את אינדקס האיחוד';
  return peopleJob.persistent?'אינדקס האיחוד נשמר':'איחוד זמני. לא ניתן לשמור את אינדקס האיחוד בתיקייה או בדפדפן.';
}
async function savePositions(job,file,files){
  try{
    if(!file)throw Error();
    if(job.slot!=null){
      const res=await fetch(localBase+'save?i='+job.slot,{method:'POST',headers:await indexHeaders(job.scope),body:file});
      if(!res.ok)throw Error();
      const saved=await res.json();
      if(saved.size!==file.size)throw Error();
      notePacked(saved);
      files.unshift({...saved,localBase});
    }else await indexStorage(job.storage,'put',file);
    job.persistent=true;
  }catch{job.persistent=false}

}
function sheetPeople(){return source<0?peopleJob?.summary:null}
function stopPeople(){
  peopleJob?.worker?.terminate();
  peopleJob=null;
}
function preparePeople(){
  const columns=maps.map(m=>m.number??null),key=JSON.stringify([columns,maps.map(homeMapping)]);
  if(peopleJob?.tables===dbs&&peopleJob.key===key)return;
  if(peopleJob?.summary)post({op:'installPeople',index:null});
  stopPeople();
  if(columns.filter(c=>c!=null).length<2)return;
  const sources=dbs.filter((t,s)=>columns[s]!=null);
  const slot=sources.every(t=>t.slot!=null)?sources[0].slot:null;
  const storage=JSON.stringify(['people',columns,sources.map(t=>[t.label,t.fileSize])]);
  const job=peopleJob={tables:dbs,key,slot,storage,scope:['people',sources.map(t=>t.label)]};
  const fail=()=>{
    if(job!==peopleJob)return;
    stopPeople();schedulePaint(sheet);
    warning('לא ניתן להשלים את איחוד הרשומות. כל מקור מוצג בנפרד.');
  };
  try{
    const worker=job.worker=makeWorker();
    worker.onerror=fail;
    worker.onmessage=({data:d})=>{
      if(job!==peopleJob)return;
      if(d.tag==='error')return fail();
      if(d.tag==='peoplePhase'){
        job.phase=d.phase;refreshIndexButton();schedulePaint(sheet);return;
      }
      if(d.tag!=='peopleReady')return;
      worker.terminate();job.worker=null;job.reused=d.reused;
      if(d.fromSaved)job.fromSaved=job.persistent=true;
      else savePositions(job,d.file,peopleFiles).then(()=>{if(job===peopleJob)refreshIndexButton()});
      refreshIndexButton();
      const {lines,removed}=d.index;
      if(lines===1){if(sheet)resumeOrder(sheet);schedulePaint(sheet);return}
      executor.postMessage({op:'installPeople',anchors:d.anchors,index:{...d.index,columns,counts:d.counts}},[d.index.next.buffer]);
      job.summary={lines,removed};job.hasLinks=true;job.selection='';
      syncPeopleScope();
      if(!job.selecting)refreshPeopleSheet();
    };
    const ports=columns.map((column,s)=>{
      if(column==null)return null;
      const {port1,port2}=new MessageChannel(),t=dbs[s];
      executor.postMessage({op:'autoSeed',identities:true,s,id:t.fileId,label:t.label,port:port2},[port2]);
      return port1;
    });
    const start=files=>{
      if(job!==peopleJob)return;
      job.phase=files.length?'load':'build';
      worker.postMessage({op:'buildPeople',ports,columns,maps,files},ports.filter(Boolean));
    };
    if(slot!=null)start(peopleFiles);
    else indexStorage(storage).then(f=>start(f?[f]:[]),()=>start([]));
  }catch{fail()}
}
// A complete short search can be folded immediately, even before the
// background reader has finished the other millions of rows.
function mergeShortSearch(d){
  if(!sheet||source>=0||!peopleJob?.worker||d.total!==d.data.length||d.total<2)return;
  const first=new Map(),data=[];
  let lines=1;
  for(const item of d.data){
    const column=maps[item.s].number;
    const number=column==null?0:identityNumber(item.row[column]);
    const match=number&&first.get(number);
    if(!match||match.s===item.s||match.members?.some(x=>x.s===item.s)){
      if(number&&!match)first.set(number,item);
      data.push(item);continue;
    }
    match.members??=[{s:match.s,i:match.i,row:match.row}];
    match.members.push(item);
    lines=Math.max(lines,match.members.length);
  }
  if(lines===1)return;
  d.data=data;d.total=data.length;
  sheet.cache.clear();sheet.busy=0;sheet.people={lines};
  measureSheet(sheet);
}
function prioritizeHome(item){
  if(!item.members||item.homeMembers)return;
  const full=item.members.filter(entry=>maps[entry.s].address!=null&&itemHome(entry,maps[entry.s]).address);
  if(!full.length){item.homeMembers=item.members;return}
  const primary=full[0],home=itemHome(primary,maps[primary.s]);
  item.members.sort((a,b)=>Number(full.includes(b))-Number(full.includes(a)));
  item.homeMembers=[primary,...item.members.filter(entry=>entry!==primary&&
    !full.includes(entry)&&(entry.addressConflict==null||maps[entry.s].address!=null?
      sameResidence(home,itemHome(entry,maps[entry.s])):!entry.addressConflict))];
}
function sheetText(field,item){
  const {s,row}=item;
  if(maps[s].address!=null&&(field.mapped==='address'||homeFields.includes(field.mapped)))
    return itemHome(item,maps[s])[field.mapped];
  if(field.src)return dbs[s].label;
  const idx=field.idx.get(s);
  if(field.mapped==='age')return ageLabel(value(row,maps[s],'born'),value(row,maps[s],'death'));
  if(field.mapped==='person')return displayName(row,maps[s]);
  const raw=idx!=null?row[idx]??'':'';
  return field.mapped==='kids'?childCount(raw):field.mapped==='number'?displayIdentity(raw):raw;
}
// The Elector full name supplies the current surname. A structured source
// teaches us only where its given-name portion ends; its surname is retained
// separately as a former surname.
function nameParts(item){
  const members=item.members||[item];
  const e=members.find(x=>/elector|אלקטור/i.test(dbs[x.s].label+' '+(dbs[x.s].origin||'')));
  if(!e)return null;
  const full=displayName(e.row,maps[e.s]).trim(),words=full.split(/\s+/).filter(Boolean);
  if(words.length<2)return null;
  const structured=members.find(x=>{
    const m=maps[x.s],given=m.first==null?'':String(value(x.row,m,'first')||'').trim();
    if(x===e||!given||m.last==null||!hasCellValue(value(x.row,m,'last')))return false;
    const givenWords=given.split(/\s+/).filter(Boolean);
    return givenWords.length<words.length&&givenWords.every((word,i)=>norm(word)===norm(words[i]));
  });
  const first=structured?String(value(structured.row,maps[structured.s],'first')).trim():words.slice(0,-1).join(' ');
  const current=words.slice(first.split(/\s+/).filter(Boolean).length).join(' ');
  if(!first||!current)return null;
  const others=members.filter(x=>x!==e).map(x=>{
    const m=maps[x.s],last=value(x.row,m,'last');
    if(hasCellValue(last))return String(last).trim();
    const otherWords=displayName(x.row,m).trim().split(/\s+/).filter(Boolean);
    return otherWords.length>1?otherWords.at(-1):'';
  }).filter(hasCellValue);
  // Keep distinct surnames from other sources as former names.
  const previous=[...new Set(others.filter(x=>norm(x)!==norm(current)))];
  return {first,current,previous,full:first+' '+current+(previous.length?' - '+previous.join(' / '):'')};
}
function sheetValues(field,item){
  const names=item.members&&nameParts(item);
  if(names){
    const val=field.mapped==='person'?names.full:field.mapped==='last'?names.current:null;
    if(val!=null)return hasCellValue(val)?[{text:val,title:val}]:[];
    if(field.mapped==='former'){
      const generated=names.previous;
      const stored=(item.members||[]).flatMap(({s,row})=>{
        const idx=field.idx?.get(s);
        return idx==null?[]:[row[idx]];
      }).filter(hasCellValue).map(value=>String(value).trim());
      const combined=[...new Map([...generated,...stored].filter(hasCellValue).map(value=>[norm(value),value])).values()].join(' - ');
      return hasCellValue(combined)?[{text:combined,title:combined}]:[];
    }
  }
  if(!item.members){
    const text=sheetText(field,item);
    return hasCellValue(text)?[{text,title:text}]:[];
  }
  prioritizeHome(item);
  const values=new Map(),address=residenceFields.includes(field.mapped);
  const members=address&&['entrance','postalCode'].includes(field.mapped)&&item.members.some(entry=>maps[entry.s].address!=null&&itemHome(entry,maps[entry.s]).address)?[item.homeMembers[0]]:address?item.homeMembers:item.members;
  // A death date from another source belongs to the merged person too.
  if(field.mapped==='age'){
    const dates=new Map();
    for(const {s,row} of members){
      const until=value(row,maps[s],'death');
      if(hasCellValue(until))dates.set(until,dbs[s].label);
    }
    if(dates.size){
      for(const {s,row} of members){
        const born=value(row,maps[s],'born'),death=value(row,maps[s],'death');
        const ends=death?[death]:dates.size===1?[...dates.keys()]:[];
        for(const until of ends){
          const text=ageLabel(born,until);
          if(text)values.set(text,{text,title:[...new Set([dbs[s].label,dates.get(until)])].join(', ')});
        }
      }
      return [...values.values()];
    }
  }
  for(const member of members){
    const text=sheetText(field,member);
    if(!hasCellValue(text))continue;
    if(address&&members!==item.members&&values.size&&!values.has(text))continue;
    if(!values.has(text))values.set(text,[]);
    values.get(text).push(dbs[member.s].label);
  }
  return [...values].map(([text,sources])=>({text,title:field.src?text:text+' · '+sources.join(', ')}));
}

let selectionRequest=0;
function syncPeopleScope(){
  const job=peopleJob;
  if(!job?.hasLinks||source>=0)return;
  const sources=selectedSources(),key=sources?.join(',')||'';
  if(job.selection===key)return;
  job.selection=key;job.summary=null;
  job.selecting=++selectionRequest;
  post({op:'peopleScope',request:job.selecting,sources});
}
function peopleScopeReady(d){
  if(d.request!==peopleJob?.selecting)return;
  peopleJob.selecting=null;peopleJob.summary=d.summary;
  if(d.summary)refreshPeopleSheet();
  else if(sheet)resumeOrder(sheet);
}
function refreshPeopleSheet(){
  if(!sheet||source>=0)return;
  const old=sheet,left=sheetFrame.scrollLeft,expanded=$('results').classList.contains('expandedSheet');
  // If the saved merge becomes available during a search, keep the clock
  // running from the user's last input through the merged answer.
  const previous=waiting&&inputStart==null&&measurement?.serial===serial?measurement:null;
  searchNow();
  if(previous&&measurement&&measurement!==previous){
    measurement.start=previous.start;measurement.delay=previous.delay;
    measurement.mergedDuringSearch=true;
  }
  if(!sheet)return;
  if(old.direct&&sheet.direct)setSheetTop(sheet,old.top/old.step*sheet.step);
  sheetFrame.scrollLeft=left;
  if(expanded)expandSheet(true);
}
