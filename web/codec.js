// All compact formats are independent blocks. A lookup never inflates the entire file.
function putV(dst,p,v){
  while(v>127){dst[p++]=128|(v&127);v>>>=7}
  dst[p++]=v;return p;
}
function getV(b,r){
  // Most row and key gaps need one to three bytes. An out-of-range
  // typed-array read yields undefined, which cannot pass the stop test.
  const p=r.p,a=b[p];
  if(a<128){r.p=p+1;return a}
  const c=b[p+1],lo=a&127;
  if(c<128){r.p=p+2;return lo|(c<<7)}
  const d=b[p+2],mid=lo|((c&127)<<7);
  if(d<128){r.p=p+3;return mid|(d<<14)}
  const e=b[p+3],high=mid|((d&127)<<14);
  if(e<128){r.p=p+4;return high|(e<<21)}
  const f=b[p+4];
  if(f<16){r.p=p+5;return (high|((e&127)<<21)|(f<<28))>>>0}
  indexError();
}
function vcost(x){return x<128?1:x<16384?2:x<2097152?3:x<268435456?4:5}
function putPacked(dst,base,bit,width,value){
  const p=base+(bit>>>3),shift=bit&7;
  let n=(value<<shift)>>>0;
  dst[p]|=n&255;
  if(width+shift>8)dst[p+1]|=(n>>>8)&255;
  if(width+shift>16)dst[p+2]|=(n>>>16)&255;
  if(width+shift>24)dst[p+3]|=n>>>24;
  if(width+shift>32)dst[p+4]|=value>>>(32-shift);
}
function getPacked(b,base,bit,width){
  const p=base+(bit>>>3),shift=bit&7;
  let x=(b[p]|(b[p+1]<<8)|(b[p+2]<<16)|(b[p+3]<<24))>>>shift;
  if(width+shift>32)x|=b[p+4]<<(32-shift);
  return width===32?x>>>0:x&((1<<width)-1);
}
// Split sorted integers into packed low bits and a unary-coded monotone high part.
function efSize(k,last,l){
  return 1+vcost(k)+Math.ceil(k*l/8)+Math.ceil((k+(last>>>l))/8);
}
function putEF(dst,p,values,k,l){
  dst[p++]=l;p=putV(dst,p,k);
  const upper=p+Math.ceil(k*l/8),mask=(1<<l)-1;
  let bit=0;
  for(let i=0;i<k;i++){
    const val=values[i];
    if(l)putPacked(dst,p,i*l,l,val&mask);
    bit=(val>>>l)+i;
    dst[upper+(bit>>>3)]|=1<<(bit&7);
  }
  return upper+1+(bit>>>3);
}
function getEF(b,p,limit,consume){
  const l=b[p++],r={p},k=getV(b,r);
  checkIndex(l<=30&&k>0&&k<=limit);
  const first=r.p,upper=first+Math.ceil(k*l/8);
  let rank=0;
  for(let i=upper;i<b.length;i++){
    let byte=b[i];
    while(byte){
      const high=(i-upper)*8+31-Math.clz32(byte&-byte)-rank;
      const low=l?getPacked(b,first,rank*l,l):0;
      const value=((high<<l)|low)>>>0;
      if(consume(value)===false)return;
      rank++;byte&=byte-1;
    }
  }
  checkIndex(rank===k);
}
// Choose using encoded byte counts. Equal strides, runs and complements are
// important for recurring values in sorted exports and dense numeric postings.
function encodeRows(dst,p,list,n){
  const k=list.length,first=list[0],last=list[k-1];
  if(k===n){dst[p++]=2;return p}
  if(k===1){dst[p++]=0;return putV(dst,p,first)}
  const stride=list[1]-first;
  let same=true,runCost=1,deltaCost=1,blockCost=1+vcost(k),base=0,peak=0;
  for(let i=0;i<k;i++){
    const d=i?list[i]-list[i-1]:first;
    if(i&&d!==stride)same=false;
    deltaCost+=vcost(d);
    if(d!==1&&i){runCost+=vcost(list[base]-(base?list[base-1]+1:0))+vcost(i-base-1);base=i}
    peak=Math.max(peak,d);
    if((i&127)===127||i===k-1){
      blockCost+=1+Math.ceil(((i&127)+1)*(32-Math.clz32(peak))/8);
      peak=0;
    }
  }
  runCost+=vcost(list[base]-(base?list[base-1]+1:0))+vcost(k-base-1);
  const constantCost=same?1+vcost(first)+vcost(stride)+vcost(k):Infinity;
  const width=Math.max(0,Math.floor(Math.log2((last+1)/k)));
  const efCost=1+efSize(k,last,width),bitmapCost=1+Math.ceil(n/8);
  let inverseCost=Infinity;
  if(k>n*0.88){
    inverseCost=1;let prev=0,at=0;
    for(let i=0;i<n;i++)if(list[at]===i)at++;
      else{inverseCost+=vcost(i-prev);prev=i}
  }
  const best=Math.min(deltaCost,runCost,constantCost,blockCost,bitmapCost,efCost,inverseCost);
  if(best===constantCost){
    dst[p++]=3;p=putV(dst,p,first);p=putV(dst,p,stride);return putV(dst,p,k);
  }
  if(best===bitmapCost){
    dst[p++]=1;
    for(let i=0;i<k;i++)dst[p+(list[i]>>>3)]|=1<<(list[i]&7);
    return p+bitmapCost-1;
  }
  if(best===runCost){
    dst[p++]=4;
    for(let a=0,prev=0;a<k;){
      let end=a;
      while(end+1<k&&list[end+1]===list[end]+1)end++;
      p=putV(dst,p,list[a]-prev);p=putV(dst,p,end-a);prev=list[end]+1;a=end+1;
    }
    return p;
  }
  if(best===inverseCost){
    dst[p++]=7;
    for(let i=0,at=0,prev=0;i<n;i++)if(list[at]===i)at++;
      else{p=putV(dst,p,i-prev);prev=i}
    return p;
  }
  if(best===efCost){dst[p++]=5;return putEF(dst,p,list,k,width)}
  if(best===blockCost){
    dst[p++]=6;p=putV(dst,p,k);
    for(let start=0;start<k;start+=128){
      const end=Math.min(k,start+128);
      let high=0;
      for(let i=start;i<end;i++)high=Math.max(high,list[i]-(i?list[i-1]:0));
      const w=32-Math.clz32(high);dst[p++]=w;
      for(let i=start;i<end;i++)putPacked(dst,p,(i-start)*w,w,list[i]-(i?list[i-1]:0));
      p+=Math.ceil((end-start)*w/8);
    }
    return p;
  }
  dst[p++]=0;
  for(let i=0;i<k;i++)p=putV(dst,p,list[i]-(i?list[i-1]:0));
  return p;
}
function includeCompact(b,mask,rows){
  const r={p:1};
  function add(i){checkIndex(i<rows);mask[i>>>5]|=1<<(i&31)}
  if(b[0]===3){
    let start=getV(b,r),stride=getV(b,r),count=getV(b,r);
    checkIndex(count<=rows&&stride>0);
    for(let i=0;i<count;i++,start+=stride)add(start);
  }else if(b[0]===4){
    let cur=0;
    while(r.p<b.length){
      cur+=getV(b,r);const end=cur+getV(b,r)+1;
      checkIndex(end<=rows);while(cur<end)add(cur++);
    }
  }else if(b[0]===5)getEF(b,1,rows,add);
  else if(b[0]===6){
    const count=getV(b,r);checkIndex(count<=rows);
    let pos=0;
    for(let start=0;start<count;start+=128){
      const w=b[r.p++],n=Math.min(count-start,128);
      checkIndex(w<=20&&r.p+Math.ceil(w*n/8)<=b.length);
      for(let i=0;i<n;i++){pos+=getPacked(b,r.p,i*w,w);add(pos)}
      r.p+=Math.ceil(w*n/8);
    }
  }else if(b[0]===7){
    // Union the complement into the destination without clearing earlier terms.
    let cur=0,prior=0;
    while(r.p<b.length){
      cur+=getV(b,r);checkIndex(cur<rows);
      while(prior<cur)add(prior++);
      prior=cur+1;
    }
    while(prior<rows)add(prior++);
  }else indexError();
}
function compactBytes(b){
  if(b.length<512)return [b,false];
  const packed=deflateSync(b,{level:4});
  return packed.length+96<b.length*.91?[packed,true]:[b,false];
}
function unpackBytes(b,size){
  checkIndex(size>0&&size<268435456);
  const dst=inflateSync(b,{out:new Uint8Array(size)});
  checkIndex(dst.length===size);return dst;
}
async function sharedLexicon(out,keys){
  const text=JSON.stringify(keys);
  const bytes=idxEncoder.encode(text),sum=indexCheck(bytes),tag=bytes.length+'-'+sum;
  const prev=out.shared.get(tag);
  if(prev&&prev.text===text)return prev.id;
  const [data,z]=compactBytes(bytes),id=out.lex.length;
  const chars=new Set();
  for(const key of keys){
    if(typeof key!=='string'){chars.clear();break}
    for(const c of key)chars.add(c);
    if(chars.size>120)break;
  }
  out.lex.push({at:out.size,len:data.length,crc:sum,raw:z?bytes.length:0,
    chars:chars.size&&chars.size<=120?[...chars].join(''):undefined});
  if(out.shared.size>48)out.shared.clear();
  if(text.length<3000000)out.shared.set(tag,{text,id});
  await out.write(data);return id;
}
const listPageSize=32768;
async function storeCompact(group,out,n){
  const size=group.lists.length;
  if(!size||group.skip)return null;
  const keys=Array.from(group.keys.keys());
  if(group.label===-2)keys.sort((a,b)=>a-b);
  else keys.sort();
  const lex=await sharedLexicon(out,keys);
  const primary=new Uint8Array(group.entries*3+size+16);
  const lenA=new Uint8Array(size*5);
  const tryGaps=group.entries>=512&&primary.byteLength<80*1048576;
  const gaps=tryGaps?new Uint8Array(primary.length):null;
  const lenB=tryGaps?new Uint8Array(lenA.length):null;
  let p=0,at=0,q=0,bt=0,differences=0;
  for(let j=0;j<size;j++){
    const first=p,list=group.keys.get(keys[j]);
    p=encodeRows(primary,p,list,n);
    at=putV(lenA,at,p-first);
    if(!tryGaps)continue;
    const start=q,tag=primary[first];
    if(tag===5||tag===6){
      gaps[q++]=0;
      for(let i=0;i<list.length;i++)q=putV(gaps,q,list[i]-(i?list[i-1]:0));
      if(q-start>(p-first)*1.7)q=start;
      else differences+=p-first;
    }
    if(q===start){
      gaps.set(primary.subarray(first,p),q);q+=p-first;
    }
    bt=putV(lenB,bt,q-start);
  }
  // Bit-packing can hide repeated byte patterns. Compare the final encoded
  // sizes, including directories. Search reads just the winning representation.
  let best=packListPages(primary,p,lenA,at);
  if(differences>p/12){
    const alternative=packListPages(gaps,q,lenB,bt);
    if(alternative.total<best.total)best=alternative;
  }
  const {bin,info,used,plain,buf}=best;
  const desc={at:out.size,info:bin.length,crc:indexCheck(info),size,len:used,plain,lex,raw:bin===info?0:info.length};
  await out.write(bin);await out.write(buf.subarray(0,used));
  return desc;
}
function packListPages(buf,p,lengths,at){
  const pages=Math.ceil(p/listPageSize);
  const info=new Uint8Array(pages*8+at);
  const sizes=new Uint32Array(info.buffer,0,pages),checks=new Uint32Array(info.buffer,pages*4,pages);
  info.set(lengths.subarray(0,at),pages*8);
  let used=0;
  for(let j=0;j<pages;j++){
    const slice=buf.subarray(j*listPageSize,Math.min(p,(j+1)*listPageSize));
    const [block]=compactBytes(slice);
    sizes[j]=block.length;checks[j]=indexCheck(block);
    buf.set(block,used);used+=block.length;
  }
  const [bin]=compactBytes(info);
  return {buf,plain:p,used,bin,info,total:bin.length+used};

}
// A fully warmed dictionary of ASCII and Hebrew can use a single byte
// per character. Reserve NUL for key boundaries and C0..DA for Alef..Tav.
// A hit position maps directly to a posting number via one 32-byte block:
// its starting ordinal plus the number of preceding separators in that block.
// This representation replaces the decoded JSON in RAM. The on-disk bytes,
// non-literal keys and cold path are unchanged.
let latinKeys;
function denseKeys(bytes,count){
  if(bytes.length>maxWordBytes||bytes[0]!==91||bytes[1]!==34||
    bytes.at(-2)!==34||bytes.at(-1)!==93||count<1||count>bytes.length/3)return;
  const data=new Uint8Array(bytes.length);
  let used=0,keys=0;
  for(let i=2;i<bytes.length-1;i++){
    let c=bytes[i];
    if(c===34){
      if(i!==bytes.length-2){
        if(bytes[i+1]!==44||bytes[i+2]!==34||i+3>=bytes.length-1)return;
        i+=2;
      }
      keys++;
      c=0;
    }else if(c===0xd7){
      const second=bytes[++i];
      if(second<0x90||second>0xaa)return;
      c=second+48;
    }else if(c>=128||c<32||c===92)return;
    data[used++]=c;
  }
  if(keys!==count)return;
  const blocks=Math.ceil(used/32),weight=used+8*blocks;
  if(weight>bytes.length)return;
  const ends=new Uint32Array(blocks),base=new Uint32Array(blocks);
  let n=0;
  for(let i=0;i<used;i++){
    if(!(i&31))base[i>>>5]=n;
    if(!data[i]){ends[i>>>5]|=1<<(i&31);n++}
  }
  // Only ASCII and U+00C0 through U+00DA are used. Both ISO-8859-1
  // and the browser's Windows-1252 decoder map these bytes identically.
  latinKeys??=new TextDecoder('windows-1252');
  return {text:latinKeys.decode(data.subarray(0,used)),base,ends,weight,count};
}
function denseMatches({text,base,ends,count},size,cond){
  checkIndex(count===size);
  if(cond.edge==='missing'||cond.edge==='blank')return text[0]==='\0'?[0]:[];
  const selected=[];
  if(!cond.chars||/[^\x20-\x7fא-ת]/.test(cond.chars))return selected;
  const q=cond.chars.replace(/[א-ת]/g,c=>String.fromCharCode(c.charCodeAt(0)-0x5d0+192));
  const left=cond.exact||cond.edge==='start',right=cond.exact||cond.edge==='end';
  for(let at=text.indexOf(q);at>=0;at=text.indexOf(q,at+1)){
    if(left&&at&&text.charCodeAt(at-1)!==0||right&&text.charCodeAt(at+q.length)!==0)continue;
    const block=at>>>5;
    let bits=ends[block]&((1<<(at&31))-1);
    bits-=(bits>>>1)&0x55555555;
    bits=(bits&0x33333333)+((bits>>>2)&0x33333333);
    const id=base[block]+((((bits+(bits>>>4))&0x0f0f0f0f)*0x01010101)>>>24);
    if(!selected.length||id!==selected[selected.length-1])selected.push(id);
  }
  return selected;
}

// A word worker reuses a single bounded scratch area, separate from the
// persistent numeric columns. Only plain alphanumeric needles and spaces can be sought
// literally inside a JSON array. Escapes fall back to matchingKeys.
const maxWordBytes=16*1048576;
let dictionaryKernel;
function byteMatches(bytes,count,cond){
  if(typeof DIGITSB64!=='string'||dictionaryKernel===null||
    bytes.length>maxWordBytes||bytes[0]!==91||bytes[1]!==34||
    bytes.at(-2)!==34||bytes.at(-1)!==93||!/^[א-ת0-9a-z ]+$/.test(cond.chars))return;
  const needle=idxEncoder.encode(cond.chars);
  if(needle.length<2||needle.length>128)return;
  checkIndex(Number.isSafeInteger(count)&&count>0&&count<=bytes.length/2);
  try{
    dictionaryKernel??=newVectorKernel();
    const {memory,dictionary}=dictionaryKernel;
    const out=(bytes.length+275)&~3;
    // Reserve enough space even for invalid input with more quotes than
    // expected. Only consume the mask after validating the quote count.
    const need=out+4*Math.ceil((bytes.length+1)/64);
    if(need>memory.buffer.byteLength)memory.grow(Math.ceil((need-memory.buffer.byteLength)/65536));
    const scratch=new Uint8Array(memory.buffer);
    scratch.set(needle);scratch.set(bytes,128);
    scratch.fill(0,128+bytes.length,need);
    const boundary=cond.exact?3:cond.edge==='start'?1:cond.edge==='end'?2:0;
    if(dictionary(bytes.length,needle.length,boundary,out)!==2*count)return;
    const bits=new Uint32Array(memory.buffer,out,Math.ceil(count/32)),selected=[];
    for(let j=0;j<bits.length;j++)for(let word=bits[j];word;word&=word-1)
      selected.push(j*32+31-Math.clz32(word&-word));
    return selected;
  }catch{dictionaryKernel=null}
}

// Use the browser decoder for large, independent raw DEFLATE streams.
// Bound both the output and the size of each compressed write. Older
// WebView2 runtimes keep the existing synchronous decoder.
let nativeInflate=true;
// A compact lexicon stores the DEFLATE payload, uncompressed CRC and size
// separately. Framing them as one gzip member lets the native decoder check
// both while it produces the bytes (RFC 1952). Nothing is written to disk.
const gzipHeader=Uint8Array.of(31,139,8,0,0,0,0,0,0,255);
// A shared dictionary stores the exact, quoted UTF-8 labels once. Ranges
// include a trailing comma, so a selection can reconstruct the old JSON
// byte-for-byte without creating a JS string for every selected label.
const bankCache=new WeakMap();
function readBank(idx,bank){
  const cached=bankCache.get(bank);
  if(cached)return cached;
  const b=indexSlice(idx.file,bank.at,bank.len);
  const raw=bank.raw===bank.len?b:unpackBytes(b,bank.raw);
  return parseBank(raw,bank);
}
function parseBank(raw,bank){
  checkIndex(indexCheck(raw)===bank.crc&&raw[0]===91&&raw.at(-1)===93);
  const offsets=new Uint32Array(bank.count+1);
  let n=0;
  for(let j=1;j<raw.length;j++){
    if(raw[j]!==34)continue;
    checkIndex(n<bank.count);
    offsets[n++]=j;
    j=raw.indexOf(34,j+1);
    checkIndex(j>=0&&(raw[j+1]===44||j===raw.length-2));j++;
  }
  checkIndex(n===bank.count);
  offsets[n]=raw.length;
  const ref={raw,offsets};
  bankCache.set(bank,ref);
  return ref;
}
function selectedLabels(idx,lex,bytes){
  const bank=lex.basis,{raw,offsets}=readBank(idx,bank);
  const {count,bits}=lex;
  checkIndex(indexCheck(bytes)===lex.check&&bytes.length===Math.ceil((bits?bits*count:bank.count)/8));
  const out=new Uint8Array(lex.raw);
  let pos=1,seen=0;
  out[0]=91;
  function add(id){
    checkIndex(id<bank.count);
    const lo=offsets[id],end=offsets[id+1];
    checkIndex(pos+end-lo<=out.length&&++seen<=count);
    for(let j=lo;j<end;j++)out[pos++]=raw[j];
    out[pos-1]=44;
  }
  if(bits){
    for(let i=0;i<count;i++)add(getPacked(bytes,0,i*bits,bits));
  }else{
    for(let j=0;j<bytes.length;j++)for(let x=bytes[j];x;x&=x-1)
      add(j*8+31-Math.clz32(x&-x));
  }
  checkIndex(pos===out.length&&seen===count);
  out[pos-1]=93;
  checkIndex(indexCheck(out)===lex.crc);
  return out;
}
// Search a shared dictionary once per predicate, then translate its hits
// to each segment's local posting numbers. The bitmap case visits one byte
// per eight labels, without rebuilding the original UTF-8 dictionary.
function bankSelection(idx,lex,input){
  const bank=lex.basis,ref=readBank(idx,bank);
  checkIndex(indexCheck(input)===lex.check&&
    input.length===Math.ceil((lex.bits?lex.bits*lex.count:bank.count)/8));
  return {ref,input:input.slice(),length:input.length};
}
const bytePop=new Uint8Array(256);
for(let i=1;i<256;i++)bytePop[i]=bytePop[i>>>1]+(i&1);
function bankMatches({ref,input},lex,size,cond){
  const bank=lex.basis;
  checkIndex(lex.count===size);
  let hits=cond.cache.get(bank);
  if(!hits){
    const ids=byteMatches(ref.raw,bank.count,cond)??matchingKeys(idxDecoder.decode(ref.raw),bank.count,cond);
    hits=new Uint8Array(Math.ceil(bank.count/8));
    for(const i of ids)hits[i>>>3]|=1<<(i&7);
    cond.cache.set(bank,hits);
  }
  const result=[];
  if(lex.bits){
    for(let i=0;i<size;i++){
      const id=getPacked(input,0,i*lex.bits,lex.bits);
      checkIndex(id<bank.count);
      if(hits[id>>>3]&(1<<(id&7)))result.push(i);
    }
  }else{
    let rank=0;
    for(let i=0;i<input.length;i++){
      const b=input[i];
      for(let x=b&hits[i];x;x&=x-1)result.push(rank+bytePop[b&((x&-x)-1)]);
      rank+=bytePop[b];
    }
    checkIndex(rank===size);
  }
  return result;
}
function dictionaryBytes(input,lex,idx){
  if(lex.basis)return Promise.resolve(bankSelection(idx,lex,input));
  checkIndex(Number.isInteger(lex.crc)&&lex.crc>=0&&lex.crc<=0xffffffff);
  if(lex.raw)return inflateKeys(input,lex.raw,lex.crc);
  checkIndex(indexCheck(input)===lex.crc);
  return input;
}
async function inflateKeys(input,size,crc,limit=maxWordBytes){
  checkIndex(size>0&&size<=limit);
  if(nativeInflate&&typeof DecompressionStream==='function'){
    let stream;
    try{stream=new DecompressionStream(crc==null?'deflate-raw':'gzip')}catch{nativeInflate=false}
    if(stream){
      const dst=new Uint8Array(size),reader=stream.readable.getReader(),writer=stream.writable.getWriter();
      let at=0;
      const write=async()=>{
        if(crc!=null)await writer.write(gzipHeader);
        for(let i=0;i<input.length;i+=262144)await writer.write(input.subarray(i,i+262144));
        if(crc!=null){
          const tail=new DataView(new ArrayBuffer(8));
          tail.setUint32(0,crc,true);tail.setUint32(4,size,true);
          await writer.write(new Uint8Array(tail.buffer));
        }
        await writer.close();
      };
      const read=async()=>{
        for(;;){
          const {value,done}=await reader.read();
          if(done)break;
          checkIndex(at+value.length<=size);dst.set(value,at);at+=value.length;
        }
        checkIndex(at===size);
      };
      try{
        await Promise.all([write(),read()]);
        return dst;
      }catch(e){
        await reader.cancel().catch(()=>{});
        throw e;
      }
    }
  }
  const bytes=unpackBytes(input,size);
  if(crc!=null)checkIndex(indexCheck(bytes)===crc);
  return bytes;
}
function lexiconText(idx,lex,prepared){
  let bytes=prepared?.get(lex.at)??indexSlice(idx.file,lex.at,lex.len);
  if(lex.basis)return idxDecoder.decode(selectedLabels(idx,lex,bytes));
  if(lex.raw)bytes=unpackBytes(bytes,lex.raw);
  checkIndex(indexCheck(bytes)===lex.crc);
  return idxDecoder.decode(bytes);
}
// Compact field keys are already normalized. For a cold dictionary search
// the serialized strings in place, keeping only their posting numbers.
// Quoted, escaped or non-string data takes the ordinary JSON path.
function matchingKeys(text,size,cond){
  const q=cond.chars,selected=[];
  if(text.includes('\\')||q.includes('"')||!text.startsWith('["')){
    const keys=JSON.parse(text);
    checkIndex(Array.isArray(keys)&&keys.length===size);
    return matchingTerms(cond,keys);
  }
  // Compact field dictionaries are sorted and contain distinct keys.
  // Only a plain alphabet can take this shortcut for a missing name.
  if(cond.edge==='missing'||cond.edge==='blank')return text.startsWith('[""')?[0]:[];
  let at=text.indexOf(q),start=2;
  for(let id=0;id<size;id++){
    const end=text.indexOf('"',start);
    checkIndex(end>=start);
    if(at>=0&&at<end){
      const match=cond.edge==='start'?at===start:cond.edge==='end'?text.endsWith(q,end):
        !cond.exact||at===start&&at+q.length===end;
      if(match)selected.push(id);
      at=text.indexOf(q,end+1);
    }
    if(id+1<size)checkIndex(text.charCodeAt(end+1)===44&&text.charCodeAt(end+2)===34);
    else checkIndex(end===text.length-2&&text.charCodeAt(end+1)===93);
    start=end+3;
  }
  return selected;
}
function compactLexicon(idx,part,prepared){
  const lex=idx.meta.lex[part.lex];checkIndex(!!lex);
  idx.lex??=new Map();
  let names=idx.lex.get(lex);
  if(!names){
    names=JSON.parse(lexiconText(idx,lex,prepared));
    checkIndex(Array.isArray(names)&&names.length===part.size);
    const weight=lex.raw||lex.len;
    const budget=idx.limit??24*1048576;
    if(weight<=Math.min(2000000,budget)){
      idx.lexBytes??=0;
      while(idx.lex.size&&(idx.lex.size>=48||idx.lexBytes+weight>budget)){
        const first=idx.lex.keys().next().value;
        idx.lexBytes-=first.raw||first.len;idx.lex.delete(first);
      }
      idx.lex.set(lex,names);idx.lexBytes+=weight;
    }
  }
  checkIndex(names.length===part.size);
  return names;
}
// A query can miss every label in a city/street dictionary. Defer reading
// and unpacking hundreds of thousands of row codes until a label matches.
function addressNames(idx,labels){
  idx.normalized??=new WeakMap();
  let names=idx.normalized.get(labels);
  if(!names)idx.normalized.set(labels,names=labels.map(s=>
    /^[א-ת0-9a-z ._:/@+-]+$/.test(s)&&!s.includes('  ')&&s===s.trim()?s:norm(s)));
  return names;
}
function loadCompactDirectory(idx,part,prepared){
  const names=compactLexicon(idx,part,prepared);
  if(part.vector)return readAddressVector(idx,part,names,prepared);
  return {names,...postingDirectory(idx,part,prepared)};
}
function postingDirectory(idx,part,prepared){
  let b=prepared?.get(part.at)??indexSlice(idx.file,part.at,part.info);
  if(part.raw)b=unpackBytes(b,part.raw);
  const pages=Math.ceil(part.plain/listPageSize);
  checkIndex(indexCheck(b)===part.crc&&b.length>=pages*8+part.size);
  const offsets=new Uint32Array(part.size+1),checks=new Uint32Array(b.buffer,b.byteOffset+pages*4,pages);
  const sizes=new Uint32Array(b.buffer,b.byteOffset,pages),physical=new Uint32Array(pages+1);
  for(let i=0;i<pages;i++){
    checkIndex(sizes[i]>0&&sizes[i]<=Math.min(listPageSize,part.plain-i*listPageSize));
    physical[i+1]=physical[i]+sizes[i];
  }
  const cursor={p:pages*8};
  for(let i=0;i<part.size;i++)offsets[i+1]=offsets[i]+getV(b,cursor);
  checkIndex(cursor.p===b.length&&offsets[part.size]===part.plain&&physical[pages]===part.len);
  return {offsets,checks,physical,weight:offsets.byteLength+b.length+part.size*18+physical.byteLength};
}
function readCompactTerms(idx,seg,part,dir,selected,mask){
  if(dir.pieces){
    for(const chunk of dir.pieces)includeList(chunk,mask,seg.n);
    return mask;
  }
  if(dir.raw){
    for(const id of selected){
      const from=dir.offsets[id],to=dir.offsets[id+1];
      checkIndex(from<to&&to<=dir.raw.length);
      includeList(dir.raw.subarray(from,to),mask,seg.n);
    }
    return mask;
  }
  const codes=dir.codes;
  if(codes){
    const pick=new Uint8Array(part.size);
    for(const id of selected)pick[id]=1;
    for(let i=0;i<seg.n;i++)if(pick[codes[i]])mask[i>>>5]|=1<<(i&31);
    return mask;
  }
  const {offsets,checks,physical}=dir;
  idx.pages??=new Map();
  const base=part.at+part.info;
  let pageNo=-1,page=null;
  function fetchPage(j){
    if(pageNo===j)return page;
    const at=base+physical[j],n=physical[j+1]-physical[j];
    const unpacked=Math.min(listPageSize,part.plain-j*listPageSize);
    page=idx.pages.get(at);
    if(!page){
      const b=idx.packed?.get(part)?.subarray(physical[j],physical[j+1])??
        idx.readAhead?.get(at)??idx.warmPages?.get(at)??indexSlice(idx.file,at,n);
      idx.warmPages?.delete(at);
      checkIndex(indexCheck(b)===checks[j]);
      page=n===unpacked?b:unpackBytes(b,unpacked);
      if(idx.pages.size>=(idx.limit?Math.max(2,Math.floor(idx.limit/listPageSize)):640))idx.pages.delete(idx.pages.keys().next().value);
    }else idx.pages.delete(at);
    idx.pages.set(at,page);pageNo=j;
    return page;
  }
  for(const id of selected){
    let from=offsets[id],to=offsets[id+1];
    checkIndex(from<to);
    const j=Math.floor(from/listPageSize);
    if(to<=(j+1)*listPageSize){
      includeList(fetchPage(j).subarray(from-j*listPageSize,to-j*listPageSize),mask,seg.n);
    }else{
      const b=new Uint8Array(to-from);
      for(let pos=from;pos<to;){
        const p=Math.floor(pos/listPageSize),start=pos-p*listPageSize;
        const end=Math.min(to,(p+1)*listPageSize);
        b.set(fetchPage(p).subarray(start,end-p*listPageSize),pos-from);pos=end;
      }
      includeList(b,mask,seg.n);
    }
  }
  return mask;
}

// Encode integer vectors in independently decodable blocks. Store the smaller
// of absolute offsets and signed deltas, then compress repetitions across blocks.
function packVector(values){
  const buf=new Uint8Array(values.length*4+Math.ceil(values.length/256));
  let at=0,prev=0;
  for(let start=0;start<values.length;start+=256){
    const end=Math.min(values.length,start+256);
    let peak=0,delta=0,last=prev;
    for(let i=start;i<end;i++){
      const v=values[i],d=v-last;
      peak|=v;delta|=(d<<1)^(d>>31);last=v;
    }
    const diff=Math.clz32(delta)>Math.clz32(peak);
    const width=32-Math.clz32(diff?delta:peak);
    buf[at++]=width+(diff?64:0);
    for(let i=start;i<end;i++){
      const v=values[i],d=v-prev;
      if(width)putPacked(buf,at,(i-start)*width,width,diff?(d<<1)^(d>>31):v);
      prev=v;
    }
    at+=Math.ceil(width*(end-start)/8);
  }
  return buf.subarray(0,at);
}
function unpackVector(bytes,count){
  checkIndex(Number.isSafeInteger(count)&&count>=0&&count<=0xffffffff&&bytes.length>=Math.ceil(count/256));
  const values=new Uint32Array(count);
  let at=0,prev=0;
  for(let start=0;start<count;start+=256){
    const flag=bytes[at++],width=flag&63,end=Math.min(start+256,count);
    const size=Math.ceil(width*(end-start)/8);
    checkIndex(flag<128&&width<=32&&at+size<=bytes.length);
    // Entire sources without back links encode as zero-width blocks.
    // An absolute zero resets the predictor, a delta zero repeats it.
    if(!width){
      if(!(flag&64))prev=0;
      if(prev)values.fill(prev,start,end);
      continue;
    }
    if(flag===24||flag===16||flag===8||flag===32){
      let p=at;
      if(width===24)for(let i=start;i<end;i++,p+=3)values[i]=bytes[p]|bytes[p+1]<<8|bytes[p+2]<<16;
      if(width===16)for(let i=start;i<end;i++,p+=2)values[i]=bytes[p]|bytes[p+1]<<8;
      if(width===8)values.set(bytes.subarray(at,at+size),start);
      if(width===32)for(let i=start;i<end;i++,p+=4)values[i]=bytes[p]|bytes[p+1]<<8|bytes[p+2]<<16|bytes[p+3]<<24;
      prev=values[end-1];at+=size;
      continue;
    }
    for(let i=start;i<end;i++){
      const x=getPacked(bytes,at,(i-start)*width,width);
      values[i]=prev=flag&64?(prev+((x>>>1)^-(x&1)))>>>0:x;
    }
    at+=size;
  }
  checkIndex(at===bytes.length);
  return values;
}

// Store the four address columns as dictionary codes in source row order.
// A visible row needs one lookup per field. No second full address dictionary
// or per-field reverse lists are needed, and strings retain their spelling.
class AddressColumn{
  constructor(){
    this.keys=new Map([['',0]]);
    this.codes=[];
  }
  add(text){
    let id=this.keys.get(text);
    if(id===undefined){id=this.keys.size;this.keys.set(text,id)}
    this.codes.push(id);
  }
  async store(out){
    const names=[...this.keys.keys()],lex=await sharedLexicon(out,names);
    const codes=Uint32Array.from(this.codes);
    const packed=packVector(codes);
    let [data]=compactBytes(packed),plain=packed.length,bytes=0;
    // Repeated streets and adjacent house numbers sometimes compress better
    // when byte planes are kept together instead of packing across byte edges.
    if(names.length>1){
      const width=Math.ceil((32-Math.clz32(names.length-1))/8);
      const planes=new Uint8Array(width*codes.length);
      for(let j=0;j<width;j++)for(let i=0;i<codes.length;i++)planes[j*codes.length+i]=codes[i]>>>(j*8);
      const [alt]=compactBytes(planes);
      if(alt.length<data.length){data=alt;plain=planes.length;bytes=width}
    }
    const part={vector:true,rows:codes.length,at:out.size,len:data.length,info:0,crc:indexCheck(data),size:names.length,lex,plain,bytes};
    await out.write(data);
    return part;
  }
}
function readAddressVector(idx,part,labels,prepared){
  // For a direct dictionary match only the integer codes are needed.
  if(!labels&&idx.vectors?.has(part))return idx.vectors.get(part);
  const n=part.rows,size=labels?labels.length:part.size;
  const data=idx.packed?.get(part)??prepared?.get(part.at)??indexSlice(idx.file,part.at,part.len);
  checkIndex(indexCheck(data)===part.crc);
  const raw=part.plain===part.len?data:unpackBytes(data,part.plain);
  // A page of merged people may touch many unrelated segments. Decode
  // only the requested code for display. Materialize the full vector on
  // demand for a filter, a sort or the background column probe.
  let codes,offsets;
  const stride=part.bytes;
  if(stride)checkIndex(raw.length===stride*n);
  function direct(i){
    let v=raw[i];
    for(let j=1;j<stride;j++)v|=raw[j*n+i]<<(j*8);
    return v>>>0;
  }
  function codeAt(i){
    checkIndex(i>=0&&i<n);
    if(codes)return codes[i];
    let v;
    if(stride)v=direct(i);
    else{
      if(!offsets){
        offsets=new Uint32Array(Math.ceil(n/256));
        let p=0;
        for(let start=0;start<n;start+=256){
          offsets[start>>>8]=p;
          const flag=raw[p++],width=flag&63;
          checkIndex(flag<128&&width<=32);
          p+=Math.ceil(width*Math.min(256,n-start)/8);
        }
        checkIndex(p===raw.length);
      }
      const p=offsets[i>>>8],flag=raw[p],width=flag&63;
      // Delta blocks depend on previous values. Decode once and cache.
      if(flag&64)return materialize()[i];
      v=width?getPacked(raw,p+1,(i&255)*width,width):0;
    }
    checkIndex(v<size);
    return v;
  }
  function materialize(){
    if(codes)return codes;
    const Type=size<=256?Uint8Array:size<=65536?Uint16Array:Uint32Array;
    if(stride){
      const values=new Type(n);
      for(let i=0;i<n;i++){
        const v=direct(i);checkIndex(v<size);values[i]=v;
      }
      codes=values;
    }else{
      const values=unpackVector(raw,n);
      for(let i=0;i<n;i++)checkIndex(values[i]<size);
      codes=Type===Uint32Array?values:Type.from(values);
    }
    return codes;
  }
  const width=size<=256?1:size<=65536?2:4;
  return {labels,codeAt,get names(){return addressNames(idx,labels)},get codes(){return materialize()},
    weight:raw.byteLength+width*n+size*64+Math.ceil(n/256)*4};
}
