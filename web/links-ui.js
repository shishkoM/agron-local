// One scrollbar for the entire result. Only materialize the surrounding
// cards, including when the thumb moves straight to the last relative.
const linkBatch=32;
function openLinks(item,kind,back,restore=0,members=item.members||[item],sources=null,relationSources=null){
  stopLinks();
  const uid=++linkToken;
  const linkedMembers=members.filter(member=>member?.row&&member.s!=null).map(member=>({...member,map:maps[member.s]}));
  const targetSources=sources||linkedMembers.map(member=>member.s);
  const multi=linkedMembers.length>1||targetSources.length>1;
  const searchSources=relationSources||targetSources;
  const indexedSource=searchSources.length===1?searchSources[0]:(!multi?targetSources[0]:null);
  const indexed=indexedSource!=null&&sameLinkMap(dbs[indexedSource]?.accelerated?.relations,maps[indexedSource],kind==='building');
  const tableMode=!!viewPrefs.relationsTable;
  if(tableMode&&modal.open)modal.close();
  linkState={kind,item,back,uid,restore,indexed,total:0,started:performance.now(),cache:new Map(),nodes:new Map(),members:linkedMembers,sources:targetSources,relationSources:searchSources,home:item.home,table:tableMode};
  if(linkState.table){
    sheetMode=true;cardView=false;savePrefs();
    discardSheet();serial++;stopBusy();rows=[];count=0;index=0;
    linkState.main=true;
    // A relatives table is its own view, not a continuation of the previous search.
    $('q').value='';$('exact').checked=false;
    for(const input of $('dynamic').querySelectorAll('input'))input.value='';
    empty($('custom'));onlyFav=false;
    $('filters').hidden=true;
    const notice=$('notice');notice.replaceChildren(
      el('span',null,'תצוגת קרובים ושכנים — החיפוש הרגיל מושבת בתצוגה זו.'),
      btn('חזרה לטבלה המלאה','link',()=>{stopLinks();notice.hidden=true;reset()}));
    notice.dataset.relationMode='true';notice.hidden=false;
    createSheet(false);tabs();
    $('counter').textContent='…';
    $('live').textContent='טוען קרובים ושכנים בטבלה';
  }else{
  pop(relNames[kind]);
  const note=el('div','relContext');
  note.append(avatar(recordTitle(item),item.i));
  const right=el('div');
  right.append(textLine('b',recordTitle(item)),el('small',null,relNotes[kind]));
  note.append(right);body.append(note);
  const progress=el('div','row relstatus'),txt=el('span',null,linkProgress(linkState));
  txt.id='relProgress';txt.setAttribute('role','status');progress.append(el('div','spinner'),txt);
  const list=el('div','linkedList');list.id='linkList';
  list.append(progress);body.append(list);
  foot.append(btn('חזרה לרשומה','outlined',back,'right'),el('div','grow'),btn('ביטול חיפוש','link',back));
  }
  post({op:'search',link:kind,uid,item,items:linkedMembers,src:indexedSource??(multi?-1:targetSources[0]),sources:targetSources,relationSources:searchSources,home:item.home,people:!!peopleJob?.summary,maps,deep:true,limit:linkBatch,offset:0});
}
function linkProgress(state,d){
  const indexed=d?d.stats?.path==='relations':state.indexed;
  const count=d?.hits?' · '+num(d.hits)+' התאמות':'';
  if(indexed)return 'טוען מאינדקס הקשרים…'+count;
  const building=autoSource(autoJob)===state.item.s;
  const pct=d?.size?' · '+Math.min(100,Math.round(100*d.n/d.size))+'%':'';
  return (building?'אינדקס הקשרים בהכנה. סורק את הטבלה':'סורק את הטבלה ללא אינדקס קשרים מתאים')+pct+count;
}
function linkReply(d){
  const state=linkState,list=$('linkList');
  if(!state||d.uid!==state.uid)return;
  if(state.main){
    if(d.tag==='status'){$('live').textContent=linkProgress(state,d);return}
    if(d.tag==='error'){stopBusy();warning(d.text);return}
    if(!['found','relPreview'].includes(d.tag))return;
    const related=d.data||[];
    const same=(a,b)=>(a?.members||[a]).some(x=>(b?.members||[b]).some(y=>x.s===y.s&&x.i===y.i));
    rows=[state.item,...related.filter(x=>!same(x,state.item))];
    count=d.total||rows.length;
    state.sections=d.sectionCounts||[{kind:'self',label:'האדם עצמו',count:1}];
    waiting=false;stopBusy();
    $('counter').textContent=num(count);$('live').textContent='האדם שנבחר ו-'+num(Math.max(0,count-1))+' קרובים ושכנים';
    if(sheet){sheet.seed=rows.slice();sheet.cache.clear();sheet.n=count;sheet.complete=true;sheet.rebuild=true;updateExtent();}
    return;
  }
  if(!modal.open||!list)return;
  const {item,back}=state;
  if(d.tag==='status'){
    const t=$('relProgress');if(t)t.textContent=linkProgress(state,d);
    return;
  }
  if(d.tag==='page'){
    if(d.start!==state.request)return;
    state.request=null;
    if(!d.data.length){state.failed=true;toast('לא ניתן לקרוא את הרשומות.');return}
    state.cache.set(d.start,d.data);
    if(state.cache.size>6)state.cache.delete(state.cache.keys().next().value);
    paintLinks(state);return;
  }
  empty(list);
  foot.replaceChildren(btn('חזרה לרשומה','outlined',back,'right'),el('div','grow'));
  if(d.tag==='error'){state.failed=true;list.append(el('p',null,d.text));return}
  const pending=d.tag==='relPreview';state.done=!pending;
  if(d.total)state.first??=performance.now()-state.started;
  if(pending){
    const p=el('div','row kinProgress'),text=el('span',null,linkProgress(state,d));
    text.id='relProgress';text.setAttribute('role','status');
    p.append(el('div','spinner'),text);list.append(p);
    foot.append(btn('ביטול חיפוש','link',back));
  }else{
    const via=d.stats?.path;
    const method=via==='relations'?'אינדקס קשרים':via==='repeat'?'חיפוש חוזר':'סריקת הטבלה';
    const label=el('small','kinTime',method+' · '+elapsed(performance.now()-state.started)+
      (via==='relations'?' · נבדקו '+num(d.stats.inspected)+' רשומות':''));
    if(state.first!=null)label.title='תוצאה ראשונה תוך '+elapsed(state.first);
    list.append(label);
  }
  if(!d.total){
    const box=el('div','notfound');
    box.append(el('strong',null,'לא נמצאו רשומות תואמות בטבלה'),el('p',null,'הבדיקה תלויה בפרטים שתועדו בקובץ ובעמודות ששויכו.'));
    list.append(box);return;
  }
  const context=el('div','relmeta');
  const sourceLabels=[...new Set((item.members||[item]).map(member=>dbs[member.s]?.label).filter(Boolean))];
  context.append(el('span',null,(d.total===1?'התאמה אחת':num(d.total)+' התאמות')+(pending?' בינתיים':'')),textLine('small',sourceLabels.join(' · ')));
  state.sections=d.sectionCounts||null;
  if(state.sections){
    const summary=el('div','relmeta');
    summary.append(el('span',null,state.sections.map(x=>relNames[x.kind]+': '+num(x.count)).join(' · ')));
    list.append(summary);
  }
  state.total=pending?d.data.length:d.total;
  state.cache.set(0,d.data);state.nodes.clear();
  if(state.table){
    state.fields=sheetFields(dbs,maps,-1,state.sources).filter(f=>!f.src&&chosenColumn(f));
    const order=viewPrefs.columnOrder||[];
    const rank=f=>{const i=order.indexOf(f.key);return i<0?order.length:i};
    state.fields.sort((a,b)=>rank(a)-rank(b));
    const head=el('div','relationTableHead');
    for(const f of state.fields)head.append(el('strong',null,f.label));
    list.append(head);
  }
  const cards=state.cards=el('div','relationRows');
  cards.setAttribute('role','list');cards.setAttribute('aria-label',relNames[state.kind]);
  list.append(context,cards);
  state.step=Math.max(62,Math.ceil(parseFloat(getComputedStyle(body).fontSize)*4.6));
  state.height=Math.min(physicalLimit,state.step*state.total);
  cards.style.height=state.height+'px';
  if(!pending&&state.restore)body.scrollTop=state.restore;
  paintLinks(state);
}
function relationCard(state,entry,n){
  const box=el('div','relationRow');
  box.setAttribute('role','listitem');box.setAttribute('aria-posinset',n+1);
  box.setAttribute('aria-setsize',state.total);box.style.height=state.step+'px';
  if(!entry){box.classList.add('pendingRow');box.setAttribute('aria-busy','true');return box}
  if(state.sections){
    let start=0;
    for(const section of state.sections){
      if(section.count&&n===start){box.append(el('strong','relationSection',relNames[section.kind]));break}
      start+=section.count;
    }
  }
  const matches=rows.find(x=>(x.members||[x]).some(y=>y.s===entry.s&&y.i===entry.i));
  // Relative search may find the person in a different database than the
  // one selected for the main table. Use the table's merged identity and its
  // preferred home member for display, not the relation-search source row.
  const display=matches||entry;
  if(display.members)prioritizeHome(display);
  const displayMember=display.homeMembers?.[0]||display.members?.[0]||display;
  const displayMap=maps[displayMember.s],t=recordTitle(display);
  if(state.table){
    const line=el('div','relationTableRow');
    line.tabIndex=0;line.setAttribute('role','button');
    const open=()=>details(-1,display,()=>openLinks(state.item,state.kind,state.back,body.scrollTop,state.members,state.sources,state.relationSources));
    line.onclick=open;line.onkeydown=e=>{if(e.key==='Enter')open()};
    for(const f of state.fields){
      const cell=el('span',null,sheetValues(f,display).map(x=>x.text).join(' / '));
      cell.title=f.label;line.append(cell);
    }
    box.append(line);return box;
  }
  const b=btn('','relcard',()=>{
    const restore=body.scrollTop;
    details(-1,display,()=>openLinks(state.item,state.kind,state.back,restore,state.members,state.sources,state.relationSources));
  });
  const info=el('div','relName');info.append(textLine('b',t));
  const sub=home(displayMember.row,displayMap,itemHome(displayMember,displayMap));
  if(sub&&sub!==t)info.append(textLine('small',sub));
  b.title=[t,sub].filter(Boolean).join(' · ');
  b.append(avatar(t,entry.i),info,el('div','grow'),icon('left'));box.append(b);
  return box;
}
function paintLinks(state){
  if(!state?.cards||linkState!==state||state.failed)return;
  const {cards,step,total,height,nodes,cache}=state;
  const physical=Math.max(0,body.getBoundingClientRect().top-cards.getBoundingClientRect().top);
  const range=Math.max(1,height-body.clientHeight);
  const top=physical+Math.min(1,physical/range)*(total*step-height);
  const first=Math.max(0,Math.floor(top/step)-4),end=Math.min(total,Math.ceil((top+body.clientHeight)/step)+5);
  for(const [n,r] of nodes)if(n<first||n>=end){r.node.remove();nodes.delete(n)}
  let next=null;
  for(let n=end-1;n>=first;n--){
    const start=n-n%linkBatch,entry=cache.get(start)?.[n-start];
    let r=nodes.get(n);
    if(!r||r.entry!==entry){
      r?.node.remove();
      const node=relationCard(state,entry,n);
      cards.insertBefore(node,next);r={node,entry};nodes.set(n,r);
    }
    r.node.style.top=Math.round(n*step-top+physical)+'px';
    next=r.node;
  }
  if(state.request!=null)return;
  for(let start=first-first%linkBatch;start<end;start+=linkBatch){
    if(cache.has(start))continue;
    state.request=start;
    post({op:'page',link:state.kind,uid:state.uid,start,limit:linkBatch});
    break;
  }
}
body.addEventListener('scroll',()=>paintLinks(linkState),{passive:true});
new ResizeObserver(()=>paintLinks(linkState)).observe(body);
