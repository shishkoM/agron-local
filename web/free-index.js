// Free search uses complete whitespace-delimited tokens. Plain numeric cells
// are kept by column; indexing every overlapping triple is expensive and can
// require checking most rows again for a short search.
const numericCell=/^[0-9+./:() -]{1,32}$/;
function addFreeText(segment,row,i,column,text){
  const m=segment.mapping;
  if(column===m.number&&/^\d{1,9}$/.test(text))return; // sorted identity pages
  if(segment.routes?.get(column)?.last===i)return;
  if(column===m.phone){
    const normalized=phone(value(row,m,'phone'));
    if(normalized){
      if(normalized===text&&!segment.fields[column]&&numericCell.test(text)){
        addDigitsColumn(segment,'both',text,i);return;
      }
      addDigitsColumn(segment,'phone',normalized,i);
    }
  }
  if(segment.fields[column])return;
  if(numericCell.test(text)||text.length<=128&&/^[a-z0-9_+;.,|:/() -]+$/.test(text)&&/\d{5}/.test(text)){
    addDigitsColumn(segment,column,text,i);return;
  }
  // A single full-name field is already tokenized for name lookups.
  if(column===m.person&&hasCellValue(value(row,m,'person')))return;
  for(const word of text.split(' '))if(word)segment.words.add(word,i);
}
function addDigitsColumn(segment,column,text,row){
  let c=segment.digits.get(column);
  if(!c)segment.digits.set(column,c={column,values:[],width:0});
  c.values[row]=text;
  if(text.length>c.width)c.width=text.length;
  segment.memory+=16+text.length*2;
}
async function storeDigitColumns(segment,out){
  const list=[];
  for(const {column,values,width} of segment.digits.values()){
    // Transpose before compression: repeated country codes, year digits and
    // runs of consecutive row numbers stay next to one another on disk.
    const n=segment.n;
    let raw;
    if(width<=128){
      raw=new Uint8Array(width*n);
      for(let row=0;row<values.length;row++){
        const s=values[row];if(!s)continue;
        for(let j=0;j<s.length;j++)raw[j*n+row]=s.charCodeAt(j);
      }
    }else raw=idxEncoder.encode(JSON.stringify(values));
    const [data]=compactBytes(raw);
    const part={at:out.size,len:data.length,plain:raw.length,width,column,crc:indexCheck(data)};
    if(width<=128){
      const present=new Uint8Array(128);
      for(let i=0;i<raw.length;i++)present[raw[i]]=1;
      part.chars='';
      for(let i=1;i<present.length;i++)if(present[i])part.chars+=String.fromCharCode(i);
    }
    list.push(part);
    await out.write(data);
  }
  return list;
}
// Separate bounded, non-evicting prefix for substring scans. A sequential
// walk over a table larger than the LRU used to flush every useful entry.
// Count one byte per ASCII character and the actual typed-array allocation.
function numericCache(idx,part,ref){
  if(!idx.resident)return keepDirectory(idx,part,ref);
  if(idx.room>=ref.weight&&!idx.resident.has(part)){
    idx.resident.set(part,ref);idx.room-=ref.weight;
  }
  return ref;
}
function cachedNumber(idx,key){
  return idx.resident?.get(key)||idx.cache.get(key);
}
// Use an optional WebAssembly SIMD loop for the large, frequently searched
// ASCII columns. Keep one representation per column, including row remapping.
let vectorModule,numericKernel;
function newVectorKernel(){
  if(!vectorModule)vectorModule=new WebAssembly.Module(Uint8Array.from(atob(DIGITSB64),c=>c.charCodeAt(0)));
  return new WebAssembly.Instance(vectorModule).exports;
}
function asciiColumn(buf,width,positions,planes=false){
  const extra=positions?.byteLength||0;
  if(buf.length>=262144&&typeof DIGITSB64==='string'&&vectorModule!==null){
    try{
      // Retaining a WebAssembly.Memory per numeric column can exhaust
      // the address space before the SQLite reader can open. Keep plain
      // bytes in the column cache and share one workspace per worker.
      const {memory,match,planes:scanPlanes}=numericKernel??=newVectorKernel();
      const size=buf.length,out=(size+287)&~3,n=Math.ceil(size/width/32);
      const pages=Math.ceil((out+4*n)/65536);
      if(pages>memory.buffer.byteLength/65536)memory.grow(pages-memory.buffer.byteLength/65536);
      return {weight:size+extra,scan(q,mask){
        if(!q.length||q.length>(planes?width:width-1))return;
        const pattern=new Uint8Array(memory.buffer,0,128),bits=new Uint32Array(memory.buffer,out,n);
        const data=new Uint8Array(memory.buffer,128,out-128);
        data.set(buf);data.fill(0,size);
        for(let i=0;i<q.length;i++)pattern[i]=q.charCodeAt(i);
        if(planes){
          const rows=size/width;
          scanPlanes(rows,width,q.length,out);
          if(rows&31)bits[n-1]&=0xffffffff>>>(32-(rows&31));
        }else{
          bits.fill(0);
          match(size,width,q.length,out);
        }
        if(!positions){
          for(let w=0;w<n;w++)mask[w]|=bits[w];
        }else{
          for(let w=0;w<n;w++)for(let b=bits[w];b;b&=b-1){
            const i=positions[w*32+31-Math.clz32(b&-b)];
            mask[i>>>5]|=1<<(i&31);
          }
        }
      }};
    }catch{vectorModule=null}
  }
  if(!planes)return {text:idxDecoder.decode(buf),width,positions,weight:buf.length+extra};
}
// Reversible fixed-width decimal and YYYY-MM-DD blocks. An optional
// presence bitmap distinguishes an empty cell from literal zeroes.
// Use a 31-day grid (no timezone, leap-year or date normalization).
function packDecimal(raw,rows,width){
  if(width<3||width>12||rows<256||raw.length!==rows*width)return;
  const values=new Float64Array(rows);
  let lo=Infinity,hi=0,count=0,date;
  for(let i=0;i<rows;i++){
    if(!raw[i]){
      for(let j=1;j<width;j++)if(raw[j*rows+i])return;
      continue;
    }
    if(!count)date=width===10&&raw[4*rows+i]===45;
    let value=0;
    for(let j=0;j<width;j++){
      const c=raw[j*rows+i];
      if(date&&(j===4||j===7)){if(c!==45)return;continue}
      if((c-48>>>0)>9)return;
      value=value*10+(c-48);
    }
    if(date){
      const day=value%100,month=Math.floor(value/100)%100;
      if(!day||day>31||!month||month>12)return;
      value=(Math.floor(value/10000)*12+month-1)*31+day-1;
    }
    lo=Math.min(lo,value);hi=Math.max(hi,value);
    values[i]=value;count++;
  }
  if(!count||hi-lo>0xffffffff)return;
  const bits=32-Math.clz32(hi-lo),offset=count===rows?0:Math.ceil(rows/8);
  const data=new Uint8Array(Math.max(1,offset+Math.ceil(bits*count/8)));
  let bit=0;
  for(let i=0;i<rows;i++)if(raw[i]){
    if(offset)data[i>>>3]|=1<<(i&7);
    if(bits)putPacked(data,offset,bit,bits,values[i]-lo);
    bit+=bits;
  }
  return {data,decimal:[lo,bits,count,Number(date)]};
}
function unpackDecimal(data,part,rows){
  const {width,plain,decimal}=part,[lo,bits,count,date]=decimal;
  const offset=count===rows?0:Math.ceil(rows/8);
  checkIndex(Number.isInteger(rows)&&rows>0&&rows<=524288&&width>=3&&width<=12&&plain===width*rows&&
    Number.isSafeInteger(lo)&&lo>=0&&Number.isInteger(bits)&&bits>=0&&bits<=32&&
    Number.isInteger(count)&&count>0&&count<=rows&&(date===0||date===1&&width===10)&&
    data.length===Math.max(1,offset+Math.ceil(bits*count/8)));
  const out=new Uint8Array(plain),limit=date?3720000:10**width;
  let used=0;
  for(let i=0;i<rows;i++){
    if(offset&&!(data[i>>>3]&(1<<(i&7))))continue;
    let v=lo+(bits?getPacked(data,offset,used*bits,bits):0);
    checkIndex(v<limit);used++;
    let j=width;
    if(date){
      const day=v%31+1,m=Math.floor(v/31),month=m%12+1;
      out[9*rows+i]=48+day%10;out[8*rows+i]=48+(day/10|0);
      out[7*rows+i]=45;out[6*rows+i]=48+month%10;
      out[5*rows+i]=48+(month/10|0);out[4*rows+i]=45;
      v=Math.floor(m/12);j=4;
    }
    // Split two digits at a time. Some fixed prefixes exceed uint32.
    for(;j>1;j-=2){
      const pair=v%100;
      out[(j-1)*rows+i]=48+pair%10;
      out[(j-2)*rows+i]=48+(pair/10|0);
      v=Math.floor(v/100);
    }
    if(j)out[i]=48+v;
  }
  checkIndex(used===count);
  return out;
}
function digitBytes(bytes,part,rows){
  return part.decimal?unpackDecimal(bytes,part,rows):part.len===part.plain?bytes:unpackBytes(bytes,part.plain);
}
// Each plane stores a pair of consecutive decimal digits. The unused
// leading nibble of an odd width and both nibbles of a missing cell are F.
// One SIMD workspace serves every source owned by this worker.
const bcdPair=Uint8Array.from({length:100},(_,v)=>(v/10<<4)|v%10);
function packedDigitColumn(rows,width,source,present){
  if(rows<1024||width<3||width>12||typeof DIGITSB64!=='string'||vectorModule===null)return;
  let kernel;
  try{kernel=numericKernel??=newVectorKernel()}catch{vectorModule=null;return}
  if(!kernel.packed)return;
  const planes=(width+1)>>>1,buf=new Uint8Array(rows*planes);
  const patterns=new Uint16Array(planes);
  const limit=10**width;
  let count=0;
  for(let i=0;i<rows;i++){
    if(present&&!present(i)){
      for(let j=0;j<planes;j++)buf[j*rows+i]=255;
      continue;
    }
    let v=source(i,count++);
    checkIndex(v>=0&&v<limit);
    for(let j=planes-1;j>0;j--){
      buf[j*rows+i]=bcdPair[v%100];
      v=Math.floor(v/100);
    }
    buf[i]=bcdPair[v]|(width&1?240:0);
  }
  // Skip alignments that would touch an impossible constant pair.
  for(let j=0;j<planes;j++){
    const start=j*rows,first=buf[start];
    let k=start+1;
    while(k<start+rows&&buf[k]===first)k++;
    patterns[j]=k===start+rows?first:256;
  }
  return packedScanner(kernel,rows,width,buf,patterns,count);
}
// Do not retain the decoder callback or its original I/O buffers.
function packedScanner(kernel,rows,width,buf,patterns,count){
  function scan(q,mask,anchored=false,exact=false){
    if(!q.length||q.length>width||exact&&q.length!==width||/[^0-9]/.test(q))return;
    const {memory,packed}=kernel,out=(buf.length+287)&~3,n=Math.ceil(rows/32);
    const pages=Math.ceil((out+4*n)/65536);
    if(pages>memory.buffer.byteLength/65536)memory.grow(pages-memory.buffer.byteLength/65536);
    const pattern=new Uint8Array(memory.buffer,0,64),bits=new Uint32Array(memory.buffer,out,n);
    let copied=false;
    outer:for(let start=width&1;start<=(width&1)+(anchored?0:width-q.length);start++){
      const first=start>>>1,len=((start&1)+q.length+1)>>>1;
      pattern.fill(0);
      for(let k=0;k<q.length;k++){
        const j=((start+k)>>>1)-first,shift=(start+k)&1?0:4;
        pattern[j]|=(q.charCodeAt(k)-48)<<shift;
        pattern[32+j]|=15<<shift;
      }
      for(let j=0;j<len;j++)if(patterns[first+j]<256&&
        (patterns[first+j]&pattern[32+j])!==pattern[j])continue outer;
      if(!copied){new Uint8Array(memory.buffer,128,buf.length).set(buf);bits.fill(0);copied=true}
      packed(rows,first*rows,len,out);
    }
    if(!copied)return;
    if(rows&31)bits[n-1]&=0xffffffff>>>(32-(rows&31));
    for(let j=0;j<n;j++)mask[j]|=bits[j];
  }
  return {weight:buf.byteLength+192,count,dense:count===rows,scan,anchored:(q,m,e)=>scan(q,m,true,e)};
}
function compressedColumn(idx,seg,part,bytes){
  const [lo,bits,count,date]=part.decimal||[];
  if(!part.decimal||date)return calendarColumn(idx,seg,part,bytes);
  const n=seg.n,offset=count===n?0:Math.ceil(n/8);
  checkIndex(Number.isInteger(bits)&&bits>=0&&bits<=32&&Number.isInteger(count)&&count>0&&count<=n&&
    Number.isSafeInteger(lo)&&lo>=0&&bytes.length===Math.max(1,offset+Math.ceil(bits*count/8)));
  const ref=packedDigitColumn(n,part.width,(i,k)=>lo+(bits?getPacked(bytes,offset,k*bits,bits):0),
    offset?i=>bytes[i>>>3]&(1<<(i&7)):null);
  if(ref){checkIndex(ref.count===count);return numericCache(idx,part,ref)}
}
function cachedIdColumn(codes,parts){
  const first=String(parts[0].min).length-1;
  if(first===String(parts.at(-1).max).length-1){
    const base=10**first;
    const ref=packedDigitColumn(codes.length,first,i=>codes[i]-base,i=>codes[i]);
    if(ref)return ref;
  }
  return idColumn(codes);
}
// Dense calendar pages use day codes, typically one or two bytes per
// row. Build a per-code match table once for each query instead of scanning
// the same ten ASCII planes for every row or retaining strings for dates.
function calendarColumn(idx,seg,part,bytes){
  const [lo,bits,count,date]=part.decimal||[];
  if(!date||count!==seg.n||bits>16||count<1024||part.width!==10||
    !Number.isInteger(bits)||bits<0||!Number.isSafeInteger(lo)||lo<372000||
    lo+2**bits>3720000||bytes.length!==Math.max(1,Math.ceil(bits*count/8)))return;
  // Fixed byte widths are already in the desired layout on little-endian
  // machines. Do not copy full birth-date columns just to reconstruct them.
  const direct=bits===8||bits===16&&!(bytes.byteOffset&1)&&new Uint8Array(new Uint16Array([1]).buffer)[0]===1;
  const codes=direct?(bits===8?bytes:new Uint16Array(bytes.buffer,bytes.byteOffset,count)):
    bits<=8?new Uint8Array(count):new Uint16Array(count);
  let high=direct?2**bits-1:0;
  if(!direct)for(let i=0;i<count;i++){
    const code=bits?getPacked(bytes,0,i*bits,bits):0;
    codes[i]=code;if(code>high)high=code;
  }
  const format=value=>{
    const month=value/31|0,year=month/12|0;
    return String(year)+'-'+String(month%12+1).padStart(2,'0')+'-'+String(value%31+1).padStart(2,'0');
  };
  const scan=(q,mask,prefix=false,exact=false)=>{
    if(q.length>10||exact&&q.length!==10)return;
    const flags=new Uint8Array(high+1);
    let found=false;
    if(/^\d+$/.test(q)&&!prefix){
      if(q.length>4)return;
      const two=Uint8Array.from({length:32},(_,n)=>Number(String(n).padStart(2,'0').includes(q)));
      let matched=0;
      for(let i=0,v=lo;i<=high;i++,v++){
        if(!i||v%372===0)matched=Number(String(v/372|0).includes(q));
        const hit=matched|two[(v/31|0)%12+1]|two[v%31+1];
        flags[i]=hit;if(hit)found=true;
      }
    }else{
      for(let i=0;i<=high;i++){
        const text=format(lo+i);
        if(prefix?text.startsWith(q):text.includes(q))flags[i]=found=true;
      }
    }
    if(!found)return;
    for(let i=0;i<count;i++)if(flags[codes[i]])mask[i>>>5]|=1<<(i&31);
  };
  const ref={dense:true,weight:codes.byteLength+256,scan,
    anchored:(q,mask,exact)=>scan(q,mask,true,exact),
    ages({year,md},mask){
      // The packed representation can encode a malformed day (e.g. 31/02).
      // Retain the ordinary parser's fallback for those entries.
      const flags=new Uint8Array(high+1);
      for(let y=year-1;y<=year;y++){
        if(y<1000||y>9999)continue;
        for(let month=1;month<=12;month++){
          const days=new Date(y,month,0).getDate();
          for(let day=1;day<=days;day++){
            const code=(y*12+month-1)*31+day-1-lo;
            if(code>=0&&code<=high&&y===year-Number(month*100+day>md))flags[code]=1;
          }
        }
      }
      for(let i=0;i<count;i++)if(flags[codes[i]])mask[i>>>5]|=1<<(i&31);
      return true;
    }};
  return numericCache(idx,part,ref);
}
function digitColumn(idx,seg,part,bytes){
  checkIndex(indexCheck(bytes)===part.crc);
  return compressedColumn(idx,seg,part,bytes)||decodedColumn(idx,seg,part,digitBytes(bytes,part,seg.n));
}
function decodedColumn(idx,seg,part,raw){
  let ref;
  if(part.width<=32||part.chars!=null){
    checkIndex(part.width<=128&&raw.length===seg.n*part.width);
    const width=part.width+1;
    let count=0;
    for(let i=0;i<seg.n;i++)if(raw[i])count++;
    const rows=count*(width+4)<seg.n*width?new Uint32Array(count):null;
    if(!rows){
      ref=asciiColumn(raw,part.width,null,true);
      if(ref){
        ref.addPairs=(bits,stride)=>{
          const rows=seg.n;
          for(let j=rows;j<raw.length;j+=rows){
            for(let i=0;i<rows;i++){
              const a=raw[j-rows+i]-48,b=raw[j+i]-48;
              if((a>>>0)<10&&(b>>>0)<10)bits[(10*a+b)*stride+(i>>>5)]|=1<<(i&31);
            }
          }
        };
        ref.dense=count===seg.n;
        if(ref.dense&&part.width===10)ref.ages=(date,mask)=>dateMatches(raw,seg.n,1,date,mask);
        ref.anchored=(q,mask,exact)=>matchAnchored(raw,seg.n,part.width,q,mask,exact);
        return numericCache(idx,part,ref);
      }
    }
    const buf=new Uint8Array((rows?count:seg.n)*width);
    for(let i=0,k=0;i<seg.n;i++){
      if(!raw[i])continue;
      const dest=(rows?k:i)*width;
      if(rows)rows[k++]=i;
      for(let j=0;j<part.width;j++)buf[dest+j]=raw[j*seg.n+i];
    }
    ref=asciiColumn(buf,width,rows);
    ref.dense=count===seg.n;
    if(ref.dense&&part.width===10)ref.ages=(date,mask)=>dateMatches(buf,1,width,date,mask);
    ref.anchored=(q,mask,exact)=>matchAnchored(buf,rows?.length??seg.n,width,q,mask,exact,rows,true);
  }else{
    const rows=JSON.parse(idxDecoder.decode(raw));
    checkIndex(Array.isArray(rows)&&rows.length<=seg.n);
    ref={rows,weight:raw.length*2+rows.length*8};
  }
  return numericCache(idx,part,ref);
}
// Use the date planes only when every value is a complete yyyy-mm-dd,
// yyyy/mm/dd or yyyy.mm.dd. Any unsupported cell sends the segment back
// to the regular date parser. No age dependent on today's date is persisted.
function dateMatches(bytes,step,stride,{year,md},mask){
  const days=[0,31,28,31,30,31,30,31,31,30,31,30,31];
  const sep=c=>c===45||c===46||c===47;
  const digit=c=>c>=48&&c<=57;
  const n=stride===1?step:bytes.length/stride;
  for(let i=0,at=0;i<n;i++,at+=stride){
    const a=bytes[at],b=bytes[at+step],c=bytes[at+step*2],d=bytes[at+step*3],
      e=bytes[at+step*5],f=bytes[at+step*6],g=bytes[at+step*8],h=bytes[at+step*9];
    if(!sep(bytes[at+step*4])||!sep(bytes[at+step*7])||!digit(a)||!digit(b)||!digit(c)||
       !digit(d)||!digit(e)||!digit(f)||!digit(g)||!digit(h))return false;
    const y=a*1000+b*100+c*10+d-53328,m=e*10+f-528,day=g*10+h-528;
    if(y<1000||m<1||m>12||day<1||day>days[m]+Number(m===2&&y%4===0&&(y%100!==0||y%400===0)))continue;
    if(y===year-Number(m*100+day>md))mask[i>>>5]|=1<<(i&31);
  }
  return true;
}
// Column-major bytes have no separator plane at full width. The compact
// row-major fallback always has a NUL and may map sparse positions.
function matchAnchored(raw,n,width,q,mask,exact,positions,flat=false){
  if(!q.length||q.length>width)return;
  const step=flat?1:n,stride=flat?width:1;
  for(let row=0,at=0;row<n;row++,at+=stride){
    if(raw[at]!==q.charCodeAt(0))continue;
    if(exact&&q.length<width&&raw[at+q.length*step])continue;
    let j=1;
    while(j<q.length&&raw[at+j*step]===q.charCodeAt(j))j++;
    if(j===q.length){
      const i=positions?positions[row]:row;
      mask[i>>>5]|=1<<(i&31);
    }
  }
}
function addColumnMatches(ref,q,mask,op){
  if(op&&ref.anchored)return ref.anchored(q,mask,op==='equal');
  if(ref.scan)return ref.scan(q,mask);
  if(ref.rows){
    ref.rows.forEach((v,i)=>{if(v&&(op==='equal'?v===q:op==='prefix'?v.startsWith(q):v.includes(q)))mask[i>>>5]|=1<<(i&31)});
    return;
  }
  const {text,width}=ref;
  for(let p=text.indexOf(q);p>=0;){
    const k=Math.floor(p/width),i=ref.positions?ref.positions[k]:k;
    mask[i>>>5]|=1<<(i&31);
    p=text.indexOf(q,(k+1)*width);
  }
}
function decodeNumbers(part,bytes,emit){
  checkIndex(indexCheck(bytes)===part.crc);
  if(!part.count)return new Float64Array(bytes.buffer);
  const raw=part.plain===part.len?bytes:unpackBytes(bytes,part.plain);
  const values=emit?null:new Float64Array(part.count);
  if(part.delta){
    const r={p:0};
    let key=0,row=0;
    for(let i=0;i<part.count;i++){
      key+=getV(raw,r);
      const d=getV(raw,r);
      row+=(d>>>1)^-(d&1);
      checkIndex(key>=10&&key<2000000000&&row>=0&&row<idStride);
      if(emit)emit(key,row);
      else values[i]=key*idStride+row;
    }
    checkIndex(r.p===raw.length);
    return values;
  }
  const codes=unpackVector(raw,part.count*2);
  for(let j=0;j<part.count;j++){
    const row=codes[part.count+j],key=codes[j];
    checkIndex(key>=10&&key<2000000000&&row<idStride);
    if(emit)emit(key,row);
    else values[j]=key*idStride+row;
  }
  return values;
}
// Each sorted ID includes a leading 1 sentinel so that leading zeroes
// survive compression. Keep the integer directly on dense pages, without
// constructing a second, fixed-width decimal string per record.
let digitLookup;
function idColumn(codes){
  return {weight:codes.byteLength,addPairs(bits,stride){
    for(let i=0;i<codes.length;i++){
      for(let n=codes[i];n>=100;n=n/10|0)bits[n%100*stride+(i>>>5)]|=1<<(i&31);
    }
  },scan(q,mask){
    if(!/^\d{1,9}$/.test(q))return;
    const target=Number(q);
    if(q.length<=3){
      // Overlap four-digit windows by q.length - 1 digits. The last
      // window starts with the sentinel and has no implicit zero padding.
      if(digitLookup?.q!==q){
        const four=new Uint8Array(10000),top=new Uint8Array(10000);
        for(let i=0;i<10000;i++){
          const value=String(i);
          four[i]=+value.padStart(4,'0').includes(q);
          top[i]=+value.slice(1).includes(q);
        }
        digitLookup={q,four,top};
      }
      const {four,top}=digitLookup;
      const step=q.length===2?1000:q.length===3?100:10000;
      for(let i=0;i<codes.length;i++){
        let n=codes[i];
        while(n>=10000&&!four[n%10000])n=n/step|0;
        if(n>=10000||top[n])mask[i>>>5]|=1<<(i&31);
      }
    }else{
      // Keep the modulus constant in the hot loop. There are at most
      // six legal windows. The leading 1 marks the real length, including
      // zero-padded IDs, and is never part of a match.
      const scan=mod=>{
        for(let i=0;i<codes.length;i++){
          let n=codes[i];
          while(n>=mod){
            if(n%mod===target){mask[i>>>5]|=1<<(i&31);break}
            n=n/10|0;
          }
        }
      };
      switch(q.length){
        case 4:scan(10000);break;
        case 5:scan(100000);break;
        case 6:scan(1000000);break;
        case 7:scan(10000000);break;
        case 8:scan(100000000);break;
        case 9:scan(1000000000);break;
      }
    }
  }};
}
// Sorted pages also support substring search. Sparse or prefixed IDs
// use fixed-pitch ASCII and the existing SIMD or String.indexOf scan.
// The NUL separator prevents hits spanning two different records.
let decimalPairs;
function numericText(idx,seg,group,jobs,add){
  const parts=group.numbers;
  const cached=cachedNumber(idx,parts);
  if(cached){add(cached);return}
  const prefix=group.prefix||'',width=prefix.length+String(parts.at(-1).max).length;
  const count=parts.reduce((n,p)=>n+p.count,0);
  checkIndex(width>=2&&width<=18&&count<=seg.n);
  const codes=!prefix&&width>=5&&count>=seg.n/2?new Uint32Array(seg.n):null;
  const positions=!codes&&count*(width+4)<seg.n*width?new Uint32Array(count):null;
  const buf=codes?null:new Uint8Array((positions?count:seg.n)*width);
  decimalPairs??=Uint16Array.from({length:100},(_,i)=>((48+Math.floor(i/10))<<8)|(48+i%10));
  let remaining=parts.length,k=0;
  function write(code,row){
    checkIndex(row<seg.n);
    if(codes){codes[row]=code;return}
    const dest=positions?k:row;
    if(positions)positions[k++]=row;
    let at=(dest+1)*width-1;
    while(code>=100){
      const pair=decimalPairs[code%100];
      buf[--at]=pair&255;buf[--at]=pair>>>8;code=(code/100)|0;
    }
    if(code>1)buf[--at]=48+code%10;
    checkIndex(at>=dest*width+prefix.length);
    for(let j=prefix.length-1;j>=0;j--)buf[--at]=prefix.charCodeAt(j);
  }
  function accept(values){
    // A cold substring scan streams pairs into the final buffer. Only
    // cached pages and legacy indexes already have packed Float64 values.
    if(values)for(let i=0;i<values.length;i++){
      const v=values[i],key=Math.floor(v/idStride);
      write(key,v-key*idStride);
    }
    if(!--remaining)add(numericCache(idx,parts,codes?cachedIdColumn(codes,parts):asciiColumn(buf,width,positions)));
  }
  for(const part of parts){
    if(idx.cache.has(part))accept(idx.cache.get(part).values);
    else jobs.push({at:part.at,n:part.len,view:!!part.count,apply:b=>accept(decodeNumbers(part,b,write))});
  }
}
// A long numeric substring corresponds to a small union of intervals in
// the existing sorted ID pages. Enumerate only the possible leading digits.
// The sentinel digit is never included in the pattern, even for leading zeros.
function substringRanges(q,width){
  const ranges=[];
  for(let len=q.length;len<=width;len++){
    for(let left=0;left<=len-q.length;left++){
      const count=10**left,scale=10**(len-left-q.length);
      for(let i=0;i<count;i++){
        const start=10**len+(i*10**q.length+Number(q))*scale;
        ranges.push([start,start+scale-1]);
      }
    }
  }
  return ranges.sort((a,b)=>a[0]-b[0]);
}
// Reuse the bytes freed by integer ID storage for common two-digit
// searches. Build only from validated resident columns after idle loading.
// Keep small address columns separate so the merged view can suppress
// hidden addresses. A changed mapping can always use the regular scanner.
function warmPairs(idx,seg){
  const stride=Math.ceil(seg.n/32),size=400*stride;
  if(size>idx.room||seg.pairs)return;
  const members=new Set();
  for(const part of seg.digits){
    if(part.width>=9&&part.column!=='phone'&&idx.resident.get(part)?.addPairs)members.add(part);
  }
  for(const group of [seg,...seg.routes||[]]){
    if(idx.resident.get(group.numbers)?.addPairs)members.add(group.numbers);
  }
  if(members.size<2)return;
  const bits=new Uint32Array(100*stride);
  for(const key of members)idx.resident.get(key).addPairs(bits,stride);
  seg.pairs={members,bits};
  idx.room-=size;
}
function possibleDigits(places,text){
  if(!places||!/^\d+$/.test(text))return true;
  outer:for(let j=0;j+text.length<=places.length;j++){
    for(let i=0;i<text.length;i++)if(!(places[i+j]&(1<<(text.charCodeAt(i)-48))))continue outer;
    return true;
  }
  return false;
}
function fixedAgeMatches(seg,age,mask){
  if(!seg.fixedAges||!age.fixed)return;
  const data=Uint8Array.from(atob(seg.fixedAges),c=>c.charCodeAt(0));
  const cursor={p:0};
  let row=-1;
  while(cursor.p<data.length){
    const gap=getV(data,cursor),months=getV(data,cursor)-1;
    row+=gap;
    checkIndex(gap>0&&row<seg.n&&months<120000);
    if(months>=0&&Math.floor(months/12)===age.years)mask[row>>>5]|=1<<(row&31);
    else mask[row>>>5]&=~(1<<(row&31));
  }
}
function freeNumbers(idx,states,q,masks,stale,request){
  const jobs=[],decode=[];
  let remaining=24*1048576;
  for(const state of states){
    const {seg}=state,mask=masks.get(state);
    if(q.nativeMask)mask.set(q.nativeMask);
    const quick=q.quickPair===true||q.quickPair&&q.quickPair.has(seg);
    if(q.quickPair&&q.quickPair!==true){
      const saved=q.quickPair.get(seg);
      if(saved)for(let j=0;j<mask.length;j++)mask[j]|=saved[j];
    }
    let paired;
    if(!quick&&seg.pairs&&q.field==null&&!q.anchor&&!q.phoneOnly&&!q.alias&&/^\d{2}$/.test(q.raw)){
      const {members,bits}=seg.pairs;
      if(!q.hidden||!seg.digits.some(p=>members.has(p)&&q.hidden.skip.has(p.column))){
        paired=members;
        const at=Number(q.raw)*mask.length;
        for(let i=0;i<mask.length;i++)mask[i]|=bits[at+i];
      }
    }
    for(const part of seg.digits){
      if((q.nativePending||q.nativeMask)&&nativeDecimal(part)&&!q.hidden?.skip.has(part.column))continue;
      if(quick&&!q.quickSkip.has(part.column)||paired?.has(part))continue;
      if(q.field!=null&&part.column!==q.field)continue;
      let terms,op=q.anchor;
      if(q.phoneOnly){
        if(part.column!=='both'&&part.column!=='phone')continue;
        const verify=part.column==='phone'&&(q.checkPhone??verifyPhone(idx.meta,seg));
        if(verify)op=null;
        terms=[verify?q.alias.replace(/^0+(?=\d)/,''):q.alias];
      }else terms=part.column==='both'&&q.alias!==q.raw?[q.raw,q.alias]:[part.column==='phone'?q.alias:q.raw];
      if(q.age&&part.width!==10)continue;
      const valid=q.age?[q.raw]:terms.filter(term=>term&&term.length<=part.width&&(q.field!=null||possibleDigits(part.places,term))&&
        (!part.chars||[...term].every(c=>part.chars.includes(c))));
      // Even a digit absent from this column can prove an empty answer.
      // Sparse columns must still check the shared token dictionary.
      if(!valid.length&&q.field==null)continue;
      const add=ref=>{
        if(q.age){
          state.denseField=!!ref.ages?.(q.age,mask);
          if(state.denseField)fixedAgeMatches(seg,q.age,mask);
          return;
        }
        const hide=q.hidden?.skip.has(part.column);
        const dest=!hide?mask:q.hidden.blocked?new Uint32Array(mask.length):
          (q.hidden.address??=new Uint32Array(mask.length));
        if(q.field!=null&&ref.dense)state.denseField=true;
        for(const term of valid)addColumnMatches(ref,term,dest,op);
        if(hide&&q.hidden.blocked)mergeVisible(mask,dest,state.seg,q.hidden.blocked);
      };
      const cached=cachedNumber(idx,part);
      if(cached)add(cached);
      else if(!part.decimal&&stale&&typeof DecompressionStream==='function'&&part.plain>=262144&&
        part.plain<=remaining&&part.plain>part.len&&(part.width<=32||part.chars!=null)){
        remaining-=part.plain;
        jobs.push({at:part.at,n:part.len,apply:b=>{
          checkIndex(indexCheck(b)===part.crc);
          decode.push(async()=>{
            const raw=await inflateKeys(b,part.plain);
            if(!stale())add(decodedColumn(idx,seg,part,raw));
          });
        }});
      }else jobs.push({at:part.at,n:part.len,apply:b=>add(digitColumn(idx,seg,part,b))});
    }
    if(q.nativePending||q.nativeMask||quick||!q.raw||q.field!=null)continue;
    for(const group of [seg,...seg.routes||[]]){
      if(paired?.has(group.numbers))continue;
      const prefix=group.prefix||'';
      if(!group.numbers?.length||q.raw.length>9+prefix.length||
        ![...q.raw].every(c=>'0123456789'.includes(c)||prefix.includes(c)))continue;
      const digitsOnly=/^\d+$/.test(q.raw),maxWidth=String(group.numbers.at(-1).max).length-1;
      if(digitsOnly&&q.raw.length>maxWidth)continue;
      const cached=cachedNumber(idx,group.numbers);
      // If the possible prefixes cover most of the sorted pages, decode
      // once into the worker cache instead of doing the same work twice.
      if(!cached&&digitsOnly&&maxWidth-q.raw.length<=3&&
         (maxWidth===q.raw.length||10**(maxWidth-q.raw.length)<group.numbers.length)){
        q.ranges??=new Map();
        if(!q.ranges.has(maxWidth))q.ranges.set(maxWidth,substringRanges(q.raw,maxWidth));
        lookupNumbers(idx,[{seg,pages:group.numbers,mask}],q.ranges.get(maxWidth));
        continue;
      }
      numericText(idx,seg,group,jobs,ref=>addColumnMatches(ref,q.raw,mask));
    }
    if(!request&&jobs.length>=128)gatherRanges(idx.file,jobs.splice(0));
  }
  if(request&&jobs.length){
    return readDigitRanges(idx.file,jobs,decode,request,stale);
  }
  gatherRanges(idx.file,jobs);
  if(decode.length)return Promise.all(decode.map(run=>run()));
}
function mergeVisible(mask,found,seg,blocked){
  // Segment boundaries normally align to full words. Manual imports may
  // have a shorter final block, so also handle non-aligned starts.
  const first=seg.start>>>5,shift=seg.start&31;
  for(let i=0;i<mask.length;i++){
    const hidden=shift?(blocked[first+i]>>>shift)|(blocked[first+i+1]<<(32-shift)):blocked[first+i];
    mask[i]|=found[i]&~hidden;
  }
}
function wordMaskKey(q){
  if(q.special)return 'special:'+JSON.stringify([q.group,q.special,q.typed])+':';
  if(!q.free&&q.chars!=null&&q.group!=null){
    if(!q.exact&&!q.edge&&q.chars)return 'name:'+JSON.stringify([q.chars,[q.group]])+':';
    return 'field:'+JSON.stringify([q.group,q.chars,!!q.exact,q.edge])+':';
  }
  if(q.nameTerm)return 'name:'+JSON.stringify([q.nameTerm,q.groups])+':';
  return q.raw&&q.field==null?(q.hidden?'home:':'word:')+JSON.stringify([q.raw,q.alias])+':':null;
}
function addNumericMatches(idx,states,q,masks){
  if(q.parallel){
    for(const s of states){
      const mask=masks.get(s),extra=q.parallel.get(s.seg);
      if(extra){
        if(q.denseSegment===s.seg)s.denseField=true;
        for(let i=0;i<mask.length;i++)mask[i]|=extra[i];
      }else freeNumbers(idx,[s],q,masks);
    }
  }else if(q.blank||q.alias||q.raw&&/^[a-z0-9_+;.,|:/() -]+$/.test(q.raw))freeNumbers(idx,states,q,masks);
}
function freeMatches(idx,states,q){
  if(q.prepared?.complete&&states.length===1&&q.prepared.seg===states[0].seg)
    return new Map([[states[0],q.prepared.mask]]);
  if(q.quickMask)return new Map(states.map(s=>[s,q.quickMask(s.seg)]));
  const masks=new Map(states.map(s=>[s,new Uint32Array(Math.ceil(s.seg.n/32))]));
  // A search such as "first last" can reuse the complete mask for "first".
  // The intersection mutates its inputs, so return copies on cache hits.
  const key=wordMaskKey(q);
  const prepared=states.length===1&&q.prepared?.seg===states[0].seg;
  if(key&&!prepared){
    states=states.filter(state=>{
      const entry=idx.cache.get(key+state.seg.start);
      if(!entry||entry.scope!==q.hidden?.blocked)return true;
      masks.set(state,entry.mask.slice());
      return false;
    });
    if(!states.length)return masks;
  }
  if(q.field!=null){
    // A fully populated numeric column accounts for every cell in this
    // segment. Unrelated words containing the same digits cannot add hits.
    for(const s of states)s.denseField=false;
    addNumericMatches(idx,states,q,masks);
    states=states.filter(s=>!s.denseField);
    if(!states.length)return masks;
    if(q.age||q.blank||q.invert){
      // A missing number can be a mixed text cell or an empty one.
      // Keep every candidate for the verifier, also after inversion.
      for(const s of states){masks.get(s).fill(q.invert?0:-1);s.verify=true}
      return masks;
    }
  }
  if(prepared){
    // Worker dictionaries cover text. Numeric terms must still include
    // column scans and ID pages before their masks can enter the cache.
    masks.set(states[0],q.prepared.mask);
    if(q.prepared.complete)return masks;
  }else{
    const groups=q.groups||[-1,-3,...idx.meta.ids,...(idx.meta.home?homeKeys:[])];
    const segments=states.map(s=>s.seg);
    q.groups=groups;
    q.cache??=new WeakMap();
    primeTerms(idx,segments,q);
    for(const group of groups){
      for(const state of states){
        const found=readMatching(idx,state.seg,{group,match:q.match,cache:q.cache,chars:q.chars});
        if(!found)continue;
        if(q.field!=null)state.verify=true;
        const mask=masks.get(state);
        if(q.hidden?.skip.has(group))mergeVisible(mask,found,state.seg,q.hidden.blocked);
        else for(let i=0;i<mask.length;i++)mask[i]|=found[i];
      }
    }
  }
  if(q.field==null)addNumericMatches(idx,states,q,masks);
  if(key)for(const state of states){
    const {seg}=state;
    const mask=masks.get(state).slice();
    keepDirectory(idx,key+seg.start,{weight:mask.byteLength+96,mask,scope:q.hidden?.blocked});
  }
  return masks;
}

// Prepare frequently used index columns in small batches during idle periods.
// Keep a global budget across databases, and leave room in each LRU for
// word dictionaries. No records or extra index files are written to disk.
let warmCycle=0,lastDigitRequest=-Infinity,warmPaused=false;
// Idle reads belong to the same lane as the subsequent word search. Never
// decode a large dictionary synchronously on the UI's SQLite reader.
async function warmDictionary(idx,lex,cycle){
  const size=lex.raw||lex.len;
  if(idx.keyBytes.has(lex)||size>idx.keyRoom||size>maxWordBytes)return;
  checkIndex(lex.at>=0&&lex.len>0&&lex.at+lex.len<=idx.file.size);
  const input=new Uint8Array(await idx.file.slice(lex.at,lex.at+lex.len).arrayBuffer());
  if(warmPaused||cycle!==warmCycle||idx.keyBytes.has(lex))return;
  const bytes=await dictionaryBytes(input,lex,idx);
  if(warmPaused||cycle!==warmCycle||idx.keyBytes.has(lex)||size>idx.keyRoom)return;
  idx.keyBytes.set(lex,bytes);idx.keyRoom-=size;
}
function nativeDecimal(part){
  if(!part.decimal)return part.width<=7&&typeof part.column==='number'&&/^[0-9]+$/.test(part.chars);
  return part.decimal.length===4&&part.column!=='phone'&&(!part.decimal[3]||
    part.width===10&&part.decimal[3]===1&&part.decimal[1]<=16);
}
function needsJavaScriptWordWarmup(idx){
  // Native batch owns dictionaries and posting pages. Keep this duplicate
  // JavaScript warmup cold; fallback queries still load on demand.
  return !!idx?.meta?.compact&&!!idx.file?.localBase&&!idx.file.nativeBatch;
}
function needsJavaScriptDigitWarmup(idx){
  // Numeric preload is independent from native word batches. Preserve the
  // JavaScript numeric path whenever the native numeric columns did not fit.
  return !!idx?.meta?.compact&&!!idx.file?.localBase&&!idx.file.nativeDigits;
}
function laneBudget(lanes){
  // A 20M-row index can have more numeric bytes than compressed disk
  // bytes. Share this ceiling across all lanes, including their dictionaries.
  return (navigator.deviceMemory>=8?486:navigator.deviceMemory>=4?304:112)*1048576/lanes;
}
async function warmColumn(idx,seg,part,cycle){
  const bytes=new Uint8Array(await idx.file.slice(part.at,part.at+part.len).arrayBuffer());
  const stale=()=>warmPaused||cycle!==warmCycle||cachedNumber(idx,part);
  if(stale())return;
  checkIndex(indexCheck(bytes)===part.crc);
  if(compressedColumn(idx,seg,part,bytes))return;
  const raw=part.decimal?unpackDecimal(bytes,part,seg.n):part.len===part.plain?bytes:part.plain<=maxWordBytes?
    await inflateKeys(bytes,part.plain):unpackBytes(bytes,part.plain);
  if(!stale())decodedColumn(idx,seg,part,raw);
}
// A single range request for the dictionaries and headers of a segment
// avoids a network round trip to the local server per individual field.
// Reuse the same validated buffers and memory allowance as foreground reads.
async function warmSegment(idx,seg,seen,cycle){
  const jobs=[],work=[];
  const stopped=()=>warmPaused||cycle!==warmCycle;
  const read=(at,n,apply)=>jobs.push({at,n,apply});
  for(const part of Object.values(seg.parts)){
    const lex=idx.meta.lex[part.lex],size=lex.basis?lex.len:lex.raw||lex.len;
    if(size>maxWordBytes||size>idx.keyRoom)continue;
    if(!directDictionary(part,lex)){
      if(idx.smallBytes&&!seen.has(lex)&&!idx.smallBytes.has(lex)){
        seen.add(lex);
        read(lex.at,lex.len,bytes=>{
          if(bytes.length<=idx.keyRoom){
            idx.smallBytes.set(lex,bytes);idx.keyRoom-=bytes.length;
          }
        });
      }
    }else if(!seen.has(lex)&&!idx.keyBytes.has(lex)){
      seen.add(lex);
      read(lex.at,lex.len,bytes=>work.push(async()=>{
        if(stopped()||idx.keyBytes.has(lex))return;
        const data=await dictionaryBytes(bytes,lex,idx);
        if(!stopped()&&!idx.keyBytes.has(lex)&&size<=idx.keyRoom){
          // Make verified bytes available immediately. Convert to the
          // smaller representation only after the other lexicons are ready.
          idx.keyBytes.set(lex,data);idx.keyRoom-=size;
        }
      }));
    }
    if(!part.vector&&part.info&&!idx.keyBytes.has(part)&&!nativeList(idx,part)){
      read(part.at,part.info,bytes=>{
        // As with a synchronous read, postingDirectory checks this header
        // before any offsets or checksums from it can be used.
        if(!idx.keyBytes.has(part)&&bytes.length<=idx.keyRoom){
          idx.keyBytes.set(part,bytes);idx.keyRoom-=bytes.length;
        }
      });
    }
  }
  for(const {slices,start,end} of rangeBatches(idx.file,jobs)){
    const data=new Uint8Array(await idx.file.readRanges(slices));
    if(stopped())return;
    applyRanges(jobs,start,end,data);
  }
  await Promise.all(work.map(job=>job()));
}
// Keep one compressed copy per posting page. Charge the physical
// length, so a table with large decoded lists cannot starve later tables.
async function warmPostings(idx,seg,cycle){
  const jobs=[];
  let left=idx.pageRoom;
  for(const s of Array.isArray(seg)?seg:[seg])for(const part of Object.values(s.parts)){
    if(nativeList(idx,part)||!part.len||part.len>left||part.len>2097152||idx.packed.has(part)||idx.expanded?.has(part))continue;
    left-=part.len;
    jobs.push({at:part.at+part.info,n:part.len,apply:bytes=>{
      if(bytes.length<=idx.pageRoom&&!idx.packed.has(part)){
        idx.packed.set(part,bytes);idx.pageRoom-=bytes.length;
      }
    }});
  }
  for(const {slices,start,end} of rangeBatches(idx.file,jobs)){
    const data=new Uint8Array(await idx.file.readRanges(slices));
    if(warmPaused||cycle!==warmCycle)return;
    applyRanges(jobs,start,end,data);
  }
}
function warmDigits(lanes=1,reserved=0){
  const cycle=++warmCycle,steps=[];
  const budget=Math.max(0,laneBudget(lanes)-reserved);
  const sources=collections.map(t=>t.indexFile).filter(needsJavaScriptDigitWarmup);
  const total=sources.reduce((sum,idx)=>sum+idx.meta.total,0);
  if(!total)return;
  // The native reader handles large posting pages. Small lists and
  // address vectors fit in a few batched reads. Fetch those first so
  // the first query need not wait for a synchronous request per segment.
  for(const idx of sources)if(idx.pageRoom&&idx.file.readRanges&&idx.file.nativeLists){
    const segs=idx.meta.segments;
    for(let k=0;k<segs.length;k+=8)steps.push(()=>warmPostings(idx,segs.slice(k,k+8),cycle));
  }
  for(const idx of sources)if(idx.keyRoom&&typeof DecompressionStream==='function'){
    const seen=new Set();
    for(const seg of idx.meta.segments){
      if(idx.file.readRanges)steps.push(()=>warmSegment(idx,seg,seen,cycle));
      else for(const part of Object.values(seg.parts)){
        const lex=idx.meta.lex[part.lex];
        if(seen.has(lex)||!directDictionary(part,lex))continue;
        seen.add(lex);
        steps.push(()=>warmDictionary(idx,lex,cycle));
      }
    }
  }
  for(const idx of sources)if(idx.keyBytes&&idx.file.readRanges){
    const seen=new Set();
    for(const seg of idx.meta.segments)steps.push(()=>{
      for(const part of Object.values(seg.parts)){
        const lex=idx.meta.lex[part.lex],data=idx.keyBytes.get(lex);
        if(!data||lex.basis||seen.has(lex)||!directDictionary(part,lex)||data.text!==undefined)continue;
        seen.add(lex);
        const dense=denseKeys(data,part.size);
        if(dense){idx.keyBytes.set(lex,dense);idx.keyRoom+=data.length-dense.weight}
      }
    });
  }
  for(const idx of sources)if(idx.pageRoom&&idx.file.readRanges&&!idx.file.nativeLists)
    for(const seg of idx.meta.segments)steps.push(()=>warmPostings(idx,seg,cycle));
  // Decoding Hebrew dictionaries often leaves part of the original
  // byte allowance unused. Materialize address codes only in that slack.
  for(const idx of sources)if(idx.packed)
    for(const seg of idx.meta.segments)steps.push(()=>{
      for(const part of Object.values(seg.parts)){
        if(!part.vector||!idx.packed.has(part)||idx.vectors?.has(part))continue;
        const size=part.rows*(part.size<=256?1:part.size<=65536?2:4);
        if(size>idx.keyRoom)continue;
        const {codes}=readAddressVector(idx,part,null);
        (idx.vectors??=new Map()).set(part,{codes});
        idx.keyRoom-=codes.byteLength;
      }
    });
  for(const idx of sources){
    idx.resident??=new Map();
    idx.room=Math.floor(budget*idx.meta.total/total);
    for(const [key,ref] of idx.resident){
      if(ref.weight>idx.room)idx.resident.delete(key);
      else idx.room-=ref.weight;
    }
    for(const seg of idx.meta.segments){
      const include=(size,key,work)=>{
        if(!cachedNumber(idx,key))steps.push(()=>{
          if(idx.room>=Math.min(size,1048576)&&!cachedNumber(idx,key))return work();
        });
      };
      for(const part of seg.digits){
        if(idx.file.nativeDigits&&nativeDecimal(part))continue;
        if(part.width<=32||part.chars!=null)
          include((part.width+1)*seg.n,part,()=>warmColumn(idx,seg,part,cycle));
      }
      for(const group of [seg,...seg.routes||[]]){
        if(idx.file.nativeDigits||!group.numbers?.length)continue;
        include((10+(group.prefix?.length||0))*seg.n,group.numbers,()=>{
          const jobs=[];
          numericText(idx,seg,group,jobs,()=>{});
          gatherRanges(idx.file,jobs);
        });
      }
      if(idx.room<1024)break;
    }
  }
  let at=0;
  const next=async()=>{
    if(cycle!==warmCycle||at===steps.length)return;
    if(warmPaused||performance.now()-lastDigitRequest<100){setTimeout(next,100);return}
    if(!streaming&&!readingLinks&&!writingIndex){
      // One pending background read per worker. Foreground work wins.
      try{await steps[at++]()}catch{}
    }
    setTimeout(next,streaming||readingLinks||writingIndex?200:1);
  };
  if(steps.length)setTimeout(next,8);
}
// Prefetch dictionaries and compressed postings in bounded batches between
// searches. Keep the decoded page cache separate and charge each lexicon once.
function warmWords(){
  const pool=prepareNumberPool();
  if(!pool)warmDigits();
  else pauseBackgroundReads(false);
  let budget=(navigator.deviceMemory>=8?24:8)*1048576;
  const jobs=[];
  for(const t of collections){
    const idx=t.indexFile;
    if(!needsJavaScriptWordWarmup(idx))continue;
    if(pool?.owners.has(idx.meta.segments[0])&&idx.meta.lex.some(lex=>(lex.raw||lex.len)>=262144))continue;
    budget-=idx.warmCost||0;
    if(idx.warmed)continue;
    const lexicons=new Set();
    for(const seg of idx.meta.segments){
      let bytes=0;
      for(const part of Object.values(seg.parts)){
        const lex=idx.meta.lex[part.lex];
        if(!lexicons.has(lex)){
          lexicons.add(lex);bytes+=lex.raw||lex.len;
        }
        bytes+=part.info+(part.len<=262144?part.len:0);
      }
      if(bytes>budget)break;
      budget-=bytes;
      idx.warmCost=(idx.warmCost||0)+bytes;
      jobs.push([t,idx,seg]);
    }
    idx.warmed=true;
  }
  let next=0;
  const tick=()=>{
    if(next>=jobs.length)return;
    if(streaming||readingLinks||writingIndex){setTimeout(tick,100);return}
    const [t,idx,seg]=jobs[next++];
    if(t.indexFile===idx&&collections.includes(t)){
      try{
        primeTerms(idx,[seg],{groups:[-1,-3,...idx.meta.ids,...(idx.meta.home?homeKeys:[])],warm:true});
        idx.warmPages??=new Map();
        for(const [at,page] of idx.readAhead||[])idx.warmPages.set(at,page);
      }catch{}finally{idx.readAhead=null}
    }
    setTimeout(tick,5);
  };
  if(jobs.length)setTimeout(tick,1);
}

async function storeIdentityPages(desc,values,out){
  const chunks=[];
  desc.numbers=[];
  let size=0;
  for(let i=0;i<values.length;i+=idPageSize){
    const count=Math.min(idPageSize,values.length-i),codes=new Uint32Array(count*2);
    for(let j=0;j<count;j++){
      codes[j]=Math.floor(values[i+j]/idStride);
      codes[count+j]=values[i+j]%idStride;
    }
    let raw=packVector(codes),[p]=compactBytes(raw),delta;
    // Compare after compression. Byte-aligned gaps expose repeated key
    // and row strides to DEFLATE while random positions favor bit packing.
    const gaps=new Uint8Array(count*8);
    let at=0,prev=0,row=0;
    for(let j=0;j<count;j++){
      at=putV(gaps,at,codes[j]-prev);
      const d=codes[count+j]-row;
      at=putV(gaps,at,(d<<1)^(d>>31));
      prev=codes[j];row=codes[count+j];
    }
    const candidate=gaps.subarray(0,at),[z]=compactBytes(candidate);
    if(z.length<p.length){raw=candidate;p=z;delta=1}
    desc.numbers.push({at:out.size+size,len:p.length,crc:indexCheck(p),count,plain:raw.length,delta,
      min:codes[0],max:codes[count-1]});
    chunks.push(p);size+=p.length;
  }
  if(size){
    const data=new Uint8Array(size);
    let p=0;
    for(const chunk of chunks){data.set(chunk,p);p+=chunk.length}
    await out.write(data);
  }
}
