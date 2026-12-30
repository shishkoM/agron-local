import Papa from 'papaparse';
import * as XLSX from '@e965/xlsx/dist/xlsx.full.min.js';
import SQLiteFactory from 'wa-sqlite/dist/wa-sqlite.mjs';
import * as SQLite from 'wa-sqlite';
import * as VFS from 'wa-sqlite/src/VFS.js';
import {Inflate,deflateSync,inflateSync} from 'fflate';

const clean=v=>String(v??'').replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069\x00]/g,'').trim();

let collections=[],warnings=[];
const problem=message=>{throw new Error('!'+message)};
const labels={name:'שם מלא',first:'שם פרטי',last:'שם משפחה',phone:'טלפון',email:'דוא״ל',city:'עיר',address:'כתובת',org:'ארגון',role:'תפקיד',group:'קבוצה',birthday:'תאריך לידה',notes:'הערות'};
const str=v=>v==null?'':v instanceof Uint8Array?(v.length?'[קובץ בינארי]':''):typeof v==='object'?JSON.stringify(v):clean(v);
function readRows(label,keys,rows){
  if(!rows.length)problem('לא נמצאו רשומות.');
  let n=keys.length;
  for(const r of rows)n=Math.max(n,r.length);
  const unique=new Set();
  const cols=Array.from({length:n},(_,i)=>{
    const base=clean(keys[i])||'עמודה '+(i+1);
    let h=base,k=2;
    while(unique.has(h))h=base+' ('+(k++)+')';
    unique.add(h);return h;
  });
  const number=infer(cols).number;
  let count=0,leadingHeader=false;
  for(let r of rows){
    let nonempty=false;
    for(let j=0;j<r.length;j++){r[j]=str(r[j]);if(r[j])nonempty=true}
    if(!nonempty||creditRow(r,number))continue;
    if(!count&&!leadingHeader&&repeatedHeader(cols,r)){leadingHeader=true;continue}
    rows[count++]=r;
  }
  if(!count)problem('לא נמצאו שורות עם נתונים.');
  rows.length=count;
  collections.push({label,cols,rows,leadingHeader,count:rows.length,sample:rows[0]});
}
function matrix(label,rows){
  const start=rows.findIndex(r=>Array.isArray(r)&&r.some(v=>clean(v)));
  if(start<0)problem('אין נתונים בגיליון.');
  readRows(label,rows[start],rows.slice(start+1));
}
function objects(label,list,rename=false){
  if(!list.length)problem('רשימה ריקה.');
  if(list.every(Array.isArray))return matrix(label,list);
  let keys=new Set();
  for(const row of list)if(row&&typeof row==='object')for(const name of Object.keys(row))keys.add(name);
  if(!keys.size)problem('לא זוהו רשומות.');
  const head=[...keys];
  readRows(label,rename?head.map(k=>labels[k]||k):head,list.map(row=>head.map(k=>row?.[k])));
}
function json(label,txt){
  let list;
  try{list=JSON.parse(txt)}catch{problem('קובץ JSON לא תקין. בדקו את מבנה הקובץ.')}
  if(Array.isArray(list))return objects(label,list);
  const parts=Object.entries(list||{}).filter(([k,v])=>Array.isArray(v));
  if(!parts.length)problem('בקובץ JSON צריך להיות מערך של רשומות.');
  for(const [k,v] of parts)guarded(label+' / '+k,()=>objects(label+' / '+k,v));
}
function text(bytes){
  if(bytes[0]===255&&bytes[1]===254)return new TextDecoder('utf-16le').decode(bytes);
  if(bytes[0]===254&&bytes[1]===255)return new TextDecoder('utf-16be').decode(bytes);
  try{return new TextDecoder('utf-8',{fatal:true}).decode(bytes)}
  catch{return new TextDecoder('windows-1255').decode(bytes)}
}
function vcard(label,s){
  let list=[],o=null;
  const unescape=v=>clean(v.replace(/\\([nN,;\\])/g,(_,c)=>c.toLowerCase()==='n'?'\n':c));
  const parts=v=>v.split(/(?<!\\);/).map(unescape);
  for(const line of s.replace(/\r\n?/g,'\n').replace(/=\n(?==[A-Fa-f0-9]{2})/g,'').replace(/\n[ \t]/g,'').split('\n')){
    if(/^BEGIN:VCARD/i.test(line)){o={};continue}
    if(!o)continue;
    if(/^END:VCARD/i.test(line)){list.push(o);o=null;continue}
    const i=line.indexOf(':');if(i<1)continue;
    const attr=line.slice(0,i).toUpperCase(),k=attr.split(';')[0].split('.').pop();
    if(!['FN','N','TEL','EMAIL','ADR','BDAY','ORG','TITLE','NOTE','CATEGORIES'].includes(k))continue;
    let raw=line.slice(i+1);
    if(attr.includes('ENCODING=QUOTED-PRINTABLE')){
      const bytes=Uint8Array.from(raw.replace(/=([0-9a-f]{2})/gi,(_,c)=>String.fromCharCode(parseInt(c,16))),c=>c.charCodeAt(0));raw=text(bytes);
    }
    const v=unescape(raw);
    if(k==='N'){[o.last,o.first]=parts(raw)}
    else if(k==='ADR'){const a=parts(raw);o.address=a[2]||o.address;o.city=a[3]||o.city}
    else if(k==='TEL'||k==='EMAIL'){
      const id=k==='TEL'?'phone':'email';
      o[id]=[o[id],v.replace(/^(?:tel:|mailto:)/i,'')].filter(Boolean).join(' · ');
    }else if(k==='ORG')o.org=parts(raw).filter(Boolean).join(' · ');
    else o[{FN:'name',BDAY:'birthday',TITLE:'role',NOTE:'notes',CATEGORIES:'group'}[k]]=v;
  }
  objects(label,list,true);
}
const allowed=/\.(csv|tsv|txt|json|vcf|vcard|db|db3|sqlite|sqlite3|xlsx|xls)$/i;
function guarded(label,func){
  try{func()}catch(e){warnings.push(label+' — '+reason(e))}
}
function reason(e){
  const msg=String(e.message||e);
  if(e.name==='NotReadableError'||/disk I\/O|IOERR/i.test(msg))return 'לא ניתן לקרוא את הקובץ. בדקו שהכונן עדיין מחובר ושהקובץ לא השתנה.';
  if(e.name==='RangeError'||/memory|allocation|quota/i.test(msg))return 'אין די זיכרון או שטח זמני ביישום לקריאה. נסו לפתוח את קובץ ה־DB ישירות.';
  return msg.startsWith('!')?msg.slice(1):'לא ניתן לקרוא את הקובץ. בדקו שאינו פגום או מוגן בסיסמה.';
}
