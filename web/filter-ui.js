// Positive distances run from the rightmost field towards the left.
const fieldRail=$('dynamic'),strip=$('fieldStrip');
const fieldMeasure=document.createElement('canvas').getContext('2d');
function fieldArrows(){
  const x=Math.abs(fieldRail.scrollLeft),end=fieldRail.scrollWidth-fieldRail.clientWidth;
  $('fieldsBack').disabled=x<1;
  $('fieldsNext').disabled=x>=end-1;
}
function sizeSearchFields(){
  const style=getComputedStyle($('q')),unit=parseFloat(style.fontSize)||16;
  fieldMeasure.font=style.fontWeight+' '+unit+'px '+style.fontFamily;
  const width=text=>Math.ceil(fieldMeasure.measureText(text).width);
  const minQuick=width($('q').placeholder)+(innerWidth<=920?55:117);
  const quick=Math.max(minQuick,Math.min(width($('q').value)+85,innerWidth*.38));
  $('quick').style.setProperty('--quick-width',quick+'px');
  const fields=[...fieldRail.children].filter(label=>!label.hidden),gap=7;
  const available=Math.max(0,strip.clientWidth-64);
  let total=0,filled=0,maxEmpty=0;
  for(const label of fields){
    const input=label.querySelector('input'),active=!!input.value;
    const base=Math.max(unit*(input.name==='number'?8:6.4),width(input.placeholder)+32);
    const w=Math.ceil(Math.max(base,Math.min(width(input.value)+38,Math.max(base,available*.66))));
    label.style.setProperty('--field-width',w+'px');
    label.classList.toggle('filled',active);
    label.style.setProperty('--before',(4+filled)+'px');
    if(active)filled+=w+gap;
    else maxEmpty=Math.max(maxEmpty,w);
    total+=w+gap;
  }
  let after=filled;
  for(const label of fields)if(label.classList.contains('filled')){
    after-=parseFloat(label.style.getPropertyValue('--field-width'))+gap;
    label.style.setProperty('--after',(4+after)+'px');
  }
  strip.classList.toggle('fits',total+1<=strip.clientWidth);
  // When there is no longer space for an empty input between pinned ones,
  // let fields wrap instead of covering each other.
  fieldRail.classList.toggle('crowded',filled>0&&filled+maxEmpty>available&&total+1>strip.clientWidth);
  fieldArrows();
}
function slideFields(direction){
  const active=[...fieldRail.querySelectorAll('.filled')].reduce((w,label)=>w+label.offsetWidth+7,0);
  fieldRail.scrollBy({left:direction*Math.max(100,(fieldRail.clientWidth-active)*.72),behavior:'smooth'});
}
$('fieldsBack').onclick=()=>slideFields(1);
$('fieldsNext').onclick=()=>slideFields(-1);
fieldRail.addEventListener('scroll',fieldArrows,{passive:true});
fieldRail.addEventListener('wheel',e=>{
  if(e.ctrlKey||e.shiftKey||Math.abs(e.deltaX)>=Math.abs(e.deltaY)||fieldRail.scrollWidth<=fieldRail.clientWidth)return;
  e.preventDefault();
  fieldRail.scrollLeft-=e.deltaY*(e.deltaMode===1?30:e.deltaMode===2?fieldRail.clientWidth:1);
},{passive:false});
$('searchForm').addEventListener('input',sizeSearchFields);
new ResizeObserver(sizeSearchFields).observe(strip);
document.fonts.ready.then(sizeSearchFields);
