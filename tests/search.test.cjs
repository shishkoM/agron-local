const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const read=f=>fs.readFileSync(path.join(__dirname,'..',f),'utf8');
const ctx=vm.createContext({TextDecoder,TextEncoder,performance,setTimeout,clearTimeout,console});
vm.runInContext(['common','codec','fast-index','search'].map(name=>read('web/'+name+'.js')).join('\n'),ctx);
test('name, city and free text filter one record together',()=>{
  const m=ctx.infer(['first_name','שם משפחה','city','notes']);
  const match=ctx.makeTest({qs:{first:'בדיקה',city:'צפון',all:'רשומה כחולה'},custom:[]},m);
  assert.equal(match(['בדיקה','כחולה','צפון','רשומה']),true);
  assert.equal(match(['בדיקה','כחולה','דרום','רשומה']),false);
  assert.equal(match(['בדיקה','ירוקה','צפון','רשומה']),false);
});
test('packed and sparse results retain the source row across boundaries',async()=>{
  const calls=[];
  ctx.collections=[{keySQL:'rowid'},{}];
  ctx.portion=async(t,at,n)=>{calls.push(n);return Array.from({length:n},(_,i)=>[String(at+i)])};
  const hits=[{s:0,n:4,pos:0,begin:0,offsets:[1,3,7000,8191]},{s:1,n:100,pos:0,begin:4}];
  const data=await ctx.page(hits,1,6);
  assert.deepEqual(Array.from(data,r=>[r.s,r.i]),[[0,3],[0,7000],[0,8191],[1,0],[1,1],[1,2]]);
  assert.ok(Math.max(...calls)<=3);
});
test('index intersections are exact beyond the 16-bit row boundary',async()=>{
  const length=150000;
  const expected=Array.from({length},(_,i)=>i).filter(i=>i%7===2&&i%11===4);
  const segments=[{start:0,n:81920},{start:81920,n:68080}];
  const cache=new Map();
  for(const seg of segments){
    seg.parts={};
    for(const [id,div,rem] of [[0,7,2],[1,11,4]]){
      const part=seg.parts[id]={};
      const vals=[];
      for(let i=0;i<seg.n;i++)if((i+seg.start)%div===rem)vals.push(i);
      cache.set(part,{names:['yes','no'],values:vals});
    }
  }
  const local=vm.createContext({TextDecoder,TextEncoder,batchSize:1024});
  vm.runInContext(read('web/fast-index.js'),local);
  local.readMatching=(idx,seg,q)=>{
    const mask=new Uint32Array(Math.ceil(seg.n/32));
    for(const i of idx.cache.get(seg.parts[q.group]).values)mask[i>>>5]|=1<<(i&31);
    return mask;
  };
  const t={indexFile:{file:{},meta:{segments},cache}};
  const actual=[];
  for await(const block of local.indexedBlocks(t,{required:[],tests:[{group:0},{group:1}]}))
    for(const i of block.chosen||[])actual.push(block.pos+i);
  assert.deepEqual(actual,expected);
});
test('desktop entrypoint, local bundle and virtual table',()=>{
  const native=read('desktop/launch_windows.go'),page=read('desktop/agron-local.html');
  assert.match(native,/CreateWindowExW/);
  assert.doesNotMatch(native,/ShellExecute|exec\.Command/);
  assert.match(page,/let sheetMode=true/);
  assert.ok(!page.includes('@@work@@'));
  assert.equal(page.match(/<\/script>/gi).length,2);
  assert.doesNotMatch(page,/<(?:link|script|img)\b[^>]*(?:src|href)="https?:/i);
  const exe=fs.readFileSync(path.join(__dirname,'..','dist','Agron-Portable.exe'));
  const pe=exe.readUInt32LE(0x3c);
  assert.equal(exe.readUInt16LE(pe+4),0x8664);
  assert.equal(exe.readUInt16LE(pe+24+68),2);
});

function peopleFixture(tables){
  const messages=[];
  const db=vm.createContext({TextDecoder,TextEncoder,performance,setTimeout,clearTimeout,
    navigator:{deviceMemory:4},FileReaderSync:class{},VFS:{Base:class{}},
    postMessage:d=>messages.push(d),collections:tables.map(t=>({...t,count:t.rows.length}))});
  vm.runInContext(['common','disk','speed','relations','fast-index','people','columns','order','search','people-ui'].map(name=>read('web/'+name+'.js')).join('\n'),db);
  db.dbs=tables;
  db.maps=tables.map(t=>db.infer(t.cols));
  const ids=[],starts=[],columns=db.maps.map(m=>m.number),counts=[];
  tables.forEach(({rows},s)=>{
    starts.push(ids.length);
    if(columns[s]==null)return;
    counts[s]=rows.length;
    for(const row of rows)ids.push(db.identityNumber(row[columns[s]]));
  });
  const index={...db.linkPeople(Uint32Array.from(ids),starts),columns,counts};
  db.installPeople(index);
  const search=async (qs,options={})=>{
    await db.search({src:-1,people:true,sheet:true,deep:true,limit:20,custom:[],maps:db.maps,qs,...options},0);
    const found=messages.at(-1);
    assert.equal(found.tag,'found');
    return found;
  };
  return {db,index,search};
}

test('family lookup expands a single card identity into linked source rows',async()=>{
  const cols=['tz','first_name','father_tz','mother_tz','spouse_tz','children'];
  const tables=[
    {label:'אגרון',cols,rows:[
      ['340','הנבחר','','','',''],
      ['700','אח במאגר א','500','','','']
    ]},
    {label:'מאגר שני',cols,rows:[
      ['340','הנבחר','500','','',''],
      ['700','אח במאגר ב','500','','','']
    ]}
  ];
  const {db}=peopleFixture(tables);
  const item={s:0,i:0,row:tables[0].rows[0]};
  const messages=[];
  db.postMessage=d=>messages.push(d);
  await db.search({src:-1,sources:[0,1],items:[item],item,link:'siblings',maps:db.maps,
    deep:true,limit:20,offset:0,custom:[],qs:{},favs:[]},0);
  const found=messages.at(-1);
  assert.equal(found.tag,'found');
  assert.equal(found.total,1);
  assert.deepEqual(Array.from(found.data[0].members,m=>[m.s,m.i]),[[0,1],[1,1]]);
});

test('family lookup includes the selected source when it is missing from a multi-source card',async()=>{
  const tables=[
    {label:'מקור א',cols:['tz','first_name'],rows:[['340','הנבחר']]},
    {label:'מקור ב',cols:['tz','first_name'],rows:[['340','הנבחר']]},
    {label:'מקור משפחה',cols:['tz','first_name','father_tz','mother_tz','spouse_tz','children'],rows:[
      ['340','הנבחר','500','600','',''],
      ['500','אב במאגר המשפחה','','','','340'],
      ['600','אם במאגר המשפחה','','','','340']
    ]}
  ];
  const {db}=peopleFixture(tables);
  const items=[{s:0,i:0,row:tables[0].rows[0]},{s:1,i:0,row:tables[1].rows[0]}];
  const messages=[];
  db.postMessage=d=>messages.push(d);
  await db.search({src:-1,sources:[2],items,item:items[0],link:'parents',maps:db.maps,
    deep:true,limit:20,offset:0,custom:[],qs:{},favs:[]},0);
  const found=messages.at(-1);
  assert.equal(found.tag,'found');
  assert.equal(found.total,2);
  assert.deepEqual(Array.from(found.data,m=>[m.s,m.i]),[[2,1],[2,2]]);
});

test('only mapped numeric identities link, never a name, a row key or a placeholder',async()=>{
  for(const bad of ['',null,'000-00','-1','?','not known','0123456789','3.14'])assert.equal(ctx.identityNumber(bad),0);
  assert.equal(ctx.identityNumber(' 012-345 678 '),12345678);
  const {db,index}=peopleFixture([
    {cols:['id','tz','name'],rows:[['1','12345678','Demo'],['2','','Demo'],['3','0','Demo'],['4','12345678','Demo']]},
    {cols:['id','name'],rows:[['12345678','Demo']]},
    {cols:['id','תעודת זהות','name'],rows:[['9','012345678','Example'],['2','','Demo'],['3','000','Demo'],['4','99999999','Demo']]}
  ]);
  assert.deepEqual(index.removed,[0,0,1]);
  const items=await db.browseWindow({src:-1,people:true,start:0,limit:12});
  assert.equal(items.length,8);
  assert.deepEqual(Array.from(items[0].members,m=>[m.s,m.i]),[[0,0],[2,0]]);
  assert.ok(items.slice(1).every(r=>!r.members));
  assert.equal((await db.browseWindow({src:2,start:0,limit:12})).length,4);
});
test('identical and missing values collapse, distinct values and source details stay ordered',async()=>{
  const tables=[
    {label:'one',cols:['tz','city','phone'],rows:[['12345678','North','']]},
    {label:'two',cols:['עיר','תז','phone'],rows:[['South','012345678','555']]},
    {label:'three',cols:['tz','city','phone'],rows:[['012-345-678','North','555']]}
  ];
  const {db,search}=peopleFixture(tables);
  const {total,data}=await search({city:'South'});
  assert.equal(total,1);
  const item=data[0];
  assert.deepEqual(Array.from(item.members,m=>m.s),[0,1,2]);
  const values=mapped=>Array.from(db.sheetValues({mapped,idx:new Map(db.maps.map((m,s)=>[s,m[mapped]]))},item),v=>v.text);
  assert.deepEqual(values('city'),['North','South']);
  assert.deepEqual(values('phone'),['555']);
  assert.deepEqual(values('number'),['12345678']);
  assert.deepEqual(Array.from(db.sheetValues({src:true},item),x=>x.text),['one','two','three']);
  assert.equal(tables[0].rows[0][0],'12345678');
  const fav=await search({},{onlyFav:true,favs:['0:0','1:0']});
  assert.equal(fav.total,1);
  assert.equal(fav.data[0].members.length,3);
  assert.equal((await search({city:'South'},{onlyFav:true,favs:['0:0']})).total,1);
});
test('full-name-only sources split at the final word, preserving multi-word given names',()=>{
  const tables=[
    {label:'Elector',cols:['tz','fullname'],rows:[['12345678','משה חיים כהן']]},
    {label:'Archive',cols:['tz','first_name','last_name'],rows:[['012345678','משה חיים','כהן']]}
  ];
  const {db}=peopleFixture(tables);
  const item={members:[{s:0,i:0,row:tables[0].rows[0]},{s:1,i:0,row:tables[1].rows[0]}]};
  const names=db.nameParts(item);
  assert.equal(names.first,'משה חיים');
  assert.equal(names.current,'כהן');
  assert.equal(names.full,'משה חיים כהן');
  assert.deepEqual(Array.from(names.previous),[]);
});
test('structured split-name source overrides a conflicting split inferred from a full-name source',()=>{
  const tables=[
    {label:'Elector',cols:['tz','fullname'],rows:[['12345678','משה חיים כהן']]},
    {label:'Archive',cols:['tz','first_name','last_name'],rows:[['012345678','משה','חיים כהן']]}
  ];
  const {db}=peopleFixture(tables);
  const item={members:[{s:0,i:0,row:tables[0].rows[0]},{s:1,i:0,row:tables[1].rows[0]}]};
  const names=db.nameParts(item);
  assert.equal(names.first,'משה');
  assert.equal(names.current,'חיים כהן');
  assert.equal(names.full,'משה חיים כהן');
  assert.deepEqual(Array.from(names.previous),[]);
});
test('structured source identifies only the given-name boundary while Elector supplies current surname',()=>{
  const tables=[
    {label:'Elector',cols:['tz','fullname'],rows:[['12345678','משה חיים כהן']]},
    {label:'Archive',cols:['tz','first_name','last_name'],rows:[['012345678','משה חיים','לוי']]}
  ];
  const {db}=peopleFixture(tables);
  const item={members:[{s:0,i:0,row:tables[0].rows[0]},{s:1,i:0,row:tables[1].rows[0]}]};
  const names=db.nameParts(item);
  assert.equal(names.first,'משה חיים');
  assert.equal(names.current,'כהן');
  assert.equal(names.full,'משה חיים כהן - לוי');
  assert.deepEqual(Array.from(names.previous),['לוי']);
});
test('identical current and earlier surnames appear once in cards and tables',()=>{
  const tables=[
    {label:'Elector',cols:['tz','first_name','last_name'],rows:[['12345678','ישראל','כהן']]},
    {label:'ארכיון',cols:['tz','first_name','last_name'],rows:[['012345678','ישראל','כהן']]}
  ];
  const {db}=peopleFixture(tables);
  const item={members:[{s:0,i:0,row:tables[0].rows[0]},{s:1,i:0,row:tables[1].rows[0]}]};
  const names=db.nameParts(item);
  assert.equal(names.full,'ישראל כהן');
  assert.deepEqual(Array.from(names.previous),[]);
  const field=mapped=>({mapped,idx:new Map(db.maps.map((m,s)=>[s,m[mapped]]))});
  assert.deepEqual(Array.from(db.sheetValues(field('person'),item),x=>x.text),['ישראל כהן']);
  assert.deepEqual(Array.from(db.sheetValues(field('last'),item),x=>x.text),['כהן']);
  assert.deepEqual(Array.from(db.sheetValues(field('former'),item),x=>x.text),[]);
});
test('generated and stored former surnames share the official former-name column',()=>{
  const tables=[
    {label:'Elector',cols:['tz','first_name','last_name'],rows:[['12345678','ישראל','כהן']]},
    {label:'ארכיון',cols:['tz','first_name','last_name','former_name'],rows:[['012345678','ישראל','לוי','ברק']]}
  ];
  const {db}=peopleFixture(tables);
  const item={members:[{s:0,i:0,row:tables[0].rows[0]},{s:1,i:0,row:tables[1].rows[0]}]};
  const fields=db.sheetFields(tables,db.maps,-1);
  const former=fields.filter(field=>field.mapped==='former');
  assert.equal(former.length,1);
  assert.equal(former[0].label,'משפחה קודמת');
  assert.deepEqual(Array.from(db.sheetValues(former[0],item),x=>x.text),['לוי - ברק']);
});
test('stored former surname is not repeated when it matches the generated former surname',()=>{
  const tables=[
    {label:'Elector',cols:['tz','first_name','last_name'],rows:[['12345678','ישראל','כהן']]},
    {label:'ארכיון',cols:['tz','first_name','last_name','former_name'],rows:[['012345678','ישראל','לוי','לוי']]}
  ];
  const {db}=peopleFixture(tables);
  const item={members:[{s:0,i:0,row:tables[0].rows[0]},{s:1,i:0,row:tables[1].rows[0]}]};
  const former=db.sheetFields(tables,db.maps,-1).find(field=>field.mapped==='former');
  assert.deepEqual(Array.from(db.sheetValues(former,item),x=>x.text),['לוי']);
});
test('a genuinely different earlier surname appears once in the former-name field',()=>{
  const tables=[
    {label:'Elector',cols:['tz','first_name','last_name'],rows:[['12345678','ישראל','כהן']]},
    {label:'ארכיון',cols:['tz','first_name','last_name'],rows:[['012345678','ישראל','לוי']]}
  ];
  const {db}=peopleFixture(tables);
  const item={members:[{s:0,i:0,row:tables[0].rows[0]},{s:1,i:0,row:tables[1].rows[0]}]};
  assert.equal(db.nameParts(item).full,'ישראל כהן - לוי');
  const field={mapped:'former',idx:new Map()};
  assert.deepEqual(Array.from(db.sheetValues(field,item),x=>x.text),['לוי']);
});
test('non-adjacent matches stay merged across windows, repeat and full rescans after narrowing',async()=>{
  const n=8231;
  const table=offset=>({cols:['tz','city'],rows:Array.from({length:n},(_,j)=>[String(23000000+(offset?n-j:j)),offset?'North East':'North'])});
  const {db,search}=peopleFixture([table(0),table(1)]);
  const direct=await db.browseWindow({src:-1,people:true,start:n-2,limit:64});
  assert.deepEqual(Array.from(direct,r=>[r.s,r.i,r.members?.[1].i]),[[0,n-2,2],[0,n-1,1],[1,0,undefined]]);
  const result=await search({city:'North'});
  assert.equal(result.total,n+1);
  assert.equal(result.capped,false);
  assert.equal(result.data[1].members[1].i,n-1);
  const window=await vm.runInContext('page(results,8190,5)',db);
  assert.deepEqual(Array.from(window,r=>r.members[1].i),[41,40,39,38,37]);
  assert.equal((await search({city:'North'})).total,n+1);
  assert.equal((await search({city:'North'},{sheet:false})).total,n*2);
  assert.equal((await search({city:'North'},{src:1})).total,n);
  const small=peopleFixture([{cols:['tz','city'],rows:[['123','North']]},{cols:['tz','city'],rows:[['0123','North East']]}]);
  assert.equal((await small.search({city:'North'})).total,1);
  const narrowed=await small.search({city:'North East'});
  assert.notEqual(narrowed.stats.path,'narrow'); // merged-source refinement must rescan all linked members
  assert.equal(narrowed.total,1);
  assert.equal(narrowed.data[0].members.length,2);
});
test('a short complete result is merged before the background reader finishes',()=>{
  const ui=vm.createContext({sheet:{cache:new Map()},source:-1,measureSheet:()=>{},
    dbs:[{label:'one'},{label:'two'}],maps:[{number:0},{number:1}]});
  vm.runInContext(read('web/common.js')+'\n'+read('web/people-ui.js')+'\npeopleJob={worker:true}',ui);
  const data=[{s:0,i:1,row:['12345678']},{s:1,i:3,row:['9','012345678']}];
  const incomplete={data,total:30};
  ui.mergeShortSearch(incomplete);
  assert.equal(incomplete.total,30);
  assert.equal(data[0].members,undefined);
  const complete={data,total:2};
  ui.mergeShortSearch(complete);
  assert.equal(complete.total,1);
  assert.equal(ui.sheet.people.lines,2);
  const field={mapped:'number',idx:new Map([[0,0],[1,1]])};
  assert.equal(ui.sheetValues(field,complete.data[0])[0].text,'12345678');
});
test('column detection includes late linked values, excludes non-matches, and treats zero as data',async()=>{
  assert.ok(ctx.hasCellValue('0'));
  assert.ok(ctx.hasCellValue(0));
  for(const v of [null,undefined,'','  ',' NULL '])assert.equal(ctx.hasCellValue(v),false);
  const a={cols:['tz','city'],rows:[['76543210','North'],['77777777','South']]};
  const b={cols:['tz','notes'],rows:Array.from({length:5000},(_,i)=>[String(80000000+i),''])};
  b.rows[0]=['77777777','irrelevant'];b.rows[4999]=['076543210','only at the end'];
  const {db,search}=peopleFixture([a,b]);
  await search({city:'North'});
  const selection=vm.runInContext('columnSelection(results,[{s:1}]).get(1)',db);
  const values=[];
  for await(const {data} of db.selectedBlocks({...b,selection:db.packedSelection(selection)},[1]))values.push(...data.map(row=>row[1]));
  assert.deepEqual(values,['only at the end']);
});
test('name markers use explicit gender values and omit unknown data',()=>{
  for(const [key,letter] of [['זכר','ז'],['נקבה','נ'],['M','ז'],['Female','נ'],['',''],['unknown',''],['2','']])
    assert.equal(ctx.genderLetter(key),letter);
  assert.equal(ctx.infer(['first_name','מין']).gender,1);
});
test('the continuous relationship list can seek to the final record and back',()=>{
  const sent=[];
  const ui=vm.createContext({body:{clientHeight:400,addEventListener(){},getBoundingClientRect:()=>({top:0})},
    ResizeObserver:class{observe(){}},post:d=>sent.push(d)});
  vm.runInContext(read('web/links-ui.js'),ui);
  ui.relationCard=()=>({style:{},remove(){}});
  let top=0;
  const state=ui.linkState={kind:'kids',uid:5,total:243,step:70,height:243*70,nodes:new Map(),
    cards:{getBoundingClientRect:()=>({top:-top}),insertBefore(){}},cache:new Map([[0,Array.from({length:32},(_,i)=>({i}))]])};
  ui.paintLinks(state);
  assert.equal(state.nodes.get(0).entry.i,0);
  top=state.height-ui.body.clientHeight;ui.paintLinks(state);
  const request=sent.at(-1);
  assert.equal(request.start,224);
  state.cache.set(request.start,Array.from({length:19},(_,i)=>({i:i+request.start})));
  state.request=null;ui.paintLinks(state);
  assert.equal(state.nodes.get(242).entry.i,242);
  assert.ok(state.nodes.size<32);
  top=0;ui.paintLinks(state);
  assert.equal(state.nodes.get(0).entry.i,0);
});

function companionContext(){
  const db=vm.createContext({TextDecoder,TextEncoder,Blob,crypto:require('node:crypto').webcrypto,
    navigator:{deviceMemory:4},problem:s=>{throw new Error(s)},readBytes:(file,a,b)=>file.bytes.slice(a,b),
    ...require('fflate')});
  vm.runInContext(['common','archive','codec','relations','free-index','fast-index','people','order','search'].map(name=>read('web/'+name+'.js')).join('\n'),db);
  return db;
}

test('native batch indexes avoid duplicate idle JavaScript warmups',()=>{
  const db=companionContext(),scheduled=[],primed=[];
  Object.assign(db,{
    collections:[],streaming:false,readingLinks:false,writingIndex:null,
    prepareNumberPool:()=>null,warmDigits:()=>{},
    setTimeout:fn=>{scheduled.push(fn);return scheduled.length},
    primeTerms:idx=>{primed.push(idx);idx.readAhead=null}
  });
  const make=nativeBatch=>({indexFile:{
    file:{localBase:'local/',nativeBatch},
    meta:{compact:2,segments:[{start:0,n:4,parts:{}}],ids:[]}
  }});
  const native=make(true),fallback=make(false);
  db.collections=[native,fallback];
  db.warmWords();
  assert.equal(native.indexFile.warmed,undefined);
  assert.equal(fallback.indexFile.warmed,true);
  assert.equal(scheduled.length,1);
  scheduled[0]();
  assert.deepEqual(primed,[fallback.indexFile]);
});

test('native word batches do not disable numeric fallback warmup',()=>{
  const db=companionContext();
  const nativeBoth={meta:{compact:2},file:{localBase:'local/',nativeBatch:true,nativeDigits:true}};
  const nativeWordsOnly={meta:{compact:2},file:{localBase:'local/',nativeBatch:true,nativeDigits:false}};
  const jsOnly={meta:{compact:2},file:{localBase:'local/',nativeBatch:false,nativeDigits:false}};
  assert.equal(db.needsJavaScriptWordWarmup(nativeBoth),false);
  assert.equal(db.needsJavaScriptDigitWarmup(nativeBoth),false);
  assert.equal(db.needsJavaScriptWordWarmup(nativeWordsOnly),false);
  assert.equal(db.needsJavaScriptDigitWarmup(nativeWordsOnly),true);
  assert.equal(db.needsJavaScriptWordWarmup(jsOnly),true);
  assert.equal(db.needsJavaScriptDigitWarmup(jsOnly),true);
});
async function companion(blob){
  return {size:blob.size,bytes:new Uint8Array(await blob.arrayBuffer())};
}
test('saved people require the same ordered source fingerprints, mappings, counts and valid rings',async()=>{
  const db=companionContext();
  const tables=[{identity:'left',count:2},null,{identity:'right',count:2}];
  const key=await db.peopleIdentity(tables,[2,null,0]);
  assert.notEqual(key,await db.peopleIdentity(tables,[0,null,0]));
  assert.notEqual(key,await db.peopleIdentity([...tables].reverse(),[2,null,0]));
  const counts=[2,null,2];
  const pack=async next=>companion(db.packPositions({kind:'people',identity:key,counts,total:4},new Uint8Array(Uint32Array.from(next).buffer)));
  const file=await pack([4,0,0,1]);
  assert.equal(db.restorePeople(file,'stale',tables),undefined);
  const {index}=db.restorePeople(file,key,tables);
  assert.deepEqual(Array.from(index.next),[4,0,0,1]);
  assert.deepEqual(Array.from(index.removed),[0,0,1]);
  assert.equal(index.lines,2);
  for(const next of [[1,0,0,1],[4,0,0,0],[4,0,0,3],[0,0,1,0],[5,0,0,1]]){
    const bad=await pack(next);
    assert.throws(()=>db.restorePeople(bad,key,tables));
  }
  tables[0].count=3;
  assert.throws(()=>db.restorePeople(file,key,tables));
  tables[0].count=2;
  file.bytes[8]^=2;
  assert.throws(()=>db.restorePeople(file,key,tables));
});
test('the numeric index preserves prefix, exact and leading-zero matching',()=>{
  const db=companionContext();
  for(const q of ['0','00','0001','1','12','0012','812','0812','123456789']){
    for(const exact of [true,false])for(const compat of [true,false]){
      const ranges=db.numberRanges(q,compat&&!exact);
      const check=db.makeTest({compat,exact,custom:[],qs:{number:q}},{number:0});
      for(const v of ['0','00','01','12','1200','0012','00123','0081200','0812','812','123456789']){
        const key=Number('1'+v);
        assert.equal(ranges.some(([a,b])=>key>=a&&key<=b),check([v]),JSON.stringify({q,v,compat,exact}));
      }
    }
  }
});
test('name tokens cover composed names and missing mappings skip only impossible matches',()=>{
  const db=companionContext();
  const m={first:1,last:0},meta={ids:[0,1],nameColumns:db.nameMapping(m)};
  const plan=db.persistentPlan({indexFile:{meta}},{qs:{person:'דוגמה בדיקה'},custom:[]},m);
  assert.equal(plan.required.length,2);
  assert.ok(plan.tests.some(t=>t.verify));
  assert.equal(db.lacksField({person:'דוגמה'},m),false);
  assert.equal(db.lacksField({city:'בדיקה'},m),true);
  assert.equal(db.lacksField({all:'בדיקה'},m),false);
  assert.equal(db.lacksField({age:'20'},{born:0}),false);
  assert.equal(db.lacksField({house:'3'},{min:0,max:1}),false);
});
test('sort uses the first nonblank member, numeric order, and the same merged rows after filtering',async()=>{
  const tables=[
    {cols:['tz','city'],rows:[['123',''],['456','עיר10'],['789','']]},
    {cols:['tz','city'],rows:[['456','עיר1'],['0123','עיר2'],['999','עיר7']]}
  ];
  const {db,search}=peopleFixture(tables);
  const msg={src:-1,people:true,kind:'city',ids:[[1],[1]],maps:db.maps,direct:true,request:1,n:4};
  await db.sortSheet(msg,0);
  const view=async desc=>Array.from(await db.sortedWindow({order:1,start:0,limit:4,desc}),r=>r.row[0]);
  assert.deepEqual(await view(false),['123','999','456','789']);
  assert.deepEqual(await view(true),['456','999','123','789']);
  const filtered=await search({city:'עיר2'});
  await db.sortSheet({...msg,n:filtered.total,direct:false},0);
  assert.deepEqual(await view(false),['123']);
  const c=companionContext(),layout=db.orderLayout(msg);
  const pack=order=>companion(c.packPositions({kind:'order',identity:'key',total:4,filled:3},
    new Uint8Array(Uint32Array.from(order).buffer)));
  assert.deepEqual(Array.from(c.readOrder(await pack([0,5,1,2]),'key',layout).order),[0,5,1,2]);
  for(const positions of [[0,5,1,1],[0,3,1,2],[0,5,1,6]]){
    const file=await pack(positions);
    assert.throws(()=>c.readOrder(file,'key',layout));
  }
});
test('a single bucket page serves parent lookups across multiple large link segments',async()=>{
  const db=companionContext(),parts=[];
  const out={size:0,linkDirs:[],async write(data){this.size+=data.length;parts.push(data)}};
  const m={key:0,parent1:1};
  const segments=[];
  for(let s=0;s<3;s++){
    const builder=vm.runInContext('new RelationBuilder({key:0,parent1:1})',db);
    for(let i=0;i<10000;i++)builder.addRow([String(10+i+s*10000),i===9000+s?'7':String(15+i)],i);
    segments.push({n:10000,links:await builder.store(out)});
  }
  const linkDirs=await db.storeLinkDirs(out);
  const file=await companion(new Blob(parts));
  const reads=[];
  db.readBytes=(f,a,b)=>{reads.push(b-a);return f.bytes.slice(a,b)};
  const idx={meta:{segments,linkDirs},file,cache:new Map(),used:0};
  const wanted=db.relevantLinks({item:{row:['7','']},link:'kids'},m);
  for(let s=0;s<3;s++)assert.ok(db.relationRows(idx,segments[s],wanted).includes(9000+s));
  assert.equal(reads.length,4);
  assert.ok(reads[0]<1024);
});

test('packed vectors preserve large jumps, high bits and final partial pages',()=>{
  const db=companionContext();
  for(const n of [0,1,255,256,257,4097]){
    const values=Uint32Array.from({length:n},(_,i)=>[0,1,0xffffffff,0x80000000,i,i*i][i%6]);
    const packed=db.packVector(values);
    assert.deepEqual(Array.from(db.unpackVector(packed,n)),Array.from(values));
    if(n)assert.throws(()=>db.unpackVector(packed.slice(0,-1),n));
  }
});

test('compact free search agrees with scanning for mixed words, phone aliases and digit fragments',async()=>{
  const db=companionContext();
  const rows=[
    ['1','001234567','עיר65','בדיקה','דוגמה34 שם','+972-50-111-2222','2000-06-01','test@example.org'],
    ['2','712345678','עיר6','אחר','מלה ארוכה','03-1234567','1988-06-01','משהו'],
    ['3','061211111','צפון','בדיקה','שדה נוסף','','','עיר65'],
    ['4','000000010','דרום','אחר','כותרת','','2000-07-02','שם']
  ];
  const m=db.infer(['id','tz','city','first_name','fullname','phone','birth_date','notes']);
  const ids=[m.city,m.first,m.person],parts=[];
  const out={size:0,lex:[],shared:new Map(),write(b){parts.push(b);this.size+=b.length}};
  const Segment=vm.runInContext('IndexSegment',db);
  const builder=new Segment(0,ids,true,null,false,m.phone,m);
  builder.append(rows,rows[0].length);
  const seg=await builder.store(out),file=await companion(new Blob(parts));
  db.gatherRanges=(f,jobs)=>{for(const job of jobs)job.apply(f.bytes.slice(job.at,job.at+job.n))};
  const meta={version:2,numeric:true,compact:1,total:rows.length,ids,lex:out.lex,segments:[seg],phoneColumn:m.phone,numberColumn:m.number,nameColumns:db.nameMapping(m)};
  const idx={file,meta,cache:new Map(),used:0},table={indexFile:idx};
  for(const term of ['עיר65','עיר6','עיר65 בדיקה','דוגמה34','2000-06','00','7124','001234567',
      '0501112222','test@example.org','0','בדיקה','שם','עיר65','חסר']){
    const msg={qs:{all:term},custom:[],compat:true};
    const plan=db.persistentPlan(table,msg,m);
    const test=db.makeTest(msg,m);
    const [state]=db.intersectBatch(idx,[seg],plan);
    assert.equal(state.verify,false);
    assert.deepEqual(rows.map((_,i)=>!state.none&&!!(state.mask[0]&(1<<i))),rows.map(row=>test(row)),term);
  }
});

test('a projection keeps non-adjacent matches and never exposes a hidden group head',()=>{
  const db=companionContext();
  const full={...db.linkPeople(new Uint32Array([7,8,7,9,7,10,7,9]),[0,2,4,6]),
    columns:[0,0,0,0],counts:[2,2,2,2]};
  const copy=full.next.slice(),view=db.projectPeople(full,[1,3]);
  assert.deepEqual([...view.next],[3,4,1,2]);
  assert.deepEqual([...view.removed],[0,0,0,2]);
  assert.deepEqual([...view.columns],[null,0,null,0]);
  assert.deepEqual(full.next,copy);
  assert.equal(db.projectPeople(full,[2]),null);
});

test('age uses birthdays and death dates, ignoring outdated stored values',()=>{
  const db=companionContext(),m=db.infer(['birth_date','death_date','age']);
  const now=new Date(2026,0,1,8);
  assert.equal(db.calculatedAge(['2026-01-01','','90'],m,now),'0');
  assert.equal(db.calculatedAge(['01/01/2000','','90'],m,now),'26');
  assert.equal(db.calculatedAge(['02/01/2000','','90'],m,now),'25');
  assert.equal(db.calculatedAge(['02/01/2000','01/01/2020','90'],m,now),'19');
  for(const bad of ['','2026-02-30','2025-12','2028-01-01'])assert.equal(db.calculatedAge([bad,'','90'],m,now),'');
  const test=db.makeTest({qs:{age:'19'},compat:true,custom:[]},m);
  assert.equal(test(['02/01/2000','01/01/2020','90']),true);
  assert.equal(test(['','', '19']),false);
});

test('existing indexes skip banner positions across segments and keep a normal ID 2',async()=>{
  const db=companionContext();
  assert.equal(db.creditRow(['2','000000002'],1),false);
  assert.equal(db.creditRow(['10','---- Created By @theisraelisbot @the_israelis ----'],1),true);
  const omit=[1,3],segments=[{start:0,n:3},{start:3,n:2}];
  assert.deepEqual([0,1,2,3,4].map(i=>db.logicalRow(omit,i)),[0,-1,1,-1,2]);
  const matches=[];
  db.intersectBatch=(_,batch)=>batch.map(seg=>({seg,mask:[0b110]}));
  for await(const b of db.indexedBlocks({indexFile:{meta:{omit,segments}}},{}))
    for(const j of b.chosen)matches.push(b.pos+j);
  assert.deepEqual(matches,[1,2]);
});

test('identity formatting is confined to display, placeholders do not reveal empty columns',()=>{
  for(const [raw,expected] of [['000000340','340'],['000-000-340','340'],['0','0'],['000','0'],['A03','A03']]){
    assert.equal(ctx.displayField('number',raw),expected);
  }
  assert.equal(ctx.displayField('phone','0501234567'),'0501234567');
  assert.equal(ctx.displayField('key','000000340'),'000000340');
  for(const v of ['\u200b\u200f','\u2066 \u2069','-',' — ',' [] ','NULL','N/A','{}','undefined'])
    assert.equal(ctx.hasCellValue(v),false);
  for(const v of [0,'0',123,'0.00','שם','א-ב'])assert.equal(ctx.hasCellValue(v),true);
});

test('sparse column probes agree with full result selection across merged sources',async()=>{
  const {db,search}=peopleFixture([
    {cols:['tz','city'],rows:Array.from({length:2501},(_,i)=>[String(100+i),i%5?'A':'B'])},
    {cols:['tz','city'],rows:Array.from({length:3000},(_,i)=>[String(3210-i),i%7?'C':'A'])}
  ]);
  await search({city:'A'});
  const masks=vm.runInContext('columnSelection(results,[{s:0},{s:1}])',db);
  const probe=vm.runInContext('hitProbe(results)',db);
  for(let s=0;s<2;s++)for(let i=0;i<(s?3000:2501);i++){
    const mask=masks.get(s).get(i-i%1024);
    assert.equal(probe(s,i),!!(mask?.[(i%1024)>>>5]&(1<<(i&31))));
  }
});

test('shared numeric pages match a scan for every relationship and free or combined search',async()=>{
  const db=companionContext(),parts=[];
  const cols=['tz','first_name','city','street','house_number','father_tz','mother_tz','spouse_tz','children','phone','notes'];
  const rows=[
    ['000000340','שם','צפון','רחוב','002','00000500','600','800','200;201','0501234567','R10020031'],
    ['341','שם','צפון','רחוב','2','500','600','850','201','+972-50-123-4567','R10020032'],
    ['500','שם','צפון','רחוב','2','','','','340,341','','בדיקה'],
    ['00000600','שם','צפון','רחוב','2','','','','340','','בדיקה'],
    ['200','שם','צפון','רחוב','2','340','','','','','R10020031,R10020032'],
    ['201','שם','צפון','רחוב','2','000000340','','','','',''],
    ['800','שם','צפון','רחוב','3','','','340','','',''],
    ['AC5','שם','צפון','רחוב','2','AC6','600','AC7','','',''],
    ['AC6','שם','צפון','רחוב','2','','','','AC5','',''],
    ['AC7','שם','צפון','רחוב','002','','','AC5','','','']
  ];
  const m=db.infer(cols),ids=[m.first,m.city,m.street,m.house],relations=db.linkMapping(m);
  const out={size:0,lex:[],shared:new Map(),write(b){parts.push(b);this.size+=b.length}};
  const Segment=vm.runInContext('IndexSegment',db);
  const builder=new Segment(0,ids,true,relations,false,m.phone,m);
  builder.append(rows,cols.length);
  const seg=await builder.store(out),file=await companion(new Blob(parts));
  db.gatherRanges=(f,jobs)=>{for(const job of jobs)job.apply(f.bytes.slice(job.at,job.at+job.n))};
  const meta={version:3,compact:2,relations,numeric:true,total:rows.length,ids,lex:out.lex,segments:[seg],phoneColumn:m.phone,numberColumn:m.number,nameColumns:db.nameMapping(m)};
  const idx={file,meta,cache:new Map(),used:0},table={indexFile:idx};
  assert.ok(seg.routes.length>=3&&seg.addressFields);
  assert.ok(seg.digits.some(p=>p.column==='both'));
  for(const [i,row] of rows.entries())for(const link of ['parents','kids','spouses','siblings','building']){
    const item={i,row},wanted=db.relevantLinks({link,item},m);
    db.prepareLinks(idx,wanted,0,1);
    const check=db.relationTest(link,item,m);
    const candidates=Array.from(db.relationRows(idx,seg,wanted));
    assert.deepEqual(candidates.filter(j=>check(rows[j],j)),rows.map((_,j)=>j).filter(j=>check(rows[j],j)),link+' '+i);
  }
  for(const all of ['צפון','12345','0501234567','972501234567','+972-50-123-4567','r1002','20032','r','ac','ac7','5','500','000000340','341','002','200;201','12345 שם','צפון 600','00000600']){
    const msg={qs:{all},custom:[],compat:true};
    const [state]=db.intersectBatch(idx,[seg],db.persistentPlan(table,msg,m));
    const test=db.makeTest(msg,m);
    assert.deepEqual(rows.map((r,i)=>!state.none&&!!(state.mask[0]&(1<<i))&&(!state.verify||test(r))),rows.map(r=>test(r)),all);
  }
});

test('adaptive gap coding preserves page boundaries and rejects a corrupted numeric page',async()=>{
  const db=companionContext(),chunks=[],desc={};
  const out={size:0,write(b){chunks.push(b);this.size+=b.length}};
  const values=Float64Array.from({length:8230},(_,i)=>(1000000000+i)*524288+(i*19)%8230);
  await db.storeIdentityPages(desc,values,out);
  assert.ok(desc.numbers.some(p=>p.delta));
  assert.equal(desc.numbers.length,3);
  const bytes=chunks[0];
  assert.deepEqual([...desc.numbers].flatMap(p=>Array.from(db.decodeNumbers(p,bytes.slice(p.at,p.at+p.len)))),[...values]);
  const first=desc.numbers[0],bad=bytes.slice(0,first.len);
  bad[0]^=1;
  assert.throws(()=>db.decodeNumbers(first,bad));
});

test('sparse relationship batches translate omitted positions before fetching and bound row buffers',async()=>{
  const db=companionContext(),table={tree:{}},idx={meta:{}};
  const wanted=new Map([[1,new Set()]]);
  wanted.shared=new Map([[{start:0},new Set([15,91])],[{start:1000},new Set([8,99])]]);
  const batch=async omit=>{
    idx.meta={segments:[...wanted.shared.keys()],omit};
    return db.relationshipBatch(table,idx,wanted,0,idx.meta.segments.length);
  };
  let calls=0;
  db.sparseRows=async(t,positions)=>{
    calls++;
    assert.equal(t,table);
    assert.deepEqual(Array.from(positions),calls===1?[15,91,1008,1099]:[14,90,1097]);
    return positions.map(i=>[String(i)]);
  };
  const {rows}=await batch();
  assert.equal(rows.get(1008)[0],'1008');
  assert.equal(rows.get(91)[0],'91');
  assert.equal(rows.has(92),false);
  const translated=await batch([1,1008]);
  assert.equal(translated.rows.get(1097)[0],'1097');
  assert.equal(translated.rows.has(1007),false);
  wanted.shared.set({start:2000},new Set(Array.from({length:129},(_,i)=>i)));
  assert.equal((await batch()).rows,undefined);
  assert.equal(calls,2);
});

test('portable display preferences select tables by name and exclude search state',()=>{
  const ui=vm.createContext({document:{documentElement:{style:{fontSize:'19px'},classList:{contains:()=>false,toggle(){}}}},
    $:()=>({classList:{toggle(){}}}),portableMode:true,sheetMode:true,cardView:false,demo:false,
    savedWidths:new Map(),columnChoices:new Map(),theme(){},remember:true,
    chosenSources:[],source:0,wantedOrder:null,getSheetColumns:()=>[{key:'field:city'}],
    dbs:['new','a','c','d'].map(label=>({label,origin:label+'.db'})),
    onlyFav:true,qs:{all:'secret-search'},custom:[{v:'hide-token'}],rows:[{name:'record-data'}]});
  vm.runInContext(read('web/settings-ui.js'),ui);
  ui.applyPrefs({version:1,mode:'grid',size:19,widths:{'field:city':310,bad:900},
    columns:{'field:street':false},sources:[ui.dbs[1],ui.dbs[3]].map(t=>JSON.stringify([t.origin,t.label])),
    sort:{key:'field:city',desc:true},remember:false});
  ui.restoreViewScope();
  assert.deepEqual([...ui.chosenSources],[1,3]);
  assert.equal(ui.source,-2);
  assert.ok(ui.wantedOrder.desc&&ui.cardView&&!ui.sheetMode);
  assert.equal(ui.savedWidths.get('field:city'),310);
  assert.equal(ui.savedWidths.has('bad'),false);
  assert.equal(ui.columnChoices.get('field:street'),false);
  assert.doesNotMatch(JSON.stringify(ui.viewSnapshot()),/secret-search|hide-token|record-data|onlyFav/);
  ui.dbs.splice(1);
  ui.restoreViewScope();
  assert.equal(ui.source,0);
  assert.equal(ui.wantedOrder,null);
  ui.dbs.push({label:'d',origin:'d.db'});
  ui.restoreViewScope();
  assert.equal(ui.source,1);
});

test('only a repeated first row is metadata, including abbreviated translated headers',()=>{
  const cols=['id','first_name','last_name','tz','city','street','house_number','former_name','status','entrance'];
  const header=['1','פרטי','משפחה','זהות','עיר','רחוב','בית','קודם','סטטוס','כניסה'];
  assert.ok(ctx.repeatedHeader(cols,header));
  assert.ok(ctx.repeatedHeader(['שם פרטי','שם משפחה','תעודת זהות'],['פרטי','משפחה','זהות']));
  assert.equal(ctx.repeatedHeader(cols,header.map((v,i)=>i===3?'000000003':v)),false);
  assert.equal(ctx.repeatedHeader(cols,['1','פרטי','משפחה','','מקום','כיכר','12']),false);
  assert.equal(ctx.repeatedHeader(cols,['1','פרטי','משפחה']),false);
  const db=companionContext();
  const loader=read('web/loader.js');
  vm.runInContext(loader.slice(loader.indexOf('const clean='),loader.indexOf('function matrix(')),db);
  db.readRows('duplicate',cols,[header.slice(),['2','A','B','000000123'],header.slice()]);
  assert.equal(vm.runInContext('collections[0].count',db),2);
  assert.equal(vm.runInContext('collections[0].sample[3]',db),'000000123');
  assert.equal(vm.runInContext('collections[0].rows[1][3]',db),'זהות');
});

test('an old compact index remaps header, banner, sparse fields and contiguous SQLite anchors',()=>{
  const meta={total:4001,keys:[[0,'2'],[1024,'1026'],[2048,'2050'],[3072,'3074'],[4000,'4002']],
    omit:[0],populated:[true,true],sparse:{0:[0],1:[0,4000]},segments:[{start:0,n:4002,formatted:true,numbers:[{count:4000}]}]};
  ctx.trimLeadingHeader(meta,'next');
  assert.equal(meta.total,4000);
  assert.deepEqual([...meta.omit],[0,1]);
  assert.equal(meta.populated[0],false);
  assert.deepEqual([...meta.sparse[1]],[3999]);
  assert.equal(new Map(meta.keys).get(1024),'1027');
  assert.equal(new Map(meta.keys).get(3999),'4002');
  assert.equal(ctx.logicalRow(meta.omit,2),0);
  assert.equal(ctx.logicalRow(meta.omit,4001),3999);
  assert.equal(meta.segments[0].formatted,true);
});

test('indexed ID matching keeps irregular IDs and uses sorted pages on other segments',async()=>{
  const db=companionContext(),parts=[],m=db.infer(['tz','city']);
  const out={size:0,lex:[],shared:new Map(),write(b){parts.push(b);this.size+=b.length}};
  const rows=['001230','1-230','1230','123000','1230x','NULL','','-1230','12304','123','0001230','1231'].map(v=>[v,'y']);
  const Segment=vm.runInContext('IndexSegment',db);
  const segments=[];
  for(let start=0;start<rows.length;start+=8){
    const b=new Segment(start,[1],true,null,false,null,m);
    b.append(rows.slice(start,start+8),2);segments.push(await b.store(out));
  }
  const file=await companion(new Blob(parts));
  db.gatherRanges=(f,jobs)=>{for(const job of jobs)job.apply(f.bytes.slice(job.at,job.at+job.n))};
  const idx={file,meta:{compact:2,numberColumn:0,ids:[1],segments,lex:out.lex},used:0,cache:new Map()};
  for(const legacy of [false,true]){
    if(legacy)delete segments[0].extraNumbers;
    for(const number of ['1230','001230','1','0','12304','9'])for(const exact of [true,false]){
      const msg={qs:{number},custom:[],exact,compat:true},test=db.makeTest(msg,m);
      const plan=db.persistentPlan({indexFile:idx},msg,m);
      const states=db.intersectBatch(idx,segments,plan);
      assert.equal(states[1].verify,false);
      const result=rows.map((row,i)=>{
        const s=states[i>>3];
        return !s.none&&!!(s.mask[0]&(1<<(i%8)))&&(!s.verify||test(row));
      });
      assert.deepEqual(result,rows.map(test));
    }
  }
});

test('numeric substring intervals preserve leading zeroes, internal matches and cell boundaries',()=>{
  const db=companionContext();
  for(const q of ['01','05','00','056','111','999','0100']){
    const ranges=db.substringRanges(q,4);
    for(let code=10;code<20000;code++){
      const text=String(code);
      if(text[0]!=='1')continue;
      const expected=text.slice(1).includes(q);
      assert.equal(ranges.some(([a,b])=>a<=code&&b>=code),expected,text+' / '+q);
    }
  }
});

test('SIMD digit matching agrees with a scalar scan for dense and sparse data',()=>{
  const db=companionContext();
  db.DIGITSB64=fs.readFileSync(path.join(__dirname,'../dist/digits.wasm')).toString('base64');
  db.atob=atob;
  for(const width of [10,17,129]){
    const n=27011,buf=new Uint8Array(n*width);
    const values=Array.from({length:n},(_,i)=>i%13===0?'3'.repeat(width-1):String((i*29371)%987654321));
    for(let i=0;i<n;i++)buf.set(Buffer.from(values[i]),i*width);
    for(const sparse of [false,true]){
      const positions=sparse?Uint32Array.from(values,(_,i)=>2*i+1):null;
      const ref=db.asciiColumn(buf,width,positions);
      assert.equal(typeof ref.scan,'function');
      for(const q of ['3','29','333','3333','3723','97310','1234567890','3'.repeat(width-1),'000']){
        const actual=new Uint32Array(Math.ceil(n*(sparse?2:1)/32)),expected=actual.slice();
        db.addColumnMatches(ref,q,actual);
        for(let j=0;j<n;j++)if(values[j].includes(q)){
          const i=sparse?positions[j]:j;
          expected[i>>>5]|=1<<(i&31);
        }
        assert.deepEqual(actual,expected);
      }
    }
  }
});

test('release number matches Windows metadata, application, package and lockfile',()=>{
  const version=JSON.parse(read('package.json')).version,manifest=JSON.parse(read('desktop/winres/winres.json'));
  assert.equal(JSON.parse(read('package-lock.json')).version,version);
  assert.equal(manifest.RT_VERSION['#1']['0000'].fixed.file_version,version+'.0');
  assert.equal(manifest.RT_MANIFEST['#1']['0409'].identity.version,version+'.0');
  assert.ok(read('web/app.js').includes('גרסה '+version));
  assert.ok(read('web/style.css').split('\n').find(l=>l.startsWith(':root{')).includes('font-size:14px'));
});

test('combined addresses keep RTL house/apartment order and keep significant zeroes',()=>{
  const m=ctx.infer(['כתובת']);
  for(const [input,street,house,apartment,city] of [
    ['רחוב לדוגמה 2/7 עיר בדיקה 0','רחוב לדוגמה','2','7','עיר בדיקה'],
    ['רחוב 9 11 / 2 תל בדיקה 0','רחוב 9','11','2','תל בדיקה'],
    ['סתיו 10 גבעה 20 0','סתיו','10','','גבעה 20'],
    ['כיכר הגן 7 עיר נחל 0','כיכר הגן','7','','עיר נחל'],
    ['בדיקה 10א/20 עיר-עם-מקף','בדיקה','10א','20','עיר-עם-מקף']
  ]){
    const a=ctx.readHome([input],m);
    assert.deepEqual([a.street,a.house,a.apartment,a.city],[street,house,apartment,city]);
    assert.ok(!a.address.endsWith(' 0'));
  }
  for(const v of ['','0','NULL',' 0  '])assert.equal(ctx.cleanAddress(v),'');
  const raw='מקום ללא מספר 0';
  assert.equal(ctx.readHome([raw],m).address,'מקום ללא מספר');
  assert.equal(ctx.readHome([raw],m).street,'');
  assert.equal(ctx.infer(['כתובת הקלפי','מספר דירה']).address,undefined);
  assert.equal(ctx.infer(['כתובת הקלפי','מספר דירה']).apartment,1);
});

test('a complete address suppresses conflicts, allows verified supplements and falls back on empty rows',async()=>{
  const tables=[
    {label:'split',cols:['tz','city','street','house_number','apartment'],rows:[
      ['111','ישן','שקד','5','8'],['222','צפון','נחל','9','4'],['333','ישן','שקד','10','6']]},
    {label:'full',cols:['tz','כתובת'],rows:[
      ['111','דוגמה 2/7 עיר חדשה 0'],['222','0'],['333','דוגמה 7 עיר חדשה 0']]}
  ];
  const {db,index,search}=peopleFixture(tables);
  db.openSeed=t=>t;
  const pairs=db.homePairs(index.columns,db.maps);
  await db.fillHomeRules(index,index.counts,db.collections,db.maps,pairs);
  index.blocked=db.blockedHomes(index);
  const c=companionContext(),packed=await companion(c.packPeople('test',index,index.counts));
  const restored=c.restorePeople(packed,'test',db.collections,pairs);
  assert.deepEqual([...restored.index.rules[0].bits],[5]);
  assert.deepEqual([...restored.index.next],[...index.next]);
  assert.equal(c.restorePeople(packed,'stale',db.collections,pairs),undefined);
  const fields=db.sheetFields(tables,db.maps,-1);
  const only=db.sheetFields(tables,db.maps,1);
  for(const view of [fields,only])assert.equal(view.some(f=>f.mapped==='address'),false);
  for(const k of ['city','street','house','apartment']){
    for(const view of [fields,only])assert.equal(view.filter(f=>f.mapped===k).length,1);
  }
  const {data}=await search({});
  const cell=(k,i)=>Array.from(db.sheetValues(fields.find(f=>f.mapped===k),data[i]),v=>v.text);
  assert.deepEqual(cell('city',0),['עיר חדשה']);
  assert.deepEqual(cell('house',0),['2']);
  assert.deepEqual(cell('apartment',0),['7']);
  assert.deepEqual(cell('apartment',1),['4']);
  assert.deepEqual(cell('apartment',2),[]);
  assert.deepEqual(cell('street',1),['נחל']);
  assert.equal((await search({city:'ישן'})).total,0);
  assert.equal((await search({all:'שקד'})).total,0);
  assert.equal((await search({city:'ישן'},{src:0})).total,2);
  assert.equal((await search({city:'חדשה',house:'2',apartment:'7'})).total,1);
  assert.equal((await search({street:'דוגמה',house:'7',apartment:'2'})).total,0);
  assert.equal((await search({city:'צפון',house:'9'})).total,1);
  const msg={src:-1,people:true,kind:'house',ids:[[3],[1,null]],maps:db.maps,direct:true,request:1,n:3};
  await db.sortSheet(msg,0);
  const items=await db.sortedWindow({order:1,start:0,limit:3,desc:false});
  assert.deepEqual(Array.from(items,r=>r.row[0]),['111','333','222']);
  assert.equal(tables[1].rows[0][1],'דוגמה 2/7 עיר חדשה 0');
});

test('packed address codes drive display, block selection, field searches, neighbors and numeric sorting without re-parsing',async()=>{
  const db=companionContext();
  const cols=['tz','address'],m=db.infer(cols),ids=[1],relations=db.linkMapping(m);
  const rows=Array.from({length:4200},(_,i)=>[String(i+900000),
    i===0?'רחוב לדוגמה 2/7 עיר בדיקה 0':i===1?'רחוב לדוגמה 2 עיר בדיקה 0':
    i===2?'מקום לא מזוהה 0':i===3?'0':'שדרה'+i%850+' '+i%20+'/8 עיר'+i%60+' 0']);
  const parts=[],out={size:0,lex:[],shared:new Map(),linkDirs:[],write(b){parts.push(b);this.size+=b.length}};
  const Segment=vm.runInContext('IndexSegment',db);
  const builder=new Segment(0,ids,true,relations,false,null,m);
  builder.append(rows,cols.length);
  const seg=await builder.store(out),file=await companion(new Blob(parts));
  db.gatherRanges=(f,jobs)=>{for(const job of jobs)job.apply(f.bytes.slice(job.at,job.at+job.n))};
  const meta={version:4,numeric:true,compact:3,total:rows.length,home:db.homeMapping(m),relations,ids,lex:out.lex,segments:[seg],numberColumn:m.number};
  const idx={file,meta,cache:new Map(),used:0},table={indexFile:idx};
  db.collections=[table];
  const cases=[{street:'לדוגמה',city:'עיר בדיקה',house:'2',apartment:'7'},{city:'עיר1'},{house:'11'},
    {apartment:'8'},{all:'שדרה3'},{all:'מזוהה'},{all:'בדיקה'},{all:'0'}];
  for(const qs of cases){
    const msg={qs,custom:[]},plan=db.persistentPlan(table,msg,m);
    const [state]=db.intersectBatch(idx,[seg],plan);
    assert.equal(state.verify,false);
    const match=db.makeTest(msg,m);
    assert.deepEqual(rows.map((_,i)=>!state.none&&!!(state.mask[i>>>5]&(1<<(i&31)))),rows.map(row=>match(row)),JSON.stringify(qs));
  }
  const wanted=db.relevantLinks({item:{row:rows[0]},link:'building'},m);
  db.sharedLinks(idx,wanted,[seg]);
  assert.deepEqual([...wanted.shared.get(seg)],[0,1]);
  db.splitAddress=()=>{throw Error('unexpected parse')};
  const [item]=db.indexedHomes([{s:0,i:0,row:rows[0]}]);
  assert.equal(db.itemHome(item,m).apartment,'7');
  const values=[];
  assert.ok(db.orderFromIndex(table,1,'house',(i,text)=>values.push(text),m));
  assert.deepEqual(values.slice(0,4),['2','2','','']);
  const part=seg.parts[-4];
  file.bytes[part.at]^=1;
  assert.throws(()=>db.indexDirectory({...idx,cache:new Map()},part));
});

test('column probes distinguish cancelled requests, retryable errors and selected rows across block boundaries',async()=>{
  const messages=[];
  const c=vm.createContext({batchSize:1024,serial:2,readSeed:async p=>{if(!p)throw Error();return p},postMessage:m=>messages.push(m)});
  vm.runInContext(read('web/columns.js'),c);
  const selection=c.packedSelection(new Map([[1024,Uint32Array.of(2)],[0,Uint32Array.of(1)]]));
  assert.equal(c.hasSelectedCode(selection,{start:1024,n:2},[1,0]),false);
  assert.equal(c.hasSelectedCode(selection,{start:1000,n:26},[...new Array(25).fill(0),1]),true);
  assert.equal(c.hasSelectedCode(selection,{start:0,n:1},[1]),true);
  const sources=[{s:0},{s:1}],port={postMessage:m=>port.m=m,close(){}};
  c.columnSeeds({sources,ports:[port],direct:false,serial:1});
  await c.checkColumns({sources,ports:[port.m]});
  assert.equal(messages.at(-1).failed,false);
  await c.checkColumns({sources,ports:[null,{filled:['field:city']}]});
  assert.equal(messages.at(-2).keys[0],'field:city');
  assert.equal(messages.at(-1).failed,true);
});

test('an older address can complete the same residence but cannot supply entrance or postal code',async()=>{
  const full={label:'A',cols:['tz','address'],rows:[
    ['100','גנים 2 עיר בדיקה 0'],['101','גנים 2/7 עיר בדיקה 0'],['102','ללא מספר 0'],['103','גנים 2 עיר בדיקה 0']]};
  const split={label:'B',cols:['tz','street','house','city','apartment','entrance','postal_code'],rows:[
    ['100','גנים','02','עיר בדיקה','5','ב','777'],['101','גנים','2','עיר בדיקה','8','ג','888'],
    ['102','גנים','2','עיר בדיקה','8','ג','888'],['103','גנים','2','','7','א','555']]};
  const {db,index,search}=peopleFixture([split,full]);
  db.openSeed=t=>t;
  await db.fillHomeRules(index,index.counts,db.collections,db.maps,db.homePairs(index.columns,db.maps));
  index.blocked=db.blockedHomes(index);
  assert.deepEqual([...index.blocked[0]],[14]);
  const fields=db.sheetFields([split,full],db.maps,-1);
  const {data}=await search({});
  const cell=(key,i)=>{const field=fields.find(f=>f.mapped===key)||{mapped:key,idx:new Map(db.maps.map((m,s)=>[s,m[key]??null]))};return Array.from(db.sheetValues(field,data[i]),v=>v.text)};
  assert.deepEqual(cell('apartment',0),['5']);
  assert.deepEqual(cell('house',0),['2']);
  assert.deepEqual(cell('postalCode',0),[]);
  assert.deepEqual(cell('entrance',0),[]);
  assert.deepEqual(cell('apartment',1),['7']);
  assert.deepEqual(cell('entrance',1),[]);
  assert.deepEqual(cell('city',2),[]);
  assert.deepEqual(cell('apartment',3),[]);
  assert.equal((await search({apartment:'5'})).total,1);
  assert.equal((await search({apartment:'8'})).total,0);
});

test('dense transposed SIMD matches scalar substring search through the last partial lane',()=>{
  const db=companionContext();
  db.DIGITSB64=fs.readFileSync(path.join(__dirname,'../dist/digits.wasm')).toString('base64');
  db.atob=atob;
  for(const n of [32768,32769,32786,32799]){
    const width=10,raw=new Uint8Array(width*n),values=[];
    for(let i=0;i<n;i++){
      const s=i===n-1?'0987654321':i%17?'0'+String(i*983%1000000):'';
      values.push(s);
      for(let j=0;j<s.length;j++)raw[j*n+i]=s.charCodeAt(j);
    }
    const ref=db.asciiColumn(raw,width,null,true);
    assert.ok(ref.scan);
    for(const q of ['0','0987654321','4321','12345678901','09','765','11','0000']){
      const found=new Uint32Array(Math.ceil(n/32)),expected=found.slice();
      ref.scan(q,found);
      for(let i=0;i<n;i++)if(values[i].includes(q))expected[i>>>5]|=1<<(i&31);
      assert.deepEqual(found,expected);
    }
  }
});

async function fieldFixture(rows,cols){
  const db=companionContext(),m=db.infer(cols),parts=[];
  const out={size:0,lex:[],shared:new Map(),write(b){parts.push(b);this.size+=b.length}};
  const Segment=vm.runInContext('IndexSegment',db);
  const b=new Segment(0,[],true,null,false,m.phone,m);
  b.append(rows,cols.length);
  const seg=await b.store(out),file=await companion(new Blob(parts));
  db.gatherRanges=(f,jobs)=>{for(const job of jobs)job.apply(f.bytes.slice(job.at,job.at+job.n))};
  const meta={version:3,numeric:true,compact:2,ids:[],lex:out.lex,segments:[seg],phoneColumn:m.phone};
  const idx={meta,file,used:0,cache:new Map()};
  return {db,idx,seg,m,compare(qs,custom=[]){
    const msg={qs,custom},test=db.makeTest(msg,m),plan=db.persistentPlan({indexFile:idx},msg,m);
    const [state]=db.intersectBatch(idx,[seg],plan);
    assert.deepEqual(rows.map((r,i)=>!state.none&&!!(state.mask[i>>>5]&(1<<(i&31)))&&(!state.verify||test(r))),rows.map(test));
    return state.verify;
  }};
}

test('direct phone and flat number queries preserve leading zeros, column scope and mixed cells',async()=>{
  const cols=['phone','apartment','note'];
  const {compare}=await fieldFixture([['0501234567','12',''],['0520123456','55',''],
    ['+972-50-123-4567','7','ordinary'],['03 5551234','120',''],['','0','0501234567']],cols);
  for(const phone of ['0','050','501','+972501234567','0555','1234'])assert.equal(compare({phone}),false);
  assert.equal(compare({apartment:'12'}),false);
  assert.equal(compare({all:'12'}),false);
  assert.equal(compare({},[{index:1,op:'contains',v:'12'}]),false);
  const mixed=await fieldFixture([['05012;34567','A12',''],['0501234567','7','12A'],['','12','']],cols);
  assert.equal(mixed.compare({phone:'1234'}),true);
  assert.equal(mixed.compare({apartment:'12'}),true);
});

test('a worker separates address hits before the parent applies the selected sources conflict mask',async()=>{
  const {db,idx,seg}=await fieldFixture([['555','17'],['017','17'],['0','17'],['817','3']],['phone','apartment']);
  const skip=new Set([1]),state={seg},mask=new Uint32Array(1),hidden={skip};
  db.freeNumbers(idx,[state],{raw:'17',alias:'',hidden},new Map([[state,mask]]));
  assert.equal(mask[0],10);
  assert.equal(hidden.address[0],7);
  db.mergeVisible(mask,hidden.address,seg,Uint32Array.of(3));
  assert.equal(mask[0],14);
  const hiddenQuery={raw:'17',alias:'',hidden:{skip,blocked:Uint32Array.of(3)},match:v=>v.includes('17')};
  const run=q=>db.freeMatches(idx,[state],q).get(state)[0];
  assert.equal(run(hiddenQuery),14);
  assert.equal(run({...hiddenQuery,hidden:null}),15);
  assert.equal(run({...hiddenQuery,hidden:{skip,blocked:Uint32Array.of(7)}}),10);
});

test('a missing address term reads labels but no row codes, and the original address stays out of table columns',async()=>{
  const db=companionContext(),Column=vm.runInContext('AddressColumn',db),column=new Column();
  column.add('ירושלים');column.add('שדרות');
  const parts=[],out={size:0,lex:[],shared:new Map(),write(b){parts.push(b);this.size+=b.length}};
  const part=await column.store(out),file=await companion(new Blob(parts)),seg={n:2,parts:{'-7':part}};
  const idx={meta:{lex:out.lex},file,cache:new Map(),used:0};
  const reads=[];
  db.readBytes=(f,a,b)=>{reads.push(a);return f.bytes.slice(a,b)};
  assert.equal(db.readMatching(idx,seg,{group:-7,match:x=>x.includes('דש')}),null);
  assert.deepEqual(reads,[0]);
  assert.equal(db.readMatching(idx,seg,{group:-7,match:x=>x.includes('שד')})[0],2);
  const t={cols:['כתובת','כתובת הקלפי']},m=db.infer(t.cols);
  const fields=db.sheetFields([t],[m],0);
  assert.deepEqual(Array.from(fields,f=>f.mapped),['city','street','house','apartment','dest']);
});

test('variable integers reject truncation and overflow and preserve all unsigned widths',()=>{
  const db=companionContext();
  for(const x of [0,127,128,16383,16384,2097151,2097152,268435455,268435456,4294967295]){
    const b=new Uint8Array(5),n=db.putV(b,0,x),r={p:0};
    assert.equal(db.getV(b,r),x);assert.equal(r.p,n);
    assert.throws(()=>db.getV(b.subarray(0,n-1),{p:0}));
  }
  assert.throws(()=>db.getV(Uint8Array.of(128,128,128,128,16),{p:0}));
});

test('adjacent index pages coalesce while retaining offsets and independent slices',()=>{
  const db=companionContext(),reads=[];
  db.requestedBytes=0;
  const file={size:900,localBase:'local',slice:(a,b)=>({a,b}),bytes(parts){
    reads.push(parts.map(x=>[x.a,x.b]));
    return Uint8Array.from(parts.flatMap(x=>Array.from({length:x.b-x.a},(_,i)=>i+x.a)));
  }};
  const jobs=Array.from({length:201},(_,i)=>{
    const at=i*3+(i>=150?7:0),view=i%2!==0;
    return {at,n:3,view,apply(b){
      if(!view)assert.equal(b.buffer.byteLength,3);
      assert.deepEqual([...b],[at&255,(at+1)&255,(at+2)&255]);
    }};
  });
  db.gatherRanges(file,jobs.reverse());
  assert.equal(db.requestedBytes,603);
  assert.equal(JSON.stringify(reads),'[[[0,450],[457,610]]]');
});

test('parallel digit terms keep column and conflict masks separate and reuse scoped answers',async()=>{
  const {db,idx,seg}=await fieldFixture([['1234','567'],['1234567','12'],['1234','567'],
    ['456','567'],['123','0'],['123','1']],['phone','apartment']);
  vm.runInContext(read('web/parallel.js'),db);
  idx.file.localBase='local';idx.byStart=new Map([[0,seg]]);
  db.performance=performance;db.requestedBytes=0;db.idx=idx;db.seg=seg;
  const sent=[];
  db.lane={postMessage(request){sent.push(request);db.numericMessage(request)}};
  db.postMessage=answer=>db.complete(answer);
  vm.runInContext(`
    laneIndexes=new Map([[5,idx]]);
    numberPool={lanes:[lane],pending:new Map(),owners:new Map([[seg,{slot:5,owner:0}]])};
    globalThis.complete=d=>{numberPool.pending.get(d.ticket)?.(d);numberPool.pending.delete(d.ticket)}
  `,db);
  const verify=async blocked=>{
    const plan=db.persistentPlan({indexFile:idx},{qs:{all:'123 567'},custom:[]},{},{skip:new Set([1]),blocked});
    await db.parallelNumbers(idx,plan)(0);
    const [s]=db.intersectBatch(idx,[seg],plan);
    return s.mask[0];
  };
  const scope=Uint32Array.of(1);
  assert.equal(await verify(scope),6);
  assert.equal(sent[0].requests.length,2);
  assert.equal(await verify(scope),6);
  assert.equal(sent.length,1);
  assert.equal(await verify(Uint32Array.of(4)),3);
  assert.equal(sent.length,2);
});

test('bulk CRC is compatible with saved checksums including unaligned views and tails',()=>{
  const db=companionContext(),input=Uint8Array.from({length:65550},(_,i)=>(i*157)^(i>>>6));
  for(const n of [0,1,1023,1024,1025,32770,65539]){
    const data=input.subarray(3,3+n);
    let sum=-1;
    for(const byte of data){
      sum^=byte;
      for(let j=0;j<8;j++)sum=(sum>>>1)^((sum&1)?0xedb88320:0);
    }
    assert.equal(db.indexCheck(data),(sum^-1)>>>0);
  }
});

test('cold dictionary search selects each key once, including escaped and repeated tokens',()=>{
  const db=companionContext();
  for(const extra of [[],['a"b','abc\\','a\nיעקב']]){
    const names=['','יעקב יעקב','יעקב','יוסף יעקב','יעקבי','בן-יעקב','אב','אבב','ב','',...extra];
    for(const chars of ['יעקב','יעקבי','ב','בן-','אברהם','"','אבב','אב','\\'])for(const exact of [true,false]){
      const match=v=>exact?v===chars:v.includes(chars);
      const selected=db.matchingKeys(JSON.stringify(names),names.length,{chars,exact,match});
      assert.deepEqual([...selected],names.flatMap((s,j)=>match(s)?[j]:[]));
    }
  }
  assert.throws(()=>db.matchingKeys('["a","b"]',1,{chars:'a'}));
});

test('sparse address access agrees with full decoding for deltas and byte planes',()=>{
  const db=companionContext();
  for(const stride of [0,1,2,3]){
    const values=Uint32Array.from({length:1033},(_,i)=>stride?(i*197)%[0,220,9291,72633][stride]:
      i<512?(i*199)%900:i<768?0:i-768);
    let data;
    if(!stride)data=db.packVector(values);
    else{
      data=new Uint8Array(stride*values.length);
      for(let j=0;j<stride;j++)values.forEach((v,i)=>data[j*values.length+i]=v>>>(8*j));
    }
    const idx={file:{size:data.length,bytes:data}},labels=new Array(Math.max(...values)+1).fill('');
    const part={rows:values.length,at:0,len:data.length,plain:data.length,bytes:stride,crc:db.indexCheck(data)};
    const dir=db.readAddressVector(idx,part,labels);
    for(const i of [0,255,256,511,512,721,768,1023,1032])assert.equal(dir.codeAt(i),values[i]);
    assert.deepEqual([...dir.codes],[...values]);
    assert.throws(()=>dir.codeAt(values.length));
    data[0]^=1;
    assert.throws(()=>db.readAddressVector(idx,part,labels));
  }
});

test('cold worker masks preserve exact fields, substrings, address conflicts and cancellation',async()=>{
  const db=companionContext();
  vm.runInContext(read('web/parallel.js'),db);
  const cols=['first_name','last_name','street','notes'],m=db.infer(cols),ids=[0,1,2];
  const rows=Array.from({length:4700},(_,i)=>['שם'+i,'משפחה'+i,'רחוב'+i,'']);
  rows[1][0]='יעקב';rows[4][0]='יוסף יעקב';rows[11][1]='יעקבי';rows[33][2]='יעקב';
  rows[39][2]='יעקב השני';rows[55][3]='יעקב';rows[157][0]='יָעֲקֹב';rows[3001][0]='יעקב';
  const chunks=[],out={size:0,shared:new Map(),lex:[],write(b){chunks.push(b);this.size+=b.length}};
  const Segment=vm.runInContext('IndexSegment',db),segments=[];
  for(let j=0;j<3;j++){
    const builder=new Segment(rows.length*j,ids,true,null,false,null,m);
    builder.append(rows,cols.length);segments.push(await builder.store(out));
  }
  const file=await companion(new Blob(chunks)),seg=segments[1];
  const meta={version:3,compact:2,total:3*rows.length,ids,lex:out.lex,segments,nameColumns:db.nameMapping(m)};
  const idx={file,meta,used:0,cache:new Map(),byStart:new Map(segments.map(s=>[s.start,s]))};
  db.gatherRanges=(f,jobs)=>{for(const job of jobs)job.apply(f.bytes.slice(job.at,job.at+job.n))};
  file.localBase='local';
  const sent=[];
  db.performance=performance;db.requestedBytes=0;db.idx=idx;db.segs=segments;
  let laneQueue=Promise.resolve();
  db.lane={postMessage(request){sent.push(request);if(!db.pauseLane)laneQueue=laneQueue.then(()=>db.numericMessage(request))}};
  db.postMessage=d=>db.complete(d);
  vm.runInContext(`
    laneIndexes=new Map([[4,idx]]);
    numberPool={lanes:[lane,lane],pending:new Map(),owners:new Map(segs.map(s=>[s,{slot:4,owner:0}]))};
    globalThis.complete=d=>{numberPool.pending.get(d.ticket)?.(d);numberPool.pending.delete(d.ticket)}
  `,db);
  const blocked=new Uint32Array(Math.ceil(meta.total/32)),hide=seg.start+33;
  blocked[hide>>>5]|=1<<(hide&31);
  const table={indexFile:idx},hidden={skip:new Set([2]),blocked};
  // The same small test can exercise both sides of the scheduling decision.
  const plan=(qs,exact=false)=>db.persistentPlan(table,{qs,exact,custom:[]},m,hidden);
  assert.equal(db.parallelWords(idx,plan({first:'יעקב'})),undefined);
  const original=out.lex[seg.parts[0].lex],raw=original.raw;
  const schedule=q=>{
    original.raw=9*1048576;
    try{return db.parallelWords(idx,q)}finally{original.raw=raw}
  };
  // Only the first-name dictionary has the final pe. Both words on that
  // row suffice in one case. The street in the next query forces a fallback.
  const covered=plan({all:'יוסף יעקב'});
  await schedule(covered)(0);
  assert.equal(sent.length,2);
  assert.ok(sent.every(req=>req.queries.every(q=>q.groups.length===1&&q.groups[0]===0)));
  assert.equal(db.intersectBatch(idx,[segments[0]],covered)[0].mask[0],1<<4);
  assert.equal(idx.cache.has(db.wordMaskKey(covered.required[1])+'0'),false);
  const cross=plan({all:'יוסף רחוב'});
  await schedule(cross)(0);
  assert.equal(db.intersectBatch(idx,[segments[0]],cross)[0].mask[0],1<<4);
  assert.ok(sent.some(req=>req.queries.some(q=>q.groups?.includes(2))));
  db.collections=[table];
  assert.equal(await db.initialNameHits([0],['יוסף','יעקב'],()=>false),undefined);
  meta.omit=[1,2,3];
  const early=await db.initialNameHits([0],['יוסף','יעקב'],()=>true);
  assert.deepEqual(JSON.parse(JSON.stringify(early)),[{s:0,pos:1,begin:0,n:1}]);
  meta.omit=[];
  assert.equal(await db.initialNameHits([0],['יעקב','השני'],()=>true),undefined);
  // The initial match was in a name. A word search must retain matches in
  // the street and notes too, with the proper per-source address policy.
  for(const [qs,exact] of [[{person:'יעקב'},false],[{all:'יעקב'},false],[{first:'יעקב'},false],[{first:'יעקב'},true],
    [{all:'יעקב משפחה'},false],[{all:'שם רחוב3'},false],[{first:'שם',last:'משפחה3'},false],
    [{all:'יעקב',first:'שם'},false],[{all:'רחוב1 משפחה3 שם'},false]]){
    const match=db.makeTest({qs,exact,custom:[]},m),matchHidden=db.makeTest({qs,exact,custom:[]},m,hidden.skip);
    const query=plan(qs,exact),get=schedule(query);
    for(const [k,part] of segments.entries()){
      await get(k);
      assert.ok([...query.tests,...query.required].every(q=>q.prepared?.seg===part));
      const [result]=db.intersectBatch(idx,[part],query);
      assert.equal(result.verify,false);
      assert.deepEqual(rows.map((_,i)=>!result.none&&!!(result.mask[i>>>5]&(1<<(i&31)))),
        rows.map((r,i)=>(i+part.start===hide?matchHidden:match)(r)));
    }
  }
  assert.ok(sent.some(r=>r.start===0&&r.queries.length===2));
  assert.equal(db.wordRequest(meta,plan({all:'1234'}).required[0]).text,'1234');
  for(const [text,exact] of [['יוסף יעקב',false],['יעקב',true]]){
    const query=plan({person:text},exact),get=schedule(query);
    await get(0);
    const [result]=db.intersectBatch(idx,[segments[0]],query);
    assert.equal(result.verify,false);
    const test=db.makeTest({qs:{person:text},exact,custom:[]},m);
    for(const [i,row] of rows.entries())assert.equal(!result.none&&!!(result.mask[i>>>5]&(1<<(i&31))),test(row));
  }
  db.pauseLane=true;
  const probing=db.initialNameHits([0],['משפחה','שם'],()=>true);
  assert.ok(vm.runInContext('numberPool.pending.size',db));
  db.cancelNumbers();
  assert.equal(await probing,undefined);
  const pending=schedule(plan({first:'ש'}))(1);
  db.cancelNumbers();
  assert.equal(await pending,undefined);
  assert.equal(sent.at(-1).op,'cancelTickets');
  assert.equal(sent.at(-1).through,sent.filter(x=>x.op==='wordSearch').at(-1).ticket);
});

test('two-word probes respect selected sources, full-name tokens and omitted rows',async()=>{
  const db=companionContext();
  vm.runInContext(read('web/parallel.js'),db);
  const m=db.infer(['fullname','notes']),ids=[0],Segment=vm.runInContext('IndexSegment',db);
  const rows=[['אהרן','משה'],['אהרן משה',''],['משה אהרן',''],['משה','יעקב']];
  const chunks=[],out={size:0,shared:new Map(),lex:[],write(b){chunks.push(b);this.size+=b.length}};
  const builder=new Segment(0,ids,true,null,false,null,m);
  builder.append(rows,2);
  const seg=await builder.store(out),file=await companion(new Blob(chunks));
  file.localBase='local';
  file.slice=(at,to)=>({offset:at,size:to-at});
  file.readRanges=async slices=>Buffer.concat(slices.map(s=>file.bytes.slice(s.offset,s.offset+s.size)));
  db.gatherRanges=(f,jobs)=>{for(const job of jobs)job.apply(f.bytes.slice(job.at,job.at+job.n))};
  const meta={version:3,compact:2,ids,total:4,nameColumns:db.nameMapping(m),lex:out.lex,segments:[seg],omit:[1]};
  const idx={meta,file,cache:new Map(),used:0,byStart:new Map([[0,seg]])};
  db.collections=[{}, {indexFile:idx}];
  db.performance=performance;db.requestedBytes=0;db.idx=idx;
  const sent=[];
  db.lane={postMessage(req){
    sent.push(req);
    if(req.op==='wordSearch'){
      req.ahead=db.readWordAhead(req);
      db.numericMessage(req);
    }
  }};
  vm.runInContext(`
    laneIndexes=new Map([[1,idx]]);
    numberPool={lanes:[lane,lane],pending:new Map(),owners:new Map([[idx.meta.segments[0],{owner:1,slot:1}]])};
    globalThis.postMessage=d=>{numberPool.pending.get(d.ticket)?.(d);numberPool.pending.delete(d.ticket)};
  `,db);
  const words=['אהרן','משה'];
  assert.equal(await db.initialNameHits([0],words,()=>true),undefined);
  assert.equal(sent.length,0);
  const samples=[];
  const hits=await db.initialNameHits([1],words,()=>true,async list=>samples.push(list));
  assert.equal(samples.length,1);
  assert.equal(samples[0],hits);
  assert.deepEqual(JSON.parse(JSON.stringify(hits)),[{s:1,pos:1,begin:0,n:1}]);
  assert.deepEqual(Array.from(sent[0].queries[0].groups),[-3]);
  assert.equal(await db.initialNameHits([1],['משה','יעקב'],()=>true),undefined);
  const plan=qs=>db.persistentPlan(db.collections[1],{qs,custom:[]},m);
  const [name]=db.intersectBatch(idx,[seg],plan({person:'משה'}));
  assert.equal(name.mask[0]&15,14);
  const [all]=db.intersectBatch(idx,[seg],plan({all:'משה'}));
  assert.equal(all.mask[0]&15,15);
  const exact=db.persistentPlan(db.collections[1],{qs:{person:'משה'},custom:[],exact:true},m);
  assert.ok(db.intersectBatch(idx,[seg],exact)[0].verify);
});

test('changing the input skips pending segments without dropping the new search',async()=>{
  const db=companionContext();
  vm.runInContext(read('web/parallel.js'),db);
  const handled=[];
  db.wordMessage=async ({ticket})=>handled.push(ticket);
  const send=(op,ticket,through)=>db.onmessage({data:{op,ticket,through}});
  send('wordSearch',1);
  send('wordSearch',2);
  send('cancelTickets',null,2);
  send('wordSearch',3);
  await vm.runInContext('queue',db);
  assert.deepEqual(handled,[3]);
});

test('prefetched dictionaries stay with their ticket when a later read finishes first',async()=>{
  const db=companionContext();
  vm.runInContext(read('web/local-worker.js')+'\n'+read('web/parallel.js'),db);
  const FolderFile=vm.runInContext('FolderFile',db);
  const file=new FolderFile({localBase:'local/',slot:7,offset:100,size:200});
  const pending=new Map();
  db.fetch=url=>new Promise(resolve=>pending.set(url,bytes=>resolve({
    ok:true,arrayBuffer:async()=>Uint8Array.from(bytes).buffer
  })));
  const seg=(at,lex)=>({parts:{1:{at,info:2,lex,size:1}}});
  const idx=db.idx={file,cache:new Map(),byStart:new Map([[0,seg(4,0)],[5,seg(45,1)]]),
    meta:{lex:[{at:10,len:3},{at:40,len:3}]}};
  vm.runInContext('laneIndexes=new Map([[7,idx]])',db);
  const run=start=>db.readWordAhead({slot:7,start,queries:[{text:'x',groups:[1]},{text:'y',groups:[1]}]});
  const first=run(0),second=run(5);
  pending.get('local/read?i=7&r=140-3,145-2')([5,6,7,8,9]);
  const [b,other]=await second;
  assert.equal(b.dirs,other.dirs);
  assert.equal(other.bytes,0);
  pending.get('local/read?i=7&r=104-2,110-3')([0,1,2,3,4]);
  const [a]=await first;
  assert.equal(a.bytes,5);
  assert.deepEqual([...a.dirs.get(10)],[2,3,4]);
  assert.deepEqual([...b.dirs.get(40)],[5,6,7]);
  assert.equal(idx.readAhead,undefined);
  const short=run(0);
  pending.get('local/read?i=7&r=104-2,110-3')([0,1,2,3]);
  await assert.rejects(short);
});

test('UTF-8 dictionary masks match string search at every alignment and fall back on escaped text',()=>{
  const db=companionContext();
  db.DIGITSB64=fs.readFileSync(path.join(__dirname,'../dist/digits.wasm')).toString('base64');
  db.atob=atob;
  const bytes=keys=>new TextEncoder().encode(JSON.stringify(keys));
  const words=['יעקב','יעקבי','בית יעקב','יעקב יעקב','יַעֲקֹב','','0123','ababab','אב','א','אבב','אבג', 'א'.repeat(64)];
  for(const n of [0,13,17,33,65,5013]){
    const keys=Array.from({length:n},(_,i)=>'a'.repeat(i%17)+words[i%words.length]).concat(words);
    const data=bytes(keys);
    for(const chars of ['יעקב','אב','קב','א','ab','0123','123','abab','יעק','בית יעקב','א'.repeat(64),'חסר'])for(const exact of [false,true]){
      const ids=db.byteMatches(data,keys.length,{chars,exact});
      const expected=keys.flatMap((s,i)=>(exact?s===chars:s.includes(chars))?[i]:[]);
      assert.deepEqual([...ids],expected,chars+' '+n);
    }
  }
  for(const keys of [['א"יעקב','יעקב'],['יעקב','a\\b'],['a\nb','יעקב']]){
    assert.equal(db.byteMatches(bytes(keys),keys.length,{chars:'יעקב'}),undefined);
  }
  for(const edge of ['start','end']){
    const expected=words.flatMap((s,i)=>(edge==='start'?s.startsWith('יעקב'):s.endsWith('יעקב'))?[i]:[]);
    assert.deepEqual([...db.byteMatches(bytes(words),words.length,{chars:'יעקב',edge})],expected);
  }
  assert.equal(db.byteMatches(bytes(words),words.length,{chars:'א'.repeat(65)}),undefined);
  assert.equal(db.byteMatches(bytes(words),words.length-1,{chars:'יעקב'}),undefined);
  const large=bytes(['א'.repeat(4194304),'יעקב','ירושלים']);
  assert.deepEqual([...db.byteMatches(large,3,{chars:'יעקב'})],[1]);
});

test('native dictionary decoding checks the length, checksum and fallback decoder',async()=>{
  const db=companionContext();
  db.DecompressionStream=DecompressionStream;
  const keys=Array.from({length:55000},(_,j)=>j%4901?'שם'+(j*13331%915640):'יוסף יעקב');
  const data=new TextEncoder().encode(JSON.stringify(keys)),packed=db.deflateSync(data);
  assert.ok(packed.length>65536);
  assert.equal(Buffer.compare(await db.inflateKeys(packed,data.length),data),0);
  await assert.rejects(db.inflateKeys(packed,data.length-1));
  await assert.rejects(db.inflateKeys(packed,data.length+1));
  const lex={at:8,len:packed.length,raw:data.length,crc:db.indexCheck(data)};
  const idx={meta:{lex:[lex]},cache:new Map()};
  const parts=[[{size:keys.length,lex:0},1]],dirs=new Map([[8,packed]]);
  const cond={scan:true,chars:'יעקב',match:s=>s.includes('יעקב'),cache:new WeakMap()};
  const selected=await db.prepareKeys(idx,parts,cond,dirs);
  assert.deepEqual([...selected.get(lex)],keys.flatMap((s,i)=>cond.match(s)?[i]:[]));
  assert.equal(await db.prepareKeys(idx,parts,{...cond,stale:()=>true},dirs),null);
  const crc=lex.crc;
  lex.crc=(crc^1)>>>0;
  await assert.rejects(db.prepareKeys(idx,parts,cond,dirs));
  await assert.rejects(db.inflateKeys(packed,data.length,lex.crc));
  await assert.rejects(db.inflateKeys(packed,data.length+1,crc));
  assert.equal(Buffer.compare(await db.inflateKeys(packed,data.length,crc),data),0);
  db.DecompressionStream=class{constructor(){throw Error('unsupported')}};
  assert.equal(Buffer.compare(await db.inflateKeys(packed,data.length),data),0);
  assert.equal(Buffer.compare(await db.inflateKeys(packed,data.length,crc),data),0);
  await assert.rejects(db.inflateKeys(packed,data.length,lex.crc));
});

test('raw address dictionaries use direct matching only when spelling is stable under normalization',async()=>{
  const db=companionContext();
  db.atob=atob;db.DecompressionStream=DecompressionStream;
  db.DIGITSB64=fs.readFileSync(path.join(__dirname,'../dist/digits.wasm')).toString('base64');
  const col=vm.runInContext('new AddressColumn()',db),raw=[];
  for(let i=0;i<16009;i++){
    const s=(i%43?'שדרה ':'שדרות יעקב ')+(i%5101);
    col.add(s);raw.push(s);
  }
  const chunks=[],out={size:0,shared:new Map(),lex:[],write(b){chunks.push(b);this.size+=b.length}};
  const part=await col.store(out),file=await companion(new Blob(chunks)),seg={n:raw.length,parts:{[-4]:part}};
  file.localBase='local';
  db.gatherRanges=(f,jobs)=>{for(const job of jobs)job.apply(f.bytes.slice(job.at,job.at+job.n))};
  const idx={file,cache:new Map(),used:0,meta:{version:4,lex:out.lex}};
  const q={group:-4,chars:'יעקב',scan:true,cache:new WeakMap(),match:s=>s.includes('יעקב')};
  assert.ok(db.directKeys(part,out.lex[0],q));
  assert.ok(!db.directKeys(part,{chars:'א״ב'},q));
  assert.ok(!db.directKeys(part,{chars:'אָב'},q));
  assert.ok(!db.directKeys(part,out.lex[0],{...q,exact:true}));
  await db.primeTerms(idx,[seg],q);
  assert.ok(idx.readAhead.matches.has(part));
  const mask=db.readMatching(idx,seg,q);
  assert.deepEqual(raw.map((_,i)=>!!(mask[i>>>5]&(1<<(i&31)))),raw.map(q.match));
});

test('numeric workers reuse one SIMD memory across many columns and later growth',()=>{
  const db=companionContext();
  db.DIGITSB64=fs.readFileSync(path.join(__dirname,'../dist/digits.wasm')).toString('base64');
  db.atob=atob;
  const columns=[];
  for(let j=0;j<24;j++){
    const n=32769+4096*j,bytes=new Uint8Array(n*10).fill(48);
    bytes[j]=49;bytes[n+j]=50;bytes[n-1]=49;bytes[2*n-1]=50;
    const ref=db.asciiColumn(bytes,10,null,true);
    const memory=vm.runInContext('numericKernel.memory',db);
    if(j)assert.equal(memory,columns[0].memory);
    columns.push({n,ref,memory});
  }
  for(let j=columns.length-1;j>=0;j--){
    const {ref,n}=columns[j],mask=new Uint32Array(Math.ceil(n/32));
    ref.scan('12',mask);
    const expected=new Uint32Array(mask.length);
    expected[0]|=1<<j;expected[(n-1)>>>5]|=1<<((n-1)&31);
    assert.deepEqual(mask,expected);
  }
});

test('cancelling a running dictionary read aborts only obsolete tickets',async()=>{
  const db=companionContext();
  db.AbortController=AbortController;
  vm.runInContext(read('web/local-worker.js')+'\n'+read('web/parallel.js'),db);
  const FolderFile=vm.runInContext('FolderFile',db);
  const file=new FolderFile({localBase:'local/',slot:2,size:200});
  const seg={parts:{1:{at:5,info:3,lex:0,size:1}}};
  db.idx={file,cache:new Map(),byStart:new Map([[0,seg]]),meta:{lex:[{at:10,len:3}]}};
  vm.runInContext('laneIndexes=new Map([[2,idx]])',db);
  const calls=[];
  db.fetch=(url,{signal})=>new Promise((resolve,reject)=>{
    calls.push({signal,resolve});
    signal.addEventListener('abort',()=>reject(Error('cancelled')));
  });
  const request=ticket=>db.readWordAhead({ticket,slot:2,start:0,queries:[{text:'x',groups:[1]}]});
  const old=request(11),current=request(12);
  db.onmessage({data:{op:'cancelTickets',through:11}});
  await assert.rejects(old,/cancelled/);
  assert.equal(calls[0].signal.aborted,true);
  assert.equal(calls[1].signal.aborted,false);
  calls[1].resolve({ok:true,arrayBuffer:async()=>new Uint8Array(6).buffer});
  assert.equal((await current)[0].bytes,6);
  assert.equal(vm.runInContext('wordReads.size',db),0);
});

test('resident dictionaries are verified once, bounded and reusable across terms',async()=>{
  const db=companionContext();
  db.DecompressionStream=DecompressionStream;
  const raw=new TextEncoder().encode(JSON.stringify(Array.from({length:5000},(_,i)=>'מילה'+i)));
  const packed=db.deflateSync(raw),part={size:5000,lex:0,at:1,info:2};
  const lex={at:4,len:packed.length,raw:raw.length,crc:db.indexCheck(raw)};
  const idx={meta:{lex:[lex]},cache:new Map(),keyBytes:new Map(),keyRoom:raw.length};
  const cond=chars=>({scan:true,chars,groups:[1],match:v=>v.includes(chars),cache:new WeakMap()});
  const dirs=new Map([[4,packed]]),parts=[[part,1]];
  lex.crc^=1;
  await assert.rejects(db.prepareKeys(idx,parts,cond('מילה1'),dirs));
  assert.equal(idx.keyBytes.size,0);
  lex.crc^=1;
  await db.prepareKeys(idx,parts,cond('מילה1'),dirs);
  assert.equal(idx.keyRoom,0);
  const next=cond('מילה4901'),batch=db.termRanges(idx,[{parts:{1:part}}],next);
  assert.deepEqual(Array.from(batch.jobs,j=>j.at),[part.at]);
  const selected=await db.prepareKeys(idx,parts,next,new Map());
  assert.deepEqual([...selected.get(lex)],[4901]);
  assert.equal(idx.keyRoom,0);
});

test('a cancelled viewport yields to a newer search before any database read',async()=>{
  const db=companionContext();
  db.performance=performance;db.cancelNumbers=()=>{};
  let reads=0;
  db.browseWindow=async()=>{reads++;return []};
  db.postMessage=()=>{};
  db.onmessage({data:{op:'window',direct:true,serial:1}});
  db.onmessage({data:{op:'cancel'}});
  await vm.runInContext('queue',db);
  assert.equal(reads,0);
  db.onmessage({data:{op:'window',direct:true,serial:2}});
  await vm.runInContext('queue',db);
  assert.equal(reads,1);
});

test('a numeric token merges dictionary hits with numeric column hits before caching',()=>{
  const db=companionContext();
  const idx={meta:{ids:[]},cache:new Map(),used:0};
  const seg={n:6,start:0},state={seg};
  const q={free:true,raw:'123',alias:'',parallel:new Map([[seg,Uint32Array.of(4)]]),
    prepared:{seg,mask:Uint32Array.of(2)}};
  const mask=db.freeMatches(idx,[state],q).get(state);
  assert.equal(mask[0],6);
  mask[0]=0;
  const cached=db.freeMatches(idx,[state],{raw:'123',alias:''});
  assert.equal(cached.get(state)[0],6);
});

test('unfiltered merged scroll offsets are lazy and resume safely after cancellation',async()=>{
  const db=companionContext();
  const n=30000,ids=new Uint32Array(2*n);
  for(let i=0;i<n;i++){
    ids[i]=i+1;
    ids[n+i]=i%2===0?i+1:i+n+1;
  }
  const index={...db.linkPeople(ids,[0,n]),columns:[0,0],counts:[n,n]};
  db.installPeople(index);
  assert.equal(index.direct[0],null);
  assert.equal(index.direct[1].pos,0);
  const initial=await db.peopleWindow(index,1,64);
  assert.equal(index.direct[1].pos,8192);
  assert.equal(initial[0].offsets[0],1);
  assert.equal(await db.peopleWindow(index,1,n/2,async()=>false),undefined);
  assert.equal(index.direct[1].pos,8192);
  const final=await db.peopleWindow(index,1,n/2);
  assert.equal(final,initial);
  assert.equal(index.direct[1].view.total,n/2);
  assert.equal(final.at(-1).pos+final.at(-1).offsets.at(-1),n-1);
  await db.peopleWindow(index,1,2);
  assert.equal(index.direct[1].view.total,n/2);
});

async function compareIndexedRows(cols,rows,queries){
  const db=companionContext(),m=db.infer(cols),chunks=[];
  const out={size:0,lex:[],shared:new Map(),write(b){chunks.push(b);this.size+=b.length}};
  const ids=[m.first,m.last,m.city,m.address,m.person].filter(i=>i!=null);
  const Segment=vm.runInContext('IndexSegment',db);
  const b=new Segment(0,ids,true,null,false,m.phone,m);
  b.append(rows,cols.length);
  const seg=await b.store(out),file=await companion(new Blob(chunks));
  db.gatherRanges=(f,jobs)=>{for(const job of jobs)job.apply(f.bytes.slice(job.at,job.at+job.n))};
  const meta={version:3,numeric:true,compact:2,ids,lex:out.lex,segments:[seg],phoneColumn:m.phone,
    nameColumns:db.nameMapping(m)};
  const idx={meta,file,used:0,cache:new Map()};
  for(const [qs,exact=false,custom=[],verify] of queries){
    const msg={qs,exact,custom},test=db.makeTest(msg,m);
    const plan=db.persistentPlan({indexFile:idx},msg,m);
    // Age labels include months and may require the full row. A null plan
    // deliberately selects the ordinary search path rather than an index mask.
    if(!plan&&Object.keys(qs).every(k=>k==='age')){
      // The planner must decline age-only queries rather than return an
      // incomplete mask; the normal row predicate is checked independently.
      assert.equal(typeof test,'function');
      continue;
    }
    assert.ok(plan,JSON.stringify(msg));
    const [state]=db.intersectBatch(idx,[seg],plan);
    if(verify!=null)assert.equal(state.verify,verify,JSON.stringify(msg));
    assert.deepEqual(rows.map((r,i)=>!state.none&&!!(state.mask[i>>>5]&(1<<(i&31)))&&(!state.verify||test(r))),
      rows.map(test),JSON.stringify(msg));
    assert.equal(idx.used,[...idx.cache.values()].reduce((n,p)=>n+p.weight,0));
  }
}
test('ordered split names cover compound names, edges, absent companions and isolated field masks',async()=>{
  const rows=[['יוסף יעקב','כהן'],['יעקב','יוסף'],['יעקב',''],['','יעקב'],['יעקב','כהן לוי'],
    ['יעקב','-'],['יוספי','יעקבי'],['יוסף יעקב','לוי כהן'],['יעקב','לוי'],['',''],['יעקב','null'],
    ['יָעֲקֹב','משה כהן'],['יוסף','יעקב כהן'],['יעקב','יעקב'],['יעקב','נח']];
  const cases=['יעקב','יוסף יעקב','יעקב כהן','יוסף יעקב כהן','יעקב יעקב','יעקב לוי כהן','קב כ','יוסף יעקב לוי כהן'];
  await compareIndexedRows(['first','last'],rows,[
    ...cases.flatMap(person=>[[{person}],[{person},true]]),
    [{first:'יעקב',last:'כהן'}],[{first:'יעקב'}],[{first:'יעקב'},true],
    [{},false,[{op:'exclude',index:0,v:'יעקב'}]],[{first:'יעקב'}],
    [{},false,[{op:'blank',index:1,v:''}]],[{},false,[{op:'exclude',index:1,v:'חסר'}]],
    [{},false,[{op:'prefix',index:0,v:'יעקב'}]],[{first:'יעקב',person:'יעקב כהן'}],
    [{person:'יוסף יעקב'}],[{person:'יוסף יעקב',last:'כהן'}],
    [{all:'"יוסף יעקב"'}],[{all:'"יעקב יעקב"'}]]);
  await compareIndexedRows(['fullname','notes'],[['יעקב יוסף',''],['יוסף יעקב',''],['יעקב','יוסף']],
    [[{person:'יוסף יעקב'},false,[],true],[{all:'"יוסף יעקב"'},false,[],true]]);
});
test('phrase proofs require the same column and preserve unrelated matches in free search',async()=>{
  await compareIndexedRows(['first','last','notes'],[['יוסף יעקב','כהן',''],['יעקב','יוסף',''],['יוסף','כהן','יעקב יוסף']],
    [[{all:'"יוסף יעקב"'},false,[],true],[{all:'יוסף יעקב'}],[{all:'"יעקב יוסף"'}]]);
  await compareIndexedRows(['first','notes'],[['בית יעקב',''],['','בית'],['יעקב','']],
    [[{all:'"בית יעקב"'},false,[],false]]);
});
test('dense numeric filters honor exact, prefix, substring and unscoped lookalike tokens',async()=>{
  const cols=['apartment','phone','notes'];
  const rows=[['12','0501234567','X12'],['120','501234567','X12'],['012','+972-50-123-4567','X12'],['0','123','X12']];
  await compareIndexedRows(cols,rows,[
    [{phone:'0501234567'},true],[{phone:'501234567'},true],[{phone:'501'},true],[{phone:'501'}],
    [{apartment:'12'},true,[],false],[{apartment:'12'},false,[],false],
    [{},false,[{op:'blank',index:0,v:''}],false],
    ...['prefix','equal','contains','exclude'].map(op=>[{},false,[{index:0,v:'12',op}],false])]);
  await compareIndexedRows(cols,[...rows,['12ב','0501234567;123','']],
    [[{apartment:'12'},false,[],true],[{phone:'0501234567'},true,[],true]]);
});
test('age masks respect birthdays, leap dates, invalid values and the original parser fallback',async()=>{
  const db=companionContext();
  const dates=['2000-02-29','1900-02-29','2001-03-01','2001-02-28','1901/07/04','2029-01-01','2001-02-30','1999-00-01'];
  const today=new Date(2026,1,28,12);
  for(const n of [1,8,33,1025]){
    const values=Array.from({length:n},(_,i)=>dates[i%dates.length]);
    for(const flat of [true,false]){
      const buf=new Uint8Array(n*(flat?11:10));
      for(const [row,v] of values.entries())for(let j=0;j<10;j++)buf[flat?row*11+j:j*n+row]=v.charCodeAt(j);
      for(const age of [0,24,25,26,125,126]){
        const mask=new Uint32Array(Math.ceil(n/32));
        assert.equal(db.dateMatches(buf,flat?1:n,flat?11:1,{year:2026-age,md:228},mask),true);
        assert.deepEqual(values.map((_,i)=>!!(mask[i>>>5]&(1<<(i&31)))),values.map(v=>db.ageOf(v,today)===String(age)));
      }
    }
  }
  const queries=[[{age:'26'}],[{age:'25'}],[{age:'0'}]];
  await compareIndexedRows(['birth_date'],dates.map(v=>[v]),queries);
  await compareIndexedRows(['birth_date'],[...dates,'01/03/2000',''].map(v=>[v]),queries);
});
test('projection restores original column positions and grouped reads leave full records intact',()=>{
  const db=vm.createContext({FileReaderSync:class{},VFS:{Base:class{}},str:v=>v==null?'':String(v)});
  vm.runInContext(read('web/disk.js'),db);
  const data=[99,'one',null,42];
  const subset=db.restoreProjection(data,[9,0,3],1);
  assert.equal(subset[9],'one');assert.equal(subset[0],'');assert.equal(subset[3],'42');
  assert.equal(2 in subset,false);
  assert.deepEqual(Array.from(db.restoreProjection(data,null,1)),['one','','42']);
  assert.deepEqual(data,[99,'one',null,42]);
});

test('warmed word batches obey their budget and skip missing terms without hiding later matches',async()=>{
  const db=companionContext();
  vm.runInContext(read('web/parallel.js'),db);
  const m=db.infer(['first','last','notes']),ids=[0,1],buffers=[];
  const out={size:0,shared:new Map(),lex:[],write(b){buffers.push(b);this.size+=b.length}};
  const Segment=vm.runInContext('IndexSegment',db);
  const builder=new Segment(0,ids,true,null,false,null,m);
  builder.append(Array.from({length:4600},(_,i)=>[i===5?'שמואל':'שם'+i,i===5?'מאיר':'בדיקה','הערה'+i]),3);
  const seg=await builder.store(out),file=await companion(new Blob(buffers));
  file.localBase='local';
  file.slice=(at,end)=>({offset:at,size:end-at});
  file.readRanges=async slices=>Buffer.concat(slices.map(s=>file.bytes.slice(s.offset,s.offset+s.size)));
  const meta={version:3,compact:2,total:4600,ids,lex:out.lex,segments:[seg]};
  const idx={meta,file,cache:new Map(),used:0,byStart:new Map([[0,seg]]),
    keyRoom:1048576,keyBytes:new Map(),pageRoom:1048576,packed:new Map(),expanded:new Map()};
  db.gatherRanges=(f,jobs)=>{for(const job of jobs)job.apply(f.bytes.slice(job.at,job.at+job.n))};
  await db.warmSegment(idx,seg,new Set(),0);
  await db.warmPostings(idx,seg,0);
  assert.ok(idx.keyRoom<1048576&&idx.keyRoom>=0);
  assert.equal(idx.pageRoom,1048576-Object.values(seg.parts).reduce((n,p)=>n+p.len,0));
  assert.ok(idx.packed.has(seg.parts[-1]));
  assert.equal(idx.expanded.size,0);
  db.idx=idx;db.requestedBytes=0;db.performance=performance;db.postMessage=d=>db.answer=d;
  vm.runInContext('laneIndexes=new Map([[3,idx]])',db);
  const run=async words=>{
    const msg={slot:3,start:0,ticket:1,queries:words.map((text,i)=>({text,i,required:true}))};
    msg.ahead=db.readWordAhead(msg);
    await db.wordMessage(msg);
    return db.answer;
  };
  assert.equal((await run(['נעדר','שמואל'])).empty,true);
  const note=await run(['הערה4599']);
  assert.equal(note.matches[0].mask[4599>>>5],1<<(4599&31));
  const ok=await run(['שמואל','מאיר']);
  for(const {mask} of ok.matches)assert.equal(mask[0],32);
  assert.equal((await run(['בת','שבע'])).empty,true);
});

test('dense Hebrew and ASCII dictionaries preserve ordinals, boundaries and repeats',()=>{
  const keys=['',...Array.from({length:526},(_,i)=>
    'א'.repeat(i%33)+['בת שבע','שמואל מאיר','שמו 32','מאיר מאיר','תא','a32z'][i%6]+i),'ת','אאא'];
  const bytes=Buffer.from(JSON.stringify(keys));
  const dense=ctx.denseKeys(bytes,keys.length);
  assert.ok(dense&&dense.weight<=bytes.length);
  for(const chars of ['בת','שבע','שמואל','שמו 32','מאיר','ת','תא','3','32','a32','אא','aa','é','À','']){
    for(const [edge,exact] of chars?[[null,true],['start',false],['end',false],[null,false]]:[['blank',true],['missing',false]]){
      const accept=edge==='missing'||edge==='blank'?k=>!k:ctx.fieldMatch(chars,exact,edge);
      const want=keys.flatMap((key,i)=>accept(key)?[i]:[]);
      assert.deepEqual(Array.from(ctx.denseMatches(dense,keys.length,{chars,edge,exact})),want);
    }
  }
  for(const key of ['שם"משפחה','א\\א','abc\n','testé','אֶ','漢字']){
    assert.equal(ctx.denseKeys(Buffer.from(JSON.stringify([key])),1),undefined);
  }
  assert.equal(ctx.denseKeys(bytes,keys.length+1),undefined);
});
test('integer substring scans and resident pair masks exclude the sentinel and preserve zeroes',()=>{
  const db=companionContext();
  const ids=['0','1','00','001','10','000000000','011111112','352003209','999999999','',
    ...Array.from({length:1500},(_,i)=>String(i*616011%1e9).padStart(i%10,'0'))];
  const column=db.idColumn(Uint32Array.from(ids,id=>id?Number('1'+id):0));
  const n=ids.length,stride=Math.ceil(n/32),bits=new Uint32Array(stride*100);
  column.addPairs(bits,stride);
  for(const q of [...Array.from({length:100},(_,i)=>String(i).padStart(2,'0')),
    '0','1','999999999','00000','000000000','5200','123','101','003209','12a','+']){
    const mask=new Uint32Array(stride);
    column.scan(q,mask);
    for(let i=0;i<n;i++){
      const expected=ids[i].includes(q);
      assert.equal(!!(mask[i>>>5]&(1<<(i&31))),expected);
      if(q.length===2)assert.equal(!!(bits[+q*stride+(i>>>5)]&(1<<(i&31))),expected);
    }
  }
});
test('two-digit free search respects a changed address mask and falls back when room is exhausted',()=>{
  const db=companionContext(),n=65,bytes=400*Math.ceil(n/32);
  const a={width:9,column:4},b={width:9,column:'both'};
  const seg={n,digits:[a,b]},state={seg},first=new Uint32Array(n),second=new Uint32Array(n);
  first[0]=132;first[64]=132;second[32]=132;
  const idx={resident:new Map([[a,db.idColumn(first)],[b,db.idColumn(second)]]),room:bytes-1};
  db.warmPairs(idx,seg);
  assert.equal(seg.pairs,undefined);
  idx.room=bytes;
  db.warmPairs(idx,seg);
  assert.equal(idx.room,0);
  assert.equal(seg.pairs.members.size,2);
  const get=q=>{
    const mask=new Uint32Array(3);
    db.freeNumbers(idx,[state],{raw:'32',alias:'',...q},new Map([[state,mask]]));
    return Array.from(mask);
  };
  assert.deepEqual(get({}),[1,1,1]);
  const hidden={skip:new Set([4])};
  assert.deepEqual(get({hidden}),[0,1,0]);
  assert.deepEqual(Array.from(hidden.address),[1,0,1]);
  assert.deepEqual(get({field:4}),[1,0,1]);
});

test('concurrent numeric and dictionary reads own their bytes and cancellation tickets',async()=>{
  const db=companionContext();
  Object.assign(db,{AbortController,performance,requestedBytes:0});
  vm.runInContext(read('web/parallel.js'),db);
  const pending=new Map(),answers=[];
  db.postMessage=m=>answers.push(m);
  const bytes=Buffer.from('305272');
  const part={width:2,at:0,len:6,plain:6,column:'both',crc:db.indexCheck(bytes)};
  const file={size:6,slice:()=>({}),readRanges:(_,signal)=>new Promise((resolve,reject)=>{
    signal.addEventListener('abort',()=>reject(new Error('cancelled')));
    pending.set(pending.size,resolve);
  })};
  db.idx={file,cache:new Map(),resident:new Map(),room:0,byStart:new Map([[0,{n:3,digits:[part]}]])};
  vm.runInContext('laneIndexes=new Map([[2,idx]])',db);
  const run=(ticket,raw)=>db.numericMessage({ticket,slot:2,start:0,op:'digitSearch',requests:[{i:0,raw,alias:''}]});
  const a=run(5,'32'),b=run(6,'07'),c=run(7,'52');
  vm.runInContext('cancelledThrough=5; stopWordReads(5); requestedBytes+=15000',db);
  pending.get(2)(bytes);
  await c;
  pending.get(1)(bytes);
  await Promise.all([a,b]);
  assert.deepEqual(answers.map(m=>[m.ticket,m.bytes,m.matches[0].mask[0]]),[[7,6,4],[6,6,2]]);
  assert.equal(vm.runInContext('wordReads.size',db),0);
});

test('two-source saved links restore backward references exactly and reject broken pairs',async()=>{
  const db=companionContext(),counts=[3,null,3],tables=[{count:3},null,{count:3}];
  const pack=async a=>companion(db.packPositions({kind:'people',identity:'i',counts,total:6,backward:true},
    new Uint8Array(Uint32Array.from(a).buffer)));
  const saved=await pack([0,0,0,3,1,0]);
  const {index}=await db.restorePeople(saved,'i',tables,[],true);
  assert.deepEqual(Array.from(index.next),[5,0,4,3,1,0]);
  assert.deepEqual(Array.from(index.removed),[0,0,2]);
  for(const a of [[1,0,0,3,0,0],[0,0,0,4,0,0],[0,0,0,1,1,0]]){
    const bad=await pack(a);
    assert.throws(()=>db.restorePeople(bad,'i',tables));
  }
  // Whole zero and repeated-delta blocks between different-width values.
  const numbers=Uint32Array.from({length:256*9+13},(_,i)=>{
    const limit=[0,255,65535,16777215,4294967295,0,1234567,0,31,1][i>>>8];
    return (i>>>8)===6?limit:(i%2?limit:0);
  });
  assert.deepEqual(Array.from(db.unpackVector(db.packVector(numbers),numbers.length)),Array.from(numbers));
});

test('lazy dense masks, unaligned blocked addresses and duplicate counts agree with the ring walk',()=>{
  const db=companionContext(),n=1003;
  const ids=Uint32Array.from({length:n*2},(_,i)=>i<n?i+1:i%3===0?i+1:1+(i*7)%n);
  const index={...db.linkPeople(ids,[0,n,n]),columns:[0,null,0],counts:[n,null,n]};
  const flatten=group=>Array.from(group.list,b=>Array.from({length:b.n},(_,j)=>
    [b.s,b.pos+(b.offsets?b.offsets[j]:j),b.begin+j])).flat();
  for(let run=0;run<12;run++){
    const list=[];
    for(const s of [0,2]){
      for(let pos=0;pos<n;pos+=97){
        const count=Math.min(97,n-pos);
        if(run===s){list.push({s,pos,n:count});continue}
        const bits=new Uint32Array(Math.ceil(count/32)),blocked=new Uint32Array(Math.ceil(n/32));
        for(let i=0;i<count;i++)if((i+s)%7!==1)bits[i>>>5]|=1<<(i&31);
        for(let i=0;i<n;i++)if(i%13===run)blocked[i>>>5]|=1<<(i&31);
        db.excludeBlocked(bits,blocked,pos);
        const hit=db.maskBlock(s,pos,0,bits,db.maskCount(bits));
        assert.deepEqual(Array.from(db.maskOffsets(bits,hit.n)),
          Array.from({length:count},(_,i)=>i).filter(i=>(i+s)%7!==1&&(i+pos)%13!==run));
        list.push(hit);
      }
    }
    const a=db.personHits(index,false,true),b=db.personHits(index);
    for(const block of list){a.add(block);b.add(block)}
    assert.equal(a.total,b.total);
    assert.deepEqual(flatten(a),flatten(b));
  }
});
function quickContext(){
  const db=companionContext();
  vm.runInContext(read('web/quick.js'),db);
  db.gatherRanges=(file,jobs)=>{for(const j of jobs)j.apply(file.bytes.slice(j.at,j.at+j.n))};
  return db;
}
test('shared dictionary scan retains overlapping words and suffixes once per key',()=>{
  const db=quickContext(),words=['אב','אבג','בג','גא','ab','aba','baa','aaa','aa','bb','תא'];
  const keys=['אבגאבג','בגא','תאב','abc','abaa','aaaa','ababa','א-ב','תאאב','aאבb'];
  const actual=db.quickMatcher(words)(keys);
  assert.deepEqual(Array.from(actual,a=>Array.from(a)),words.map(w=>keys.flatMap((x,i)=>x.includes(w)?[i]:[])));
});

test('all 100 digit pairs preserve separators, leading zeroes, ID sentinels, duplicate labels and hidden fields',()=>{
  const db=quickContext(),plain=['00','11','2-3','09','001','000',''],hidden=['88','38','','11','12','57','95'];
  const n=plain.length,bytes=[],digits=[];
  for(const [column,a] of [plain,hidden].entries()){
    const b=Uint8Array.from({length:3*n},(_,j)=>a[j%n].charCodeAt(Math.floor(j/n))||0);
    digits.push({at:bytes.length,plain:b.length,len:b.length,width:3,column,crc:db.indexCheck(b)});
    bytes.push(...b);
  }
  const alias=new Uint8Array(n*2).fill(55);
  digits.push({at:bytes.length,plain:alias.length,len:alias.length,width:2,column:'phone',crc:db.indexCheck(alias)});
  bytes.push(...alias);
  const codes=['0175','123','001','2356','8','998','10'];
  const b=new Uint8Array(Float64Array.from(codes,(v,i)=>Number('1'+v)*vm.runInContext('idStride',db)+i).buffer);
  const seg={n,digits,numbers:[{at:bytes.length,len:b.length,crc:db.indexCheck(b)}]};
  bytes.push(...b);
  const idx={file:{bytes:Uint8Array.from(bytes)}};
  const hints=[],bits=db.quickDigits(idx,seg,new Set([1]),hints);
  assert.deepEqual(Array.from(hints[2]),[128,128]);
  const names=['x22','21 20','abab','0033','3-2'],rows=[0,1,0,4,3,1,2];
  db.dictionaryPairs(idx,seg,{vector:true},{names,codes:rows},bits,1);
  for(let i=0;i<100;i++){
    const pair=String(i).padStart(2,'0');
    for(let j=0;j<n;j++)assert.equal(!!(bits[i]&(1<<j)),
      [plain[j],codes[j],names[rows[j]]].some(s=>s.includes(pair)),pair+' row '+j);
  }
});
test('optional shortcuts fail closed on damaged data and leave exact and remapped predicates untouched',()=>{
  const db=quickContext(),seg={n:4,start:0,parts:{1:{},2:{}}},bytes=Uint8Array.of(5,0,0,0,3,0,0,0);
  const p={at:0,len:8,crc:db.indexCheck(bytes),rows:[[0,1,4],[0,2,4]]};
  const idx={meta:{segments:[seg],ids:[1,2]},quick:{file:{bytes,size:8},skip:new Set(),map:new Map([['אב',p]])},
    used:0,cache:new Map()};
  const q={free:true,raw:'אב',hidden:{skip:new Set([1]),blocked:Uint32Array.of(4)}};
  const field={group:1,chars:'אב'},exact={...field,exact:true};
  db.quickPlan(idx,{tests:[field,exact],required:[q]});
  assert.equal(field.quickMask(seg)[0],5);
  assert.equal(exact.quickMask,undefined);
  assert.equal(q.quickMask(seg)[0],3);
  field.quickMask(seg).fill(0);
  assert.equal(field.quickMask(seg)[0],5);
  idx.cache.clear();bytes[0]^=1;
  const bad={group:2,chars:'אב'};
  db.quickPlan(idx,{tests:[bad],required:[]});
  assert.equal(bad.quickMask,undefined);
  assert.equal(idx.quick.map.size,0);
});

test('two-digit accelerator combines independent source hits with only the visible address rows',()=>{
  const db=quickContext(),raw=Uint8Array.of(1,0,0,0),fileBytes=Uint8Array.of(48,51,51,48,48,50,50,48);
  const part={at:0,len:8,width:2,plain:8,crc:db.indexCheck(fileBytes),column:7};
  const seg={start:0,n:4,digits:[part],parts:{}},p={at:0,len:4,numeric:true,crc:db.indexCheck(raw)};
  const idx={file:{bytes:fileBytes},meta:{segments:[seg],ids:[]},cache:new Map(),used:0,
    quick:{map:new Map([['32',p]]),file:{bytes:raw,size:4},skip:new Set([7])}};
  const term=skip=>({free:true,raw:'32',alias:'',chars:'32',hidden:{skip:new Set([skip]),blocked:Uint32Array.of(2)}});
  const q=term(7),plan={required:[q],tests:[],digitTerms:[q],numeric:true};
  db.quickPlan(idx,plan);
  const state={seg},masks=new Map([[state,new Uint32Array(1)]]);
  db.freeNumbers(idx,[state],q,masks);
  assert.equal(masks.get(state)[0],5);
  const remapped=term(8);
  db.quickPlan(idx,{tests:[],required:[remapped]});
  assert.equal(remapped.quickPair,undefined);
  const plain={...q,quickPair:false,quickSkip:null};
  masks.get(state).fill(0);
  db.freeNumbers(idx,[state],plain,masks);
  assert.equal(masks.get(state)[0],4);
});
test('parallel house and booth matching keeps ranges and leading-zero rules',()=>{
  const db=quickContext();
  const m={booth:0,house:0};
  for(const key of ['booth','house'])for(const q of ['09','11','1 א','א','0']){
    const match=db.specialMatch(key,q),test=db.makeTest({custom:[],qs:{[key]:q}},m);
    for(const value of ['9','0009','09','3-12','11','8, 9','1 א','א','0','10-12',''])
      assert.equal(match(vm.runInContext('norm',db)(value)),test([value]),[key,q,value].join('/'));
  }
});
test('per-position digit hints cannot exclude a real substring and avoid impossible date reads',()=>{
  const db=quickContext();
  const cells=['2025-03-01','1971-12-05','2003-01-02',''],width=10,n=cells.length;
  const raw=Uint8Array.from({length:width*n},(_,i)=>cells[i%n].charCodeAt(Math.floor(i/n))||0);
  const places=db.digitPlaces(raw,n,width);
  for(const cell of cells)for(let i=0;i<cell.length;i++)
    for(let end=i+1;end<=cell.length;end++)assert.equal(db.possibleDigits(places,cell.slice(i,end)),true);
  assert.equal(db.possibleDigits(places,'71245'),false);
  assert.equal(db.possibleDigits(null,'71245'),true);
  assert.equal(db.possibleDigits(places,'12-05'),true);
  const part={at:0,len:raw.length,plain:raw.length,crc:db.indexCheck(raw),column:3,width,places};
  const state={seg:{n,digits:[part]}},idx={cache:new Map(),used:0,file:{bytes:raw}};
  let calls=0;
  const gather=db.gatherRanges;
  db.gatherRanges=(file,jobs)=>{calls+=jobs.length;gather(file,jobs)};
  const mask=new Uint32Array(1);
  for(const term of ['71245','1971'])db.freeNumbers(idx,[state],{raw:term,alias:term},new Map([[state,mask]]));
  assert.equal(calls,1);
  assert.equal(mask[0],2);
});

function slimContext(){
  const db=quickContext();
  vm.runInContext(read('web/slim.js'),db);
  db.setTimeout=setTimeout;
  return db;
}
function transpose(values,width){
  return Uint8Array.from({length:width*values.length},(_,i)=>
    values[i%values.length].charCodeAt(Math.floor(i/values.length))||0);
}
test('decimal blocks reproduce the original bytes including blanks, large prefixes and 32-bit deltas',()=>{
  const db=slimContext(),n=519;
  for(const labels of [
    ['000','000'],['','000','001','900'],['0000000000','4294967295',''],
    ['999123456789','999999999999','999000000000'],
    ['0000-01-01','0001-02-29','2024-12-31','','9999-12-31'],
    ['0500000000','0599999999','','0501234567']
  ]){
    const values=Array.from({length:n},(_,i)=>labels[i%labels.length]);
    const width=Math.max(...labels.map(x=>x.length)),raw=transpose(values,width);
    const {data,decimal}=db.packDecimal(raw,n,width);
    const part={decimal,width,len:data.length,plain:raw.length};
    assert.ok(data.length<raw.length);
    assert.deepEqual(Buffer.from(db.digitBytes(data,part,n)),Buffer.from(raw));
    assert.throws(()=>db.digitBytes(data.subarray(1),part,n));
    assert.throws(()=>db.digitBytes(data,{...part,decimal:[0,33,n,0]},n));
  }
});
test('mixed widths, malformed dates, non-digits and unrepresentable ranges keep the original codec',()=>{
  const db=slimContext();
  for(const values of [['00','123'],['2001-12-31','2011/01/01'],['2002-00-15'],['2002-01-32'],
    ['001','01-'],['999999999999','000000000000'],['123','\0\x31\x32']]){
    const n=256,width=Math.max(...values.map(x=>x.length));
    assert.equal(db.packDecimal(transpose(Array.from({length:n},(_,j)=>values[j%values.length]),width),n,width),undefined);
  }
});
test('shared UTF-8 labels retain exact order, remap direct matches and detect damaged pages',async()=>{
  const db=slimContext(),words=['','א','אב','אור','בית','ג','ד','ה','ו','ז','ח','ט','י','כ','ל','מ','aa','bb'].sort();
  const codes=new Map(words.map((s,i)=>[s,i])),raw=new TextEncoder().encode(JSON.stringify(words));
  const bank={at:0,count:words.length,raw:raw.length,len:raw.length,crc:db.indexCheck(raw)};
  const idx={file:{bytes:raw,size:raw.length}};
  for(const keys of [words.filter((_,i)=>i%3!==1),['','בית','ג','אור','אב'],['אב']]){
    const {bits,data}=db.labelCodes(keys,codes);
    const plain=new TextEncoder().encode(JSON.stringify(keys));
    const lex={basis:bank,bits,count:keys.length,raw:plain.length,crc:db.indexCheck(plain),check:db.indexCheck(data)};
    assert.equal(!!bits,keys.length<10);
    assert.deepEqual(Buffer.from(db.selectedLabels(idx,lex,data)),Buffer.from(plain));
    const bytes=await db.dictionaryBytes(data,lex,idx);
    for(const chars of ['א','אב','בית','a','ז','none'])for(const exact of [true,false]){
      const cond={chars,exact,cache:new WeakMap()};
      const ids=db.bankMatches(bytes,lex,keys.length,cond);
      assert.deepEqual(Array.from(ids),keys.flatMap((k,i)=>(exact?k===chars:k.includes(chars))?[i]:[]));
    }
    data[0]^=1;
    assert.throws(()=>db.selectedLabels(idx,lex,data));
    assert.throws(()=>db.bankSelection(idx,lex,data));
  }
  raw[3]^=1;
  assert.throws(()=>db.readBank(idx,{...bank}));
});
test('repacked managed segments reopen with the original source binding and intact numeric scan',async()=>{
  const db=slimContext(),n=5104,width=10;
  const values=Array.from({length:n},(_,i)=>i%7?'05'+String((i*7919)%100000000).padStart(8,'0'):'');
  const raw=transpose(values,width),start={at:8,len:raw.length,width,column:1,plain:raw.length,crc:db.indexCheck(raw)};
  const meta={version:3,compact:2,segments:[{n,start:0,digits:[start],parts:{}}],keys:[],ids:[],lex:[],total:n};
  const doc=new TextEncoder().encode(JSON.stringify(meta)),tail=new DataView(new ArrayBuffer(8));
  tail.setUint32(0,doc.length,true);tail.setUint32(4,db.indexCheck(doc),true);
  const file=await companion(new Blob(['AGLOCAL8',raw,doc,tail.buffer,'AGLOCAL8']));
  file.slice=(a,b)=>new Blob([file.bytes.slice(a,b)]);
  file.name='agron-auto-'+'a'.repeat(32)+'.agidx';
  const layout=[],prior=db.readIndex(file,layout);
  const after=await companion(await db.slimCompanion(file,prior,layout));
  assert.ok(after.size<file.size/2);
  const loaded=db.readIndex(after),seg=loaded.segments[0],part=seg.digits[0];
  assert.equal(loaded.origin,file.name);
  assert.equal(loaded.sourceSize,file.size);
  assert.equal(loaded.version,3);
  assert.deepEqual(Buffer.from(db.digitBytes(after.bytes.slice(part.at,part.at+part.len),part,n)),Buffer.from(raw));
  const idx={file:after,meta:loaded,used:0,limit:0,cache:new Map()};
  const hints=[];
  db.quickDigits(idx,seg,new Set(),hints,false);
  assert.equal(db.possibleDigits(hints[0],'05'),true);
  after.bytes[part.at]^=1;
  assert.throws(()=>db.quickDigits(idx,seg,new Set(),[],false));
});

test('partial pair pages require native completion, preserve visibility and retry on a later query',()=>{
  const db=quickContext(),seg={start:0,n:6,parts:{}};
  const extra=db.deflateSync(Uint8Array.of(12,0,0,0));
  const bytes=Uint8Array.of(1,0,0,0,...extra);
  const p={key:'12',at:0,len:bytes.length,address:extra.length,numeric:true,crc:db.indexCheck(bytes)};
  const idx={file:{localBase:'http://local/'},meta:{segments:[seg],ids:[]},cache:new Map(),used:0,
    quick:{split:true,map:new Map([['12',p]]),file:{slot:3,bytes,size:bytes.length},skip:new Set([3,4])}};
  let ok=false;
  db.requestedBytes=0;
  db.XMLHttpRequest=class{
    open(method,path,async){assert.deepEqual([method,path,async],['GET','http://local/pairs?i=3&k=12',false])}
    send(){this.status=ok?200:503;this.response=Uint32Array.of(2).buffer}
  };
  const run=skip=>{
    const q={raw:'12',free:true,hidden:skip?{skip:new Set(skip),blocked:Uint32Array.of(4)}:null};
    db.quickPlan(idx,{required:[q],tests:[],numeric:true,digitTerms:[q]});
    return q;
  };
  assert.equal(run().quickMask,undefined);
  assert.equal(idx.cache.size,0);
  assert.equal(idx.quick.map.size,1);
  ok=true;
  assert.equal(run().quickMask(seg)[0],15);
  assert.equal(run([3,4]).quickMask(seg)[0],11);
  assert.equal(run([3]).quickMask,undefined);
  assert.ok(run([3]).quickPair);
  assert.equal(run([5]).quickPair,undefined);
  idx.cache.clear();bytes[0]^=1;
  assert.equal(run().quickMask,undefined);
});
test('background maintenance repacks the primary companion first and updates the existing status',()=>{
  const table={label:'table',accelerated:{name:'old',size:550,slim:{},build:{},quickSize:300}};
  const jobs=[],events=[],timers=[];
  const db=vm.createContext({document:{documentElement:{dataset:{portable:'1'}}},
    location:{hostname:'127.0.0.1',protocol:'http:',href:'http://127.0.0.1/x/'},URL,
    dbs:[table],maps:[{}],executor:{},demo:false,waiting:false,pending:null,editing:false,indexJob:null,peopleJob:null,
    setTimeout:f=>timers.push(f),clearTimeout(){},makeWorker:()=>({terminate(){},postMessage(m){jobs.push([m.op,this])}}),
    loadViewPrefs:async()=>{},fetch:async()=>({ok:true,json:async()=>[]}),load(){},post(){},notePacked(){},refreshStorageStatus(){events.push('updated')}});
  vm.runInContext(read('web/common.js')+'\n'+read('web/auto-ui.js'),db);
  db.queueQuick();timers.shift()();
  assert.equal(jobs[0][0],'buildSlim');
  jobs[0][1].onmessage({data:{tag:'slimDone',name:'old',item:{size:320}}});
  assert.equal(table.accelerated.saved,230);
  timers.shift()();
  assert.equal(jobs[1][0],'buildQuick');
  jobs[1][1].onmessage({data:{tag:'quickDone',name:'old',quick:{size:40}}});
  assert.equal(table.accelerated.quickSize,40);
  assert.equal(timers.length,0);
  assert.equal(events.length,4);
});

test('completed months account for the day, the birthday and the end of life',()=>{
  const now=new Date(2026,11,23,12);
  assert.equal(ctx.ageLabel('2000-12-24','',now),'25 ו־11 חודשים');
  assert.equal(ctx.ageLabel('2000-12-23','',now),'26');
  assert.equal(ctx.ageLabel('2000-10-23','',now),'26 וחודשיים');
  assert.equal(ctx.ageLabel('1930-05-23','2019-11-22',now),'89 ו־5 חודשים – בפטירה');
  assert.equal(ctx.ageLabel('1930-05-23','2019-05-23',now),'89 – בפטירה');
  assert.equal(ctx.ageLabel('1930','2019',now),'כ־89 שנים – בפטירה');
  assert.equal(ctx.ageLabel('2000-01-01','1999-02-03',now),'');
  assert.equal(ctx.calculatedAge(['1930-05-23','2019-05-22'],{born:0,death:1},now),'88');
});

test('fixed ages override live ages for sparse rows only',()=>{
  const db=companionContext();db.atob=atob;
  const bytes=new Uint8Array(32);
  let at=0;
  for(const v of [1,89*12+5+1,2,88*12+1,31,0])at=db.putV(bytes,at,v);
  const seg={fixedAges:Buffer.from(bytes.subarray(0,at)).toString('base64'),n:34};
  const mask=new Uint32Array([6,3]);
  db.fixedAgeMatches(seg,{years:89,fixed:true},mask);
  assert.deepEqual([...mask],[3,1]);
});

test('packed decimal lanes agree with text on odd widths, blank cells, zeroes and tail rows',()=>{
  const db=companionContext();
  db.atob=atob;
  db.DIGITSB64=fs.readFileSync(path.join(__dirname,'../dist/digits.wasm')).toString('base64');
  for(let width=3;width<=12;width++){
    const n=1057,rows=Array.from({length:n},(_,i)=>i%7===0?'':String(i*77171%10**width).padStart(width,'0'));
    const col=db.packedDigitColumn(n,width,i=>Number(rows[i]),i=>Boolean(rows[i]));
    assert.ok(col);
    for(const op of [null,'prefix','equal'])for(const q of ['0','00','17','117','999',rows[23],rows[47].slice(-3)]){
      const mask=new Uint32Array(Math.ceil(n/32));
      db.addColumnMatches(col,q,mask,op);
      const expected=new Uint32Array(mask.length);
      rows.forEach((s,i)=>{
        if(op==='equal'?s===q:op==='prefix'?s.startsWith(q):s.includes(q))expected[i>>>5]|=1<<(i&31);
      });
      assert.deepEqual(mask,expected);
    }
  }
});

test('a short local list response uses the ordinary verified directory',async()=>{
  const db=companionContext();
  Object.assign(db,{AbortController,requestedBytes:0,fetch:async()=>({ok:true,arrayBuffer:async()=>new ArrayBuffer(1)})});
  vm.runInContext(read('web/parallel.js'),db);
  const idx={file:{nativeLists:true}},dir={},seg={start:0},lists=[{dir,group:0,selected:[1]}];
  db.postingDirectory=()=>({checked:true});
  await db.fetchLists(idx,seg,1,lists,()=>false);
  assert.equal(idx.file.nativeLists,false);
  assert.equal(dir.checked,true);
  assert.equal(dir.pieces,undefined);
});

test('sparse batch masks keep word order and reject truncation or trailing words',()=>{
  const db=vm.createContext({Uint32Array});
  vm.runInContext(read('web/batch.js'),db);
  const src=Uint32Array.of(0x80000001,42,2,1,3);
  const got=new Uint32Array(db.unpackBatch(src.buffer,132));
  assert.deepEqual([...got],[42,...Array(30).fill(0),2,3]);
  for(const bad of [src.slice(0,4),Uint32Array.of(...src,1),Uint32Array.of(0,2,1),new Uint8Array(11)])
    assert.throws(()=>db.unpackBatch(bad.buffer,132));
});

test('native integer predicates fall back on ranges and unsupported alphabets',()=>{
  const db=vm.createContext({quickGroups:()=>[]});
  vm.runInContext(read('web/batch.js'),db);
  const idx={file:{localBase:'local/',nativeBatch:true},meta:{compact:2,lex:[{chars:'0123456789'}],segments:[{parts:{2:{lex:0}}}]}};
  const plan={required:[],tests:[{special:'house',group:2,typed:'0007'}]};
  assert.equal(db.batchTerms(idx,plan)[0].query.text,'7');
  idx.meta.lex[0].chars+='-';
  assert.equal(db.batchTerms(idx,plan),undefined);
  idx.meta.lex[0].chars='0123456789';
  plan.tests[0].typed='7א';
  assert.equal(db.batchTerms(idx,plan),undefined);
});

test('a failed or incomplete batch leaves the regular planner in charge',async()=>{
  for(const size of [0,3,8]){
    const db=vm.createContext({quickGroups:()=>[],AbortController,Uint32Array,
      fetch:async()=>({ok:!!size,headers:{get:()=>null},arrayBuffer:async()=>new ArrayBuffer(size)})});
    vm.runInContext('let requestedBytes=0;'+read('web/batch.js'),db);
    const idx={file:{localBase:'local/',nativeBatch:true},meta:{compact:2,lex:[{chars:'123'}],segments:[{n:4,start:0,parts:{2:{lex:0}}}]}};
    const q={group:2,special:'booth',typed:'3'};
    const task=db.localBatch(idx,{tests:[q],required:[]});
    assert.equal(await task.prepare(0),false);
    assert.equal(q.prepared,undefined);
    task.close();
    assert.equal(vm.runInContext('batchReads.size',db),0);
  }
});

test('a packed accelerator expands only a bounded, checksummed directory',()=>{
  const db=quickContext(),{deflateSync}=require('fflate');
  const doc=new TextEncoder().encode(JSON.stringify({version:1,format:5,blocks:[],hints:Array(1000).fill(null)}));
  const compressed=deflateSync(doc);
  const bytes=new Uint8Array(24+compressed.length);
  bytes.set(Buffer.from('AGLOCAL8'));bytes.set(compressed,8);
  const tail=new DataView(bytes.buffer,bytes.length-16);
  tail.setUint32(0,compressed.length,true);tail.setUint32(4,db.indexCheck(doc),true);
  tail.setUint32(8,doc.length,true);bytes.set(Buffer.from('QZ01'),bytes.length-4);
  const file={name:'test.agfast',packed:true,size:bytes.length,bytes};
  assert.equal(db.indexHeader(file).meta.hints.length,1000);
  assert.equal(db.indexHeader(file).end,8);
  assert.throws(()=>db.indexHeader({...file,packed:false}));
  assert.throws(()=>db.indexHeader({...file,name:'test.agidx'}));
  tail.setUint32(8,4*1048576+1,true);
  assert.throws(()=>db.indexHeader(file));
  tail.setUint32(8,doc.length,true);
  tail.setUint32(4,0,true);
  assert.throws(()=>db.indexHeader(file));
});

test('the combined response is scoped to a segment and never reused as a single term',async()=>{
  const requests=[];
  const db=companionContext();
  Object.assign(db,{AbortController,quickGroups:()=>[0,1],fetch:async(_,opts)=>{
    const req=JSON.parse(opts.body);
    requests.push(req);
    return {ok:true,headers:{get:()=>null},arrayBuffer:async()=>req.start?new ArrayBuffer(1):Uint32Array.of(1,7).buffer};
  }});
  vm.runInContext('let requestedBytes=0;'+read('web/parallel.js')+read('web/batch.js'),db);
  const blocked=Uint32Array.of(2);
  const idx={file:{localBase:'local/',nativeBatch:true,nativeJoin:true,nativeDigits:true},meta:{compact:2,segments:[{start:0,n:4,digits:[]},{start:4,n:5,digits:[]}]}};
  const required=['32','שמו'].map(raw=>({raw,free:true,hidden:{blocked,skip:new Set([1])}}));
  const plan={required,tests:[]},task=db.localBatch(idx,plan);
  assert.equal(await task.prepare(0),true);
  assert.equal(requests[0].intersect,true);
  assert.equal(requests[0].terms[0].text,'שמו');
  assert.equal(db.intersectBatch(idx,[idx.meta.segments[0]],plan)[0].mask[0],5);
  assert.equal(await task.prepare(1),false);
  task.close();
  assert.equal(plan.joined,null);
  assert.ok(required.every(q=>!q.prepared));
  assert.equal(vm.runInContext('batchReads.size',db),0);
});

test('compound fields join only complete conditions and decline unsupported numbers',async()=>{
  const db=companionContext(),sent=[];
  Object.assign(db,{AbortController,quickGroups:()=>[0,1],fetch:async(_,opts)=>{
    const req=JSON.parse(opts.body);sent.push(req);
    return {ok:true,headers:{get:()=>null},arrayBuffer:async()=>Uint32Array.of(3).buffer};
  }});
  vm.runInContext('let requestedBytes=0;'+read('web/parallel.js')+read('web/batch.js'),db);
  const idx={file:{localBase:'local/',nativeBatch:true,nativeJoin:true},meta:{compact:2,lex:[{chars:'אב'},{chars:'0123'}],
    segments:[{n:5,start:0,parts:{0:{lex:0},1:{lex:1}},digits:[]}]}};
  const tests=[{group:0,chars:'אב'},{group:1,special:'house',typed:'03'}];
  const plan={tests,required:[]};
  const task=db.localBatch(idx,plan);
  assert.equal(await task.prepare(0),true);
  assert.equal(sent[0].intersect,true);
  assert.equal(plan.joined.mask[0],3);
  task.close();
  tests[0].invert=true;
  const fallback=db.localBatch(idx,plan);
  assert.equal(await fallback.prepare(0),false);
  assert.equal(sent[1].intersect,false);
  fallback.close();
  assert.equal(db.localBatch(idx,{tests:[],required:[{raw:'32',free:true}]}),undefined);
});


test('family lookups scan both linked sources and merge matching relatives',async()=>{
  const cols=['tz','first_name','father_tz','mother_tz','spouse_tz','children'];
  const tables=[
    {label:'אגרון',cols,rows:[
      ['340','הנבחר','500','600','',''],
      ['500','אב במאגר א','','','','340'],
      ['600','אם במאגר א','','','','340']
    ]},
    {label:'מאגר שני',cols,rows:[
      ['340','הנבחר','500','600','',''],
      ['500','אב במאגר ב','','','','340'],
      ['600','אם במאגר ב','','','','340']
    ]}
  ];
  const {db}=peopleFixture(tables);
  const items=[{s:0,i:0,row:tables[0].rows[0],map:db.maps[0]},{s:1,i:0,row:tables[1].rows[0],map:db.maps[1]}];
  const messages=[];
  db.postMessage=d=>messages.push(d);
  await db.search({src:-1,sources:[0,1],items,item:items[0],link:'parents',maps:db.maps,
    deep:true,limit:20,offset:0,custom:[],qs:{},favs:[]},0);
  const found=messages.at(-1);
  assert.equal(found.tag,'found');
  assert.equal(found.total,2);
  assert.deepEqual(Array.from(found.data,m=>Array.from(m.members||[],x=>x.s)),[[0,1],[0,1]]);
});


test('cross-source family relations use each seed mapping and exclude only the seed row',()=>{
  const {db}=peopleFixture([
    {cols:['tz','first_name','father_tz','mother_tz','spouse_tz','children'],rows:[
      ['340','נבחר','500','600','700','200']
    ]},
    {cols:['tz','first_name','father_tz','mother_tz','spouse_tz','children'],rows:[
      ['500','אב','','','','340'],
      ['600','אם','','','','340'],
      ['700','בן זוג','','','','340'],
      ['200','ילד','340','','',''],
      ['340','אותו אדם','','','','']
    ]}
  ]);
  const seed={s:0,i:0,row:['340','נבחר','500','600','700','200'],map:db.maps[0]};
  const match=db.relationTest('family',[seed],db.maps[1],null,1);
  assert.deepEqual(db.collections[1].rows.map((row,i)=>match(row,i)),[true,true,true,true,false]);
});
test('neighbor matching uses the selected residence and each candidate own address mapping',()=>{
  const {db}=peopleFixture([
    {cols:['tz','address'],rows:[['340','רחוב הגפן 12 יבנה']]},
    {cols:['id','city','street','house'],rows:[
      ['1','יבנה','רחוב הגפן','12'],['2','יבנה','רחוב הגפן','14'],['3','רחובות','רחוב הגפן','12']
    ]}
  ]);
  const seed={s:0,i:0,row:['340','רחוב הגפן 12 יבנה'],map:db.maps[0]};
  const location=db.itemHome(seed,db.maps[0]);
  const match=db.relationTest('building',[seed],db.maps[1],location,1);
  assert.deepEqual(db.collections[1].rows.map((row,i)=>match(row,i)),[true,false,false]);
});

test('numeric child identifiers and grouped family sections',async()=>{
  const cols=['tz','first_name','father_tz','mother_tz','spouse_tz','children'];
  const tables=[{label:'מקור',cols,rows:[
    ['340','נבחר','500','','700',200],
    ['500','הורה','','','','340'],
    ['600','אח','500','','',''],
    ['700','זוג','','','340',''],
    ['200','ילד','340','','','']
  ]}];
  const {db}=peopleFixture(tables);
  const seed={s:0,i:0,row:tables[0].rows[0],map:db.maps[0]};
  assert.equal(db.getLinks(seed.row,db.maps[0]).kids[0],'200');
  const match=db.relationTest('family',[seed],db.maps[0],null,0);
  assert.deepEqual(tables[0].rows.map((r,i)=>match(r,i)),[false,true,true,true,true]);
  const messages=[];db.postMessage=d=>messages.push(d);
  await db.search({src:0,sources:[0],items:[seed],item:seed,link:'family',maps:db.maps,
    deep:true,limit:20,offset:0,custom:[],qs:{},favs:[]},0);
  const found=messages.at(-1);
  assert.equal(found.tag,'found');
  assert.equal(found.total,4);
  assert.deepEqual(Array.from(found.sectionCounts,x=>x.count),[1,1,1,1]);
});


test('grouped family lookup expands relative IDs into identity-only selected databases',async()=>{
  const relationCols=['tz','first_name','father_tz','mother_tz','spouse_tz','children'];
  const tables=[
    {label:'מאגר קשרים',cols:relationCols,rows:[
      ['340','הנבחר','500','','',''],
      ['500','הורה','','','','340'],
      ['600','אח','500','','','']
    ]},
    {label:'מאגר זהויות בלבד',cols:['tz','first_name'],rows:[
      ['500','הורה ממאגר שני'],['600','אח ממאגר שני'],['900','אדם אחר']
    ]}
  ];
  const {db}=peopleFixture(tables);
  const seed={s:0,i:0,row:tables[0].rows[0]};
  const messages=[];db.postMessage=d=>messages.push(d);
  await db.search({src:-1,sources:[0,1],relationSources:[0],items:[seed],item:seed,
    link:'parentsFamily',maps:db.maps,deep:true,limit:20,offset:0,custom:[],qs:{},favs:[]},0);
  const found=messages.at(-1);
  assert.equal(found.tag,'found');
  assert.equal(found.total,2);
  assert.equal(JSON.stringify(Array.from(found.data,m=>Array.from(m.members||[],x=>[x.s,x.i]))),JSON.stringify([
    [[0,1],[1,0]],[[0,2],[1,1]]
  ]));
});

test('age search matches displayed month labels and completed years',()=>{
  const db=companionContext(),m=db.infer(['birth_date','death_date']);
  const now=new Date(),birth=new Date(now.getFullYear()-20,now.getMonth()-2,now.getDate(),12);
  const fmt=d=>[d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');
  const row=[fmt(birth),''];
  const run=q=>db.makeTest({qs:{age:q},custom:[],exact:false},m)(row);
  assert.equal(run('20'),true);
  assert.equal(run('חודשיים'),true);
  assert.equal(run('21'),false);
});

test('requested hidden columns and selected address metadata in merged tables',()=>{
  const tables=[
    {label:'first',cols:['tz','address','entrance','postal_code','family_tz','source','update_field','father_tz','mother_tz','spouse_id','children'],rows:[['123','רחוב 2 עיר','א','111','x','x','x','1','2','3','4;5']]},
    {label:'second',cols:['tz','address','entrance','postal_code','children'],rows:[['123','רחוב 3 עיר','ב','222','4;5']]}
  ];
  const {db}=peopleFixture(tables);
  const fields=db.sheetFields(tables,db.maps,-1);
  for(const f of fields)assert.ok(!['entrance','parent1','parent2','spouse'].includes(f.mapped)&&!['family_tz','source','update_field'].includes(f.raw));
  assert.equal(fields.find(f=>f.mapped==='kids').label,'מספר הילדים');
  const item={s:0,row:tables[0].rows[0],members:tables.map((t,s)=>({s,i:0,row:t.rows[0]}))};
  const postal=fields.find(f=>f.mapped==='postalCode');
  assert.deepEqual(Array.from(db.sheetValues(postal,item),v=>v.text),['111']);
  const reversed={s:1,row:tables[1].rows[0],members:[{s:1,i:0,row:tables[1].rows[0]},{s:0,i:0,row:tables[0].rows[0]}]};
  assert.deepEqual(Array.from(db.sheetValues(postal,reversed),v=>v.text),['222']);
});
