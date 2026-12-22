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
