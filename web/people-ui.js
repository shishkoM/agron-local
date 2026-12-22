// Keep browsing and filtering available while a separate reader matches IDs.
// The UI keeps counts only. Transfer the linked positions to the search worker.
let peopleJob=null;
function sheetPeople(){return source<0?peopleJob?.summary:null}
function stopPeople(){
  peopleJob?.worker?.terminate();
  peopleJob=null;
}
function preparePeople(){
  const columns=maps.map(m=>m.number??null),key=JSON.stringify(columns);
  if(peopleJob?.tables===dbs&&peopleJob.key===key)return;
  if(peopleJob?.summary)post({op:'installPeople',index:null});
  stopPeople();
  if(columns.filter(c=>c!=null).length<2)return;
  const job=peopleJob={tables:dbs,key};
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
      if(d.tag!=='peopleReady')return;
      worker.terminate();job.worker=null;
      const {lines,removed}=d.index;
      if(lines===1){schedulePaint(sheet);return}
      executor.postMessage({op:'installPeople',anchors:d.anchors,index:{...d.index,columns,counts:d.counts}},[d.index.next.buffer]);
      job.summary={lines,removed};
      if(!sheet||source>=0)return;
      const old=sheet,left=sheetFrame.scrollLeft,expanded=$('results').classList.contains('expandedSheet');
      searchNow();
      if(!sheet)return;
      if(old.direct&&sheet.direct)setSheetTop(sheet,old.top/old.step*sheet.step);
      sheetFrame.scrollLeft=left;
      if(expanded)expandSheet(true);
    };
    const ports=columns.map((column,s)=>{
      if(column==null)return null;
      const {port1,port2}=new MessageChannel(),t=dbs[s];
      executor.postMessage({op:'autoSeed',s,id:t.fileId,label:t.label,port:port2},[port2]);
      return port1;
    });
    worker.postMessage({op:'buildPeople',ports,columns},ports.filter(Boolean));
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
function sheetText(field,{s,row}){
  if(field.src)return dbs[s].label;
  const idx=field.idx.get(s);
  if(field.mapped==='person')return displayName(row,maps[s]);
  return idx!=null?row[idx]??'':'';
}
function sheetValues(field,item){
  if(!item.members){
    const text=sheetText(field,item);
    return hasCellValue(text)?[{text,title:text}]:[];
  }
  // Keep the most complete spelling supplied by the sources, including
  // significant formatting, without inventing extra leading zeros.
  if(field.mapped==='number'){
    const forms=item.members.map(m=>sheetText(field,m));
    const text=forms.reduce((a,b)=>digits(a).length>=digits(b).length?a:b);
    return [{text,title:item.members.map((m,i)=>forms[i]+' · '+dbs[m.s].label).join('\n')}];
  }
  const values=new Map();
  for(const member of item.members){
    let text=sheetText(field,member);
    if(!text||/^null$/i.test(text))continue;
    if(!values.has(text))values.set(text,[]);
    values.get(text).push(dbs[member.s].label);
  }
  return [...values].map(([text,sources])=>({text,title:field.src?text:text+' · '+sources.join(', ')}));
}
