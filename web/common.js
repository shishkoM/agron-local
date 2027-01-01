const fields={
  person:['שם מלא','fullname','name','display name','שם','שם בוחר','שם הבוחר'],
  first:['שם פרטי','first_name','given_name','first','פרטי'],
  last:['שם משפחה','last_name','family_name','surname','last','משפחה'],
  former:['משפחה קודמת','former_name','previous_surname','former_surname'],
  number:['תעודת זהות','tz','id number','identity number','תז','מספר זהות','מספר תז','מס זהות','מספר תעודת זהות','מס תז','מספר מזהה'],
  city:['עיר','city','יישוב','ישוב','שם ישוב','שם יישוב','עיר מגורים','שם עיר','יישוב מגורים','ישוב מגורים','town','locality_name','locality','יישוב/עיר','שם מקום ישוב'],
  street:['רחוב','street','street name','שם רחוב','רחוב מגורים','שם הרחוב'],
  house:['מספר בית','house_number','house no','מס בית','בית','מספר הבית','מספרי בתים','בתים','house','מספר בית מגורים'],
  entrance:['כניסה','מספר כניסה','כניסה לבית','entrance'],
  postalCode:['מיקוד','מיקוד דואר','postal_code','postcode','zip_code'],
  apartment:['דירה','מספר דירה','מס דירה','מספר הדירה','מס הדירה','apartment','apartment_number','apt','apt_no','flat','flat_number'],
  address:['כתובת','address','כתובת מגורים','כתובת מלאה','כתובת הבוחר','full address'],
  phone:['מספר טלפון','phone','phone_number','mobile','mobile_phone','tel','טלפון','נייד','פלאפון','טלפון נייד','טלפון 1','phone 1 value','טלפון 1 ערך'],
  email:['אימייל','email','דואל','דואר אלקטרוני','כתובת אימייל','כתובת דואל','מייל','mail','e-mail address','email 1 value'],
  born:['תאריך לידה','birth_date','birthday','יום הולדת','dob','date of birth','ת לידה'],
  age:['גיל','age'],
  gender:['מין','gender','sex','מגדר'],
  death:['תאריך פטירה','death_date','date of death','ת פטירה','תאריך פטירתו','date_death','dod'],
  booth:['מספר קלפי','קלפי','מס קלפי','מספר הקלפי','סמל קלפי','קלפי מספר','kalpi','kalpi number','ballot','ballot_number','ballot_box_number','polling station number','station number','booth','polling_station_id','kalpi_no','מספר קלפי ביישוב'],
  place:['מקום הצבעה','שם הקלפי','מקום קלפי','מקום הקלפי','שם מקום הקלפי','מקום ההצבעה','מיקום הצבעה','מיקום הקלפי','שם מקום הצבעה','מיקום קלפי','אתר הקלפי','אתר קלפי','שם אתר','מקום הקלפי שם המקום','שם מבנה','שם מוסד','מקום','polling_station','voting_place','station_name','ballot_location','kalpi_name','ballot_name','polling_place','polling_station_name'],
  dest:['כתובת הקלפי','כתובת קלפי','כתובת מקום ההצבעה','כתובת אתר הקלפי','כתובת הצבעה','כתובת מקום הצבעה','כתובת אתר','מען הקלפי','polling_address','station_address','polling_station_address','ballot_address','voting_address','kalpi_address'],
  min:['מבית','מבית מספר','ממספר בית','ממס בית','מספר בית מ','טווח תחתון','from house','house_from','from_number','min_house','house number from','מבית מס','מבית מספר'],
  max:['עד בית','עד מספר בית','עד בית מספר','עד בית מס','עד מס בית','מספר בית עד','טווח עליון','to house','house_to','to_number','max_house','house number to'],
  parity:['זוגיות','זוגי / אי זוגי','זוגי לא זוגי','סוג בתים','even odd','parity'],
  key:['מזהה רשומה','record_id','person_id','contact_id','מזהה אדם','מזהה איש קשר','מספר רשומה','קוד אישי','id'],
  parent1:['מזהה הורה ראשון','father_id','parent_id','parent1_id','father_tz','מספר אב','מזהה אב','תז אב','תעודת זהות האב','תז האב','מזהה הורה 1'],
  parent2:['מזהה הורה שני','mother_id','parent2_id','mother_tz','מספר אם','מזהה אם','תז אם','תעודת זהות האם','תז האם','מזהה הורה 2'],
  spouse:['מזהה בן או בת זוג','spouse_id','partner_id','spouse_tz','תז בן זוג','תז בת זוג','תעודת זהות בן/בת זוג','מזהה בן זוג','מזהה בת זוג'],
  kids:['מספר הילדים','מזהי ילדים','children','children_ids','child_ids','תז ילדים','ילדים','מספרי ילדים'],
  access:['נגישות','נגיש','קלפי נגישה','נגישה','קוד נגישות','accessible','accessibility','נגישות הקלפי']
};
const titles={gender:'מין',personal_status:'מצב אישי',family_tz:'תעודת זהות משפחתית',father_name:'שם האב',mother_name:'שם האם',relationship_status:'מצב משפחתי',education_last_year:'השכלה בשנה האחרונה',entrance:'כניסה',apartment:'דירה',postal_code:'מיקוד',former_name:'משפחה קודמת',status:'סטטוס',source:'מקור הנתונים',update_field:'שדה עדכון',notes:'הערות',uid:'מזהה משתמש',date_registered:'תאריך הרשמה',location:'מיקום',hometown:'עיר מוצא',work:'מקום עבודה',groups:'קבוצות',pages:'דפים',last_update:'עדכון אחרון',creation_time:'זמן יצירה',birth_country:'ארץ לידה',aliyah_date:'תאריך עלייה',organization:'ארגון',first_name:'שם פרטי',last_name:'שם משפחה',fullname:'שם מלא'};
const norm=v=>String(v??'').toLowerCase().normalize('NFKD').replace(/[\u0591-\u05bd\u05bf\u05c1\u05c2\u05c4\u05c5\u05c7\u200e\u200f'"׳״`’“”]/g,'').replace(/[\u05be\u2010-\u2015]/g,'-').replace(/\s+/g,' ').trim();
const slug=v=>norm(v).replace(/[^a-z0-9א-ת]/g,'');
function infer(cols){
  const k=cols.map(slug),m={};
  for(const [id,list] of Object.entries(fields)){
    for(const word of list){const p=k.indexOf(slug(word));if(p>=0){m[id]=p;break}}
  }
  if(m.number!=null&&['parent1','parent2','spouse'].some(k=>/tz$|תז|תעודתזהות/.test(slug(cols[m[k]]))))m.key=m.number;
  if(m.key==null&&m.number!=null)m.key=m.number;
  return m;
}
function value(r,m,k){const v=r[m[k]];return v==null||/^null$/i.test(v)?'':v}
const digits=v=>String(v||'').replace(/\D/g,'');
// Only a mapped identity column may link people across independent tables.
function identityNumber(raw){
  if(!raw)return 0;
  const text=String(raw).trim();
  if(/^\d{1,9}$/.test(text))return Number(text);
  if(!/^\d+(?:[\s-]+\d+)+$/.test(text))return 0;
  const number=digits(text);
  return number.length<=9?Number(number):0;
}
// A publisher banner in the identity cell is metadata, regardless of the row ID.
const creditMarker='created by @theisraelisbot @the_israelis';
function creditRow(row,column){
  const text=row[column];
  return typeof text==='string'&&text.length>=creditMarker.length&&text.toLowerCase().includes(creditMarker);
}
// An export may start with translated or abbreviated column names. Inspect
// only the first data row, and never discard a row carrying an actual ID.
function repeatedHeader(cols,row){
  if(!row?.length)return false;
  const mapping=infer(cols);
  if(mapping.number!=null&&/[0-9]/.test(row[mapping.number]??''))return false;
  let filled=0;
  const matches=new Set();
  for(let i=0;i<row.length;i++){
    const v=row[i];
    if(!hasCellValue(v))continue;
    filled++;
    const word=slug(v);
    if(word.length<2||i>=cols.length)continue;
    const label=slug(labelFor(cols[i],mapping,i));
    const key=Object.keys(mapping).find(k=>mapping[k]===i);
    if(word===slug(cols[i])||word===label||key&&fields[key].some(a=>slug(a)===word)||
      (word.length>=3&&label.endsWith(word)&&/^(שם|מספר|תעודת)$/.test(label.slice(0,-word.length))))
      matches.add(word);
  }
  const id=slug(row[mapping.number]);
  const core=matches.size>=5&&['זהות','תז','תעודתזהות'].includes(id)&&
    ['פרטי','שםפרטי'].includes(slug(row[mapping.first]))&&
    ['משפחה','שםמשפחה'].includes(slug(row[mapping.last]));
  return core||matches.size>=3&&matches.size*5>=filled*3;
}
function hasCellValue(value){
  if(value==null||value==='')return false;
  return !/^[\s\u0000\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2069]*(?:null|undefined|n\/a|[-–—]+|\[\s*\]|\{\s*\})?[\s\u0000\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2069]*$/i.test(value);
}
function displayIdentity(raw){
  if(!hasCellValue(raw))return '';
  const text=String(raw).trim();
  if(/^\d+$/.test(text))return text.replace(/^0+(?=\d)/,'');
  const number=identityNumber(text);
  return number?String(number):text;
}
function parseDate(s){
  if(!s)return;
  // Use the same spelling for numeric dates in the age filter and in
  // the displayed age, including compatibility digits and Hebrew dashes.
  const text=String(s).trim();
  const t=(/^[0-9./ -]+$/.test(text)?text:norm(text)).split(/[Tt ]/)[0];
  let m=t.match(/^(\d{4})[-./](\d\d?)[-./](\d\d?)$/)||t.match(/^(\d{4})(\d\d)(\d\d)$/),y,mo,d;
  if(m)[,y,mo,d]=m;
  else if((m=t.match(/^(\d\d?)[./-](\d\d?)[./-](\d{4})$/)))[,d,mo,y]=m;else return;
  const date=new Date(+y,+mo-1,+d,12);
  if(+y>999&&date.getFullYear()===+y&&date.getMonth()+1===+mo&&date.getDate()===+d)return date;
}
function ageMonths(b,ref){
  if(!b||!ref)return -1;
  return (ref.getFullYear()-b.getFullYear())*12+ref.getMonth()-b.getMonth()-Number(ref.getDate()<b.getDate());
}
function ageOf(birth,ref=new Date()){
  const n=ageMonths(parseDate(birth),ref);
  return n<0?'':String(Math.floor(n/12));
}
// Keep the numeric year predicate independent of the localized cell label.
function ageLabel(raw,until,now=new Date()){
  const b=parseDate(raw),end=until?parseDate(until):now;
  let label='';
  if(b&&end){
    const n=ageMonths(b,end);
    if(n<0)return '';
    const years=Math.floor(n/12),months=n%12;
    label=months?(years?years+(months>2?' ו־':' ו'):'')+
      (months===1?'חודש':months===2?'חודשיים':months+' חודשים'):String(years);
  }else label=duration(raw,until,now);
  return label&&until?label+' – בפטירה':label;
}
function calculatedAge(row,m,now=new Date()){
  const death=value(row,m,'death');
  return ageOf(value(row,m,'born'),death?parseDate(death):now);
}
function ageColumns(m){return m.born==null?[]:[m.born,m.death??null]}
function nameMapping(m){return [m.person??null,m.first??null,m.last??null]}
function displayName(row,m){
  const get=k=>value(row,m,k);
  return hasCellValue(get('person'))?get('person'):[get('first'),get('last')].filter(hasCellValue).join(' ');
}
function genderLetter(raw){
  const v=norm(raw);
  if(['ז','זכר','m','male'].includes(v))return 'ז';
  if(['נ','נקבה','f','female'].includes(v))return 'נ';
  return '';
}
const homeFields=['street','house','apartment','city'];
const residenceFields=[...homeFields,'address','entrance','postalCode'];
const homeGroups={street:-4,house:-5,apartment:-6,city:-7};
const homeKeys=Object.values(homeGroups);
function homeMapping(m){return [m.address,...homeFields.map(k=>m[k]??null)]}
function sameHome(index,m){
  return !!index&&m.address!=null&&homeMapping(m).every((id,i)=>index[i]===id);
}
function cleanAddress(raw){
  if(!hasCellValue(raw))return '';
  const text=String(raw).replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g,'').trim()
    .replace(/(?:^|[\s-])0$/,'').trim().replace(/\s+/g,' ');
  return hasCellValue(text)?text:'';
}
// Work in stored character order, regardless of the RTL display of a slash.
// Require both street and city. A street name can itself contain a number.
function splitAddress(text){
  if(!text)return null;
  const line=text.replace(/(\d)\s*\/\s*(?=\d)/g,'$1/');
  const match=/^(.+) (\d+[א-תa-z]?)(?:\/(\d+[א-תa-z]?))? ([^\s/].*)$/i.exec(line);
  if(!match)return null;
  const [,street,house,apartment='',city]=match;
  if(!/\p{L}/u.test(city)||!/\p{L}/u.test(street)||/\/$/.test(street)||/^0+$/.test(house))return null;
  return {street,house,apartment,city};
}
function readHome(row,m){
  const address=cleanAddress(value(row,m,'address'));
  const parsed=splitAddress(address);
  if(parsed)return {...parsed,address};
  const out={address};
  if(address)return {address,street:'',city:'',house:'',apartment:''};
  for(const key of homeFields)out[key]=displayField(key,value(row,m,key));
  return out;
}
function homeKey(key,text){
  if(!hasCellValue(text))return '';
  const x=norm(text);
  return key==='house'||key==='apartment'?x.replace(/^0+(?=\d)/,''):x;
}
function sameResidence(full,split){
  if(!full.address)return true;
  for(const k of addressColumns){
    const a=homeKey(k,full[k]);
    if(!a||a!==homeKey(k,split[k]))return false;
  }
  const apt=homeKey('apartment',full.apartment),other=homeKey('apartment',split.apartment);
  return !apt||!other||apt===other;
}
function itemHome(item,m){
  if(item.home&&sameHome(item.homeMap,m))return item.home;
  const home=readHome(item.row,m);
  if(m.address!=null){item.home=home;item.homeMap=homeMapping(m)}
  return home;
}
function home(row,m,location){
  const a=location||readHome(row,m);
  if(a.address)return a.address;
  const v=k=>displayField(k,value(row,m,k));
  const num=[a.house,a.apartment].filter(Boolean).join('/')||[v('min'),v('max')].filter(Boolean).join('–');
  const street=[a.street,num,v('parity')?'('+v('parity')+')':''].filter(Boolean).join(' ');
  return [street,a.city].filter(Boolean).join(', ');
}
const relNames={parentsFamily:'הורים – אחים',spouseFamily:'בני זוג – ילדים',family:'כל המשפחה',parents:'הורים',siblings:'אחים',spouses:'בני זוג',kids:'ילדים',building:'שכנים בבניין'};
const relNotes={
 parentsFamily:'הורים ולאחריהם אחים.',spouseFamily:'בני זוג ולאחריהם ילדים.',family:'הורים, אחים, בני זוג וילדים.',
 parents:'על פי מזהי הורים או רשימת ילדים שתועדה בקובץ.',
 siblings:'נמצא מזהה משותף של הורה אחד לפחות.',
 spouses:'הקשר רשום במפורש באחת הרשומות.',
 kids:'לפי רשימת הילדים או מזהי ההורים שבטבלה.',
 building:'אותם יישוב, רחוב ומספר בית בקובץ. הכתובת עשויה להיות ישנה וכוללת גם בני בית.'
};
function ref(v){
  const x=String(v??'').trim();
  if(!x||/^(?:0+|-+|null|unknown|none|nan|n\/a|לא ידוע|לא צוין|חסר)$/i.test(x))return '';
  return /^\d+$/.test(x)?x.replace(/^0+(?=\d)/,''):x;
}
function getLinks(r,m){
  const v=k=>value(r,m,k);
  const parents=[ref(v('parent1')),ref(v('parent2'))].filter(Boolean);
  let kids=String(v('kids')??'');
  if(kids.startsWith('[')){
    try{const ids=JSON.parse(kids);if(Array.isArray(ids))kids=ids.join(';')}catch{}
  }
  return {id:ref(v('key')),parents,partner:ref(v('spouse')),kids:kids.split(/[\s,;|·]+/).map(ref).filter(Boolean)};
}
function building(r,m,location){
  const a=location||(m.address!=null?readHome(r,m):null);
  const [city,street,no]=['city','street','house'].map(k=>norm(ref(a?a[k]:value(r,m,k))));
  if(!city||!street||!no||!/^\d+[א-תa-z]?$/.test(no)||/^0+$/.test(no))return '';
  return JSON.stringify([city,street,no]);
}
function linkReason(kind,r,m){
  const a=getLinks(r,m);
  if(kind==='building')return building(r,m)?'':'נדרשים יישוב, רחוב ומספר בית יחיד. טווח בתים אינו מזהה בניין.';
  if(m.key==null)return 'נדרשת עמודת מזהה רשומה לקישור בין רשומות.';
  if(!a.id)return 'ברשומה הזו חסר מזהה תקין.';
  if(kind==='spouses')return m.spouse==null?'אין עמודה של מזהה בן או בת זוג.':'';
  if(kind==='siblings'&&!a.parents.length)return 'לא נמצא ברשומה מזהה של אחד ההורים.';
  if(m.kids==null&&m.parent1==null&&m.parent2==null)return 'לא נמצאו עמודות עם מזהי הורים או ילדים.';
  if(kind==='parents'&&!a.parents.length&&m.kids==null)return 'ברשומה הזו אין מזהי הורים.';
  return '';
}

// Display derived values without altering imported fields.
function phoneLocal(raw){
  const v=String(raw||'').trim().replace(/[()\s-]/g,'');
  return /^(?:\+|00)?9720?\d{8,9}$/.test(v)?v.replace(/^(?:\+|00)?9720?/,'0'):raw;
}
function displayField(k,raw){
  if(!hasCellValue(raw))return '';
  if(k==='number')return displayIdentity(raw);
  if(k==='address')return cleanAddress(raw);
  if(['city','street'].includes(k))return raw.replace(/(?: |-)0$/,'').trim()||raw;
  if(k==='phone')return phoneLocal(raw);
  if(k==='gender')return /^(?:m|male)$/i.test(raw)?'זכר':/^(?:f|female)$/i.test(raw)?'נקבה':raw;
  return raw;
}
function duration(raw,until,today=new Date()){
  // A year-only record is an estimate. Never invent a day for calendar conversion.
  const partial=v=>{
    const match=String(v||'').trim().match(/^(\d{4})(?:-(\d{1,2}))?$/);
    if(!match||+match[1]<1000||match[2]&&(+match[2]<1||+match[2]>12))return;
    return new Date(+match[1],Number(match[2]||1)-1,1,12);
  };
  const start=parseDate(raw),end=until?parseDate(until):today;
  const b=start||partial(raw),now=end||partial(until);
  if(!b||!now)return '';
  const total=ageMonths(b,now);
  if(total<0||total>1451)return '';
  const y=Math.floor(total/12),m=total%12;
  const year=y===1?'שנה':y===2?'שנתיים':y+' שנים';
  const month=m===1?'חודש':m===2?'חודשיים':m+' חודשים';
  if(!start||!end){
    const yearOnly=x=>/^\d{4}$/.test(String(x).trim());
    if(yearOnly(raw)||yearOnly(until))return 'כ־'+(now.getFullYear()-b.getFullYear())+' שנים';
    return 'כ־'+(y?year+(m?(m>2?' ו־':' ו')+month:''):month);
  }
  return y?(m?year+(m>2?' ו־':' ו')+month:year):month;
}

const familyColumns=['key','parent1','parent2','spouse','kids'],addressColumns=['city','street','house'];
function hasFamily(m){return m.key!=null&&(m.parent1!=null||m.parent2!=null||m.spouse!=null||m.kids!=null)}
function hasAddress(m){return m.address!=null||m.city!=null&&m.street!=null&&m.house!=null}
function linkMapping(m){
  if(!hasFamily(m)&&!hasAddress(m))return null;
  return Object.fromEntries([...familyColumns,...addressColumns,'address'].filter(k=>m[k]!=null).map(k=>[k,m[k]]));
}
function sameLinkMap(saved,m,isAddress){
  return !!saved&&(isAddress?hasAddress(saved):hasFamily(saved))&&
    (isAddress?[...addressColumns,'address']:familyColumns).every(k=>saved[k]===m[k]);
}

async function indexHeaders(scope){
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(scope)));
  const key=Array.from(new Uint8Array(digest),x=>x.toString(16).padStart(2,'0')).join('');
  return {'X-Index':'agron-v10','X-Index-Scope':key};
}

function childCount(raw){
  if(!hasCellValue(raw))return '';
  let ids=String(raw).trim();
  if(ids.startsWith('[')){try{const parsed=JSON.parse(ids);if(Array.isArray(parsed))return String(parsed.filter(hasCellValue).length)}catch{}}
  return String(ids.split(/[\s,;|·]+/).filter(hasCellValue).length);
}
function labelFor(c,m,i){
  const id=m.number===i?'number':Object.keys(m).find(k=>m[k]===i);
  if(id)return id==='kids'?'מספר הילדים':fields[id][0];
  return Object.hasOwn(titles,c.toLowerCase())?titles[c.toLowerCase()]:c;
}

function inSourceScope(msg,s){
  return msg.sources?msg.sources.includes(s):msg.src<0||msg.src===s;
}
function sheetFields(dbs,maps,source,sources=source<0?dbs.map((_,i)=>i):[source]){
  const columns=[],names=new Map();
  
  for(const s of sources){
    const seen=new Set();
    // Older saved mappings predate the explicit gender field.
    dbs[s].genderColumn=dbs[s].cols.findIndex(c=>['gender','sex','מין','מגדר'].includes(slug(c)));
    dbs[s].cols.forEach((raw,i)=>{
      const m=maps[s];
      if(i===m.address)return; // The source text belongs in record details only.
      const hiddenNames=['כניסה','מזהה הורה ראשון','מזהה הורה שני','מזהה בן או בת זוג','תעודת זהות משפחתית','מקור הנתונים','שדה עדכון'];
      if(hiddenNames.some(name=>slug(name)===slug(raw))||['entrance','parent1','parent2','spouse'].some(k=>maps[s][k]===i)||['family_tz','source','update_field'].includes(raw.trim().toLowerCase()))return;
      const mapped=m.number===i?'number':Object.keys(m).find(k=>m[k]===i);
      if(['entrance','parent1','parent2','spouse'].includes(mapped)||['family_tz','source','update_field'].includes(raw.trim().toLowerCase())||['תעודת זהות משפחתית','מקור הנתונים','שדה עדכון','כניסה','מזהה הורה ראשון','מזהה הורה שני','מזהה בן או בת זוג'].some(n=>slug(n)===slug(raw)))return;
      const internal=raw.trim().toLowerCase()==='id'&&mapped!=='number';
      let key=internal?'internal:id':mapped?'field:'+mapped:'raw:'+raw.toLowerCase();
      while(seen.has(key))key+=' ';
      seen.add(key);
      let field=names.get(key);
      if(!field){
        field={key,internal,label:labelFor(raw,maps[s],i),mapped,raw,idx:new Map()};
        columns.push(field);names.set(key,field);
      }
      field.idx.set(s,i);
    });
  }
  if(!names.has('field:person')&&sources.some(s=>maps[s].first!=null||maps[s].last!=null)){
    columns.push({key:'field:person',mapped:'person',raw:'שם מלא',label:'שם מלא',idx:new Map()});
  }
  if(!names.has('field:age')&&sources.some(s=>maps[s].born!=null)){
    columns.push({key:'field:age',mapped:'age',label:'גיל',raw:'גיל',idx:new Map()});
  }
  if(sources.some(s=>maps[s].address!=null)){
    for(const mapped of homeFields){
      const key='field:'+mapped,label=fields[mapped][0];
      if(!names.has(key))columns.push({key,mapped,label,raw:label,idx:new Map()});
    }
  }
  if(source<0&&sources.some(s=>/elector|אלקטור/i.test(dbs[s].label+' '+(dbs[s].origin||'')))&&sources.length>1&&!columns.some(f=>f.mapped==='former')){
    const at=columns.findIndex(f=>f.mapped==='last');
    columns.splice(at<0?columns.length:at+1,0,{key:'field:former',mapped:'former',label:'שם קודם',raw:'שם קודם',idx:new Map()});
  }
  const labels=new Map();
  for(const f of columns)labels.set(f.label,(labels.get(f.label)||0)+1);
  for(const f of columns)if(labels.get(f.label)>1&&!f.src)f.label=f.raw;
  const rank=f=>f.src?100:({'שם מלא':0,'שם פרטי':1,'שם משפחה':2,'תעודת זהות':3,'עיר':4,'רחוב':5,'מספר בית':6,'דירה':7})[f.label]??10;
  return columns.sort((a,b)=>rank(a)-rank(b));
}
