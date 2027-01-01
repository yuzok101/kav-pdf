import { advanced,allowedKind,stampText } from './phase.mjs';
import './editor.css';
import sample from '../fixtures/03-price.pdf?inline';
import icon from '../fixtures-operations/transparent.png?inline';
import { interpret } from './interpret.mjs';
import { draftStatus,loadDraft,saveDraft,removeDraft,fingerprint } from './device-draft.mjs';
import { knownXmp } from './xmp-report.mjs';
import { setupPad } from './draw-pad.mjs';
import { FONTS, fontBytes, latinCompanion, closestFont } from './fonts.mjs';
import { recordDoc,recordEdit,recordFailure,recordSizes,recordClickDistance,clickToleranceScale,recordCorrection,recordAccepted,diagnose,learningSummary,clearLearning,ocrConfidenceThreshold } from './learn.mjs';
import { ocrPage } from './ocr.mjs';
import bidiFactory from 'bidi-js';
const bidi=bidiFactory();
// Lines extracted from a PDF may arrive in visual (reversed) order and with
// word spaces missing. These helpers fix the *display* only: reordering a
// visual-order Hebrew string with the bidi algorithm yields logical order
// and keeps numbers intact; the original strings are what the worker sees.
const reorderVisual=t=>bidi.getReorderedString(t,bidi.getEmbeddingLevels(t,'rtl'));
const HEB=/[\u05d0-\u05ea]/u, FINAL_HEB='ךםןףץ';
function looksVisual(t){ // final letters start words only in visual order
 let start=0,end=0;
 for(const w of t.split(/\s+/u)){const letters=[...w].filter(c=>HEB.test(c));if(!letters.length)continue;
  if(FINAL_HEB.includes(letters[0]))start++;if(FINAL_HEB.includes(letters.at(-1)))end++;}
 return start>0&&start>end;
}
function commonEnds(a,b){const x=a.replace(/\s+/gu,''),y=b.replace(/\s+/gu,'');const len=Math.min(x.length,y.length);let p=0,q=0;
 while(p<len&&x[p]===y[p])p++;while(q<len-p&&x[x.length-1-q]===y[y.length-1-q])q++;return p+q;}
function repairSpaces(t){
 return t
  .replace(/([ךםןףץ])(?=[\u05d0-\u05ea])/gu,'$1 ') // a final letter ends a word: glued next word
  .replace(/([\u05d0-\u05ea])(?=[0-9])/gu,'$1 ')
  .replace(/([0-9])(?=[\u05d0-\u05ea])/gu,'$1 ')
  .replace(/([\u05d0-\u05ea])(?=[A-Za-z])/gu,'$1 ')
  .replace(/([A-Za-z])(?=[\u05d0-\u05ea])/gu,'$1 ')
  .replace(/([,;:!?])(?=[\u05d0-\u05eaA-Za-z])/gu,'$1 ')
  .replace(/\s+/gu,' ').trim();
}
function displayText(t,counterpart){
 if(typeof t!=='string'||!HEB.test(t))return t;
 let out=t;const flipped=reorderVisual(t);
 if(looksVisual(t)&&!looksVisual(flipped))out=flipped;
 else if(counterpart&&commonEnds(flipped,counterpart)>commonEnds(t,counterpart)+1)out=flipped;
 return repairSpaces(out);
}
function diffParts(old,next){ // display strings -> [before, changed, after] each side
 const a=Array.from(old),b=Array.from(next),len=Math.min(a.length,b.length);let start=0,end=0;
 while(start<len&&a[start]===b[start])start++;
 while(end<len-start&&a[a.length-1-end]===b[b.length-1-end])end++;
 // Widen the mark to whole words: "150 <- 175", not "50 <- 75".
 while(start>0&&a[start-1]!==' '&&b[start-1]!==' ')start--;
 while(end<a.length-start&&end<b.length-start&&a[a.length-end]!==' '&&b[b.length-end]!==' ')end++;
 if(start>=a.length-end||start>=b.length-end){start=0;end=0;
  while(start<len&&a[start]===b[start]&&a[start]!==' ')start++;
  // one side only deleted/inserted inside a word: mark the whole word
  let s0=start;while(s0>0&&a[s0-1]!==' '&&b[s0-1]!==' ')s0--;
  let ea=a.length,eb=b.length;
  while(ea>s0&&a[ea-1]!==' ')ea--;while(eb>s0&&b[eb-1]!==' ')eb--;
  return {old:[a.slice(0,s0).join(''),a.slice(s0,ea).join(''),a.slice(ea).join('')],
          next:[b.slice(0,s0).join(''),b.slice(s0,eb).join(''),b.slice(eb).join('')]};}
 return {old:[a.slice(0,start).join(''),a.slice(start,a.length-end).join(''),end?a.slice(-end).join(''):''],
         next:[b.slice(0,start).join(''),b.slice(start,b.length-end).join(''),end?b.slice(-end).join(''):'']};
}
const $=id=>document.getElementById(id), q=(s,r=document)=>[...r.querySelectorAll(s)];
// Normal hamburger menu: all secondary options live in one drawer.
{
  const more=$('more-work'),summary=more.querySelector('summary');
  summary.textContent='☰';
  summary.setAttribute('aria-label','תפריט אפשרויות');
  summary.title='תפריט אפשרויות';
  document.querySelector('.toolbar')?.append(more);
}
const node=(tag,text,cls)=>{const el=document.createElement(tag);if(text!==undefined)el.textContent=text;if(cls)el.className=cls;return el;};
const bin=s=>Uint8Array.from(atob(s.split(',')[1]),c=>c.charCodeAt(0));
const mb=32*1024*1024, imageLimit=2*1024*1024;
const pageActionKeys=['page-up','page-down','page-omit','page-cw','page-ccw'];
function nativeShares(){try{return typeof navigator.share==='function'&&navigator.canShare?.({files:[new File(['%PDF-'],'document.pdf',{type:'application/pdf'})]});}catch{return false;}}
const supportsShare=nativeShares();
const kinds={stamp:'חותמת משרדית',restored:'עותק ששוחזר מהאחסון המקומי',replace:'החלפת טקסט',title:'עדכון כותרת','add-text':'הוספת טקסט',image:'הוספת תמונה','drawn-mark':'חתימה מצוירת',rotate:'סיבוב עמוד',blank:'הוספת עמוד ריק',duplicate:'שכפול עמוד',reorder:'שינוי סדר עמודים',omit:'השמטת עמוד',split:'חילוץ עמודים',merge:'מיזוג מסמכים',signature:'חתימה','signature-copy':'העתקת חתימה','signature-move':'העברת חתימה','signature-delete':'מחיקת חתימה'};
const overlay=new Set(['image','add-text','drawn-mark','stamp']);
const messages={protected:'המסמך מוגן בסיסמה. בלי הסיסמה אי אפשר לפתוח אותו.',signed:'המסמך חתום דיגיטלית. אפשר לערוך; החתימה תוסר מהעותק הערוך.',complex:'במסמך יש תוכן פעיל שלא ניתן לערוך בבטחה, למשל JavaScript או טופס XFA.',history:'לא הצלחנו לאמת את שלמות הקובץ. אין תצוגה או עותק מתוקן.',unreadable:'לא הצלחנו לפתוח ולאמת את הקובץ. בחרו PDF אחר, או בקשו עותק תקין ממי שיצר אותו.','not-pdf':'הקובץ לא זוהה כ־PDF.','limit':'הקובץ חורג מהמגבלות הבטוחות שנבדקו: עד 32 MB ועד 100 עמודים.',thumbnail:'במסמך קיימת תצוגה ממוזערת מוטמעת שלא ניתן לוודא שתתאים לעותק. אפשר לצפות במקור, אבל העריכה חסומה.',request:'הפעולה או הטקסט אינם בתבנית נתמכת.',ambiguous:'הטקסט מופיע ביותר מעמוד אחד. הוסיפו להוראה את מספר העמוד.','ambiguous-in-page':'אין יעד יחיד שמאומת בעמוד. ציינו שורה שלמה וייחודית; לא נבחר יעד במקומכם.','exact-target':'לא נמצאה שורה שלמה מתאימה. אם הטקסט סרוק, מצויר או מפוצל, לא תמיד ניתן לשנות אותו.',title:'לא נמצאה כותרת אחת שאפשר לזהות בבטחה. ציינו את מלוא השורה הקיימת והחדשה.',image:'בחרו תמונת PNG או JPEG תקינה עד 2 MB.','image-orientation':'בתמונה יש נתון כיוון שלא נבדק. בחרו תמונה אחרת או יצאו אותה מחדש.',overlap:'ההצמדה חופפת לשורה המקורית. הזיזו את המיקום או בחרו מקום אחר.',placement:'המיקום או הגודל אינם מתאימים לעמוד. התאימו את המיקום או הקטינו במפורש.',width:'הטקסט החדש לא נכנס בעמוד באותו גודל. נסו ניסוח קצר יותר, או בחרו גודל קטן יותר במפורש בעריכת המילה.','missing-glyph':'בגופן המקורי אין את התווים החדשים, אז לא החלפנו בשקט. לחצו על המילה ובחרו פונט מהרשימה, או נסו ניסוח אחר.',mark:'ציירו קו אחד לפחות. חתימה מצוירת אינה חתימה דיגיטלית.','page-plan':'סדר העמודים או הבחירה אינם חוקיים.','merge-input':'בחרו לפחות קובץ PDF נוסף.','outline-target':'אי אפשר לאמת את יעד הסימנייה אחרי הפעולה, או שהעמוד שלה ייעלם. לא נוצר עותק ששובר את הסימנייה.',
 'complex-assembly':'אי אפשר לשמור בבטחה על מבנה המסמך בפעולת העמודים הזו.','outside-change':'בדיקת פלט גילתה שינוי מחוץ לאזור המיועד.','logical-order':'סדר הטקסט בתוצר לא אומת.','unisolated':'לא ניתן לבודד בבטחה את שורת הטקסט.',layout:'המיקום או העיצוב לא נשמרו.','not-found':'לא נמצאה שורה נתמכת באותו יעד.',output:'לא הצלחנו לאמת את העותק שנוצר.',render:'לא הצלחנו לאמת שהשינוי נראה במיקום שנבחר.',structure:'מבנה העמוד אינו נתמך.',cancelled:'הבדיקה הופסקה. הטיוטה הקודמת לא השתנתה.',timeout:'הבדיקה הופסקה בגלל מגבלת זמן. הטיוטה הקודמת לא השתנתה.'};
let downloadNameManual=false;
let searchState=null,searchEpoch=0,searchHighlight=null,txtEpoch=0,auditEpoch=0,outlineEpoch=0,txtSnapshot=null;
let worker,ready=false,workId=0,waiting=new Map(),phase=null,doc=null,base=null,proposal=null,pending=null,generation=0,selection=0,showSource=false,zoom=100,viewEpoch=0,comparisonEpoch=0,mergeFiles=[],serial=0,dirtyDownloaded=false;
const HISTORY_BYTES=12*1024*1024,HISTORY_STEPS=4;let back=[],forward=[],historyLimit=false;
const urls=new Map();let lastDownload=null;
const txKind=k=>k==='add-text'||k==='stamp';
const visibleId=document.documentElement;visibleId.dataset.editorPhase=advanced?'1.1':'1.0';
if(!advanced){$('retention-note').textContent='הטיוטה נשארת בלשונית בלבד. רענון או סגירה יסירו אותה.';for(const id of ['device-draft','entry-report','search-panel','outline-panel','document-tools','page-cw','page-ccw'])$(id).classList.add('phase-unavailable');for(const o of [...$('kind').options])if(!allowedKind(o.value))o.remove();}

function notice(s,error=false){$('notice').textContent=s;$('notice').classList.toggle('error',error);}
function picture(id,bytes,alt=''){
 if(urls.has(id)){URL.revokeObjectURL(urls.get(id));urls.delete(id);}
 const e=$(id);e.alt=alt;e.hidden=!bytes;
 if(!bytes){e.removeAttribute('src');return;}
 const url=URL.createObjectURL(new Blob([bytes],{type:'image/png'}));urls.set(id,url);e.src=url;
}
function highlightPaper(){
 const el=$('paper-highlight');el.replaceChildren();el.setAttribute('hidden','');
 if(!doc||!searchHighlight||searchHighlight.generation!==generation||searchHighlight.page!==selection||showSource||$('paper').hidden)return;
 const p=doc.pages[selection];const [x,y,r,b]=searchHighlight.box;
 if([x,y,r,b,p.width,p.height].some(v=>!Number.isFinite(v))||x<0||y<0||r>p.width||b>p.height||r<=x||b<=y)return;
 el.setAttribute('viewBox',`0 0 ${p.width} ${p.height}`);
 const marker=document.createElementNS('http://www.w3.org/2000/svg','rect');
 for(const [k,v] of Object.entries({x,y,width:r-x,height:b-y,rx:1}))marker.setAttribute(k,v);
 el.append(marker);el.removeAttribute('hidden');
}
function resetSearch(clearFields=false){
 searchEpoch++;searchState=null;searchHighlight=null;highlightPaper();
 $('search-status').textContent='';$('search-results').replaceChildren();$('search-nav').hidden=true;$('search-expansion').hidden=true;$('search-edit').hidden=true;
 if(clearFields){$('search-query').value='';$('search-replacement').value='';$('search-panel').open=false;}
}
function navSearch(index){
 const s=searchState;if(!s||s.stamp!==generation||index<0||index>=s.matches.length)return;
 const item=s.matches[index];if(!doc?.pages[item.page])return;
 for(const [i,li] of [...$('search-results').children].entries()){
  if(i===index)li.setAttribute('aria-current','true');else li.removeAttribute('aria-current');
 }
 s.current=index;$('search-prev').disabled=index===0;$('search-next').disabled=index===s.matches.length-1;
 selection=item.page;showSource=false;searchHighlight=item.box?{generation,page:item.page,box:item.box}:null;
 q('#page-list button').forEach((k,j)=>{if(j===selection)k.setAttribute('aria-current','true');else k.removeAttribute('aria-current');});$('manual-page').value=selection;
 if(matchMedia('(max-width:770px)').matches)mobile('display',false);
 showPage();$('search-status').textContent=`עברתם לעמוד ${selection+1}. ${item.box?'השורה המאומתת מסומנת בתצוגה.':'לא נוצר סימון: אי אפשר למפות בוודאות את מלוא הרצף למיקום בעמוד.'}`;
}
async function findInDoc(mode){
 if(!doc||!ready||phase)return;
 if(proposal?.origin==='search-plan')changedInput();
 const text=$('search-query').value.trim();resetSearch();const stamp=generation,id=searchEpoch;
 if(!text){$('search-status').textContent='הזינו מילה או שורה לחיפוש.';return;}
 $('search-status').textContent='מחפש במכשיר…';
 const res=await query('search',{bytes:doc.bytes,q:text,mode},12000);
 if(id!==searchEpoch||generation!==stamp)return;
 if(!res.ok){$('search-status').textContent=messages[res.reason]??'לא ניתן לבדוק את החיפוש.';return;}
 searchState={matches:res.matches,stamp,current:-1,selected:new Set()};
 const term=mode==='partial'?'חלקי מילים':mode==='unpointed'?'בלי ניקוד':'מדויק';
 if(!res.matches.length){
  $('search-status').textContent=!res.hasText?'לא נמצא טקסט לחיפוש. העורך לא קורא טקסט מתוך תמונות או סריקות.':res.limited?'לא ניתן לאשר שכל הטקסט נבדק. לא נמצאה התאמה בחלק שנבדק.':`החיפוש ${term} הסתיים בלי התאמות בטקסט הקריא שנבדק.`;
  $('search-expansion').hidden=mode!=='exact'||!res.hasText;return;
 }
 $('search-status').textContent=`תוצאות חיפוש ${term} בטקסט שניתן לבדוק. ${res.limited?'החיפוש לא מכסה את כל התוכן.':'זו אינה בדיקת כיסוי מלאה.'}`;
 $('search-nav').hidden=false;$('search-prev').disabled=true;$('search-next').disabled=false;
 const container=$('search-results');let editable=0;
 for(const [i,row] of res.matches.entries()){
  const li=node('li',undefined,'search-item'),title=node('strong',`עמוד ${row.page+1}`),quote=node('bdi',displayText(row.text),'literal');
  const actions=node('div',undefined,'actions'), go=node('button','הצגת עמוד','secondary');go.type='button';go.setAttribute('aria-label',`הצגת עמוד ${row.page+1} לחיפוש`);go.onclick=()=>navSearch(i);actions.append(go);
  li.append(title,quote,actions);
  if(row.box){editable++;const label=node('label','בחירת השורה להצעת החלפה');const check=node('input');check.type='checkbox';check.setAttribute('aria-label',`בחירת שורה בעמוד ${row.page+1}: ${displayText(row.text)}`);label.prepend(check);actions.append(label);
   check.onchange=()=>{const selected=searchState?.selected;if(!selected)return;
    if(check.checked&&selected.size<4)selected.add(i);else if(check.checked){check.checked=false;$('search-status').textContent='אפשר לסמן עד ארבע שורות בהצעה אחת.';}else selected.delete(i);
    if(proposal?.origin==='search-plan'||phase==='resolve')changedInput();
    $('search-plan').disabled=!selected.size;};
  }else li.append(node('p',row.complete?'לניווט בלבד. השורה לא אומתה כיעד עריכה.':'לניווט בלבד. ההקשר המוצג מקוצר.','small'));
  container.append(li);
 }
 $('search-edit').hidden=!editable;$('search-plan').disabled=true;
}
function clearText(){
 txtEpoch++;txtSnapshot=null;$('txt-preview').value='';$('txt-result').hidden=true;$('txt-status').textContent='';
}
function clearOutline(){
 outlineEpoch++;$('outline-status').textContent='';$('outline-list').replaceChildren();
}
$('outline-load').onclick=async()=>{
 if(!doc||!ready||phase)return;clearOutline();const stamp=outlineEpoch;
 const current=doc;const status=$('outline-status');status.textContent='בודק יעדי סימניות במכשיר…';
 const r=await query('outline',{bytes:current.bytes});if(stamp!==outlineEpoch||current!==doc)return;
 if(!r.ok){status.textContent=messages[r.reason]??messages.output;return;}
 status.textContent=!r.present?'לא נמצא תוכן עניינים מוטמע.':r.complete?'מוצגות סימניות מהעותק הנוכחי.':'המבנה לא אומת במלואו; מוצג רק החלק שניתן לבדוק.';
 for(const item of r.entries){
  const li=node('li');li.style.marginInlineStart=`${Math.min(7,item.depth)*.75}rem`;
  const name=node('bdi',item.title??'סימנייה ללא כותרת');
  if(item.page===null||!current.ids[item.page]){li.append(name,node('span',' · היעד אינו זמין או לא אומת.','small'));}
  else{
   const b=node('button',undefined,'secondary');b.type='button';b.append(name,document.createTextNode(` · עמוד ${item.page+1}`));
   const key=current.ids[item.page].key;b.onclick=()=>{
    if(current!==doc)return;const index=doc.ids.findIndex(x=>x.key===key);if(index<0)return;
    showSource=false;q('#page-list button')[index]?.click();status.textContent=`הסימנייה מציגה את עמוד ${index+1} בעותק הנוכחי.`;
   };li.append(b);
  }
  $('outline-list').append(li);
 }
};
function clearTools(){
 clearText();clearOutline();auditEpoch++;$('doc-inventory').replaceChildren();
}
const auditLabels={Title:'כותרת',Subject:'נושא',Keywords:'מילות מפתח',Trapped:'סימון לכידה בדפוס',Author:'מחבר',Creator:'יוצר',Producer:'תוכנה',CreationDate:'תאריך יצירה כפי שנשמר',ModDate:'תאריך שינוי כפי שנשמר'};
async function showInventory(container,bytes,still=()=>true){
 container.textContent='בודק את מבנה הקובץ במכשיר…';
 const r=await query('inventory',{bytes},12000);
 if(!still())return;
 if(!r.ok){container.textContent=messages[r.reason]??messages.output;return;}
 const list=node('ul');
 const item=(name,value)=>{const li=node('li',`${name}: `);li.append(node('bdi',value));list.append(li);};
 const xml=knownXmp(r.xmpXml);
 for(const e of [...r.entries,...(xml?.entries??[]).map(x=>({...x,xmp:true}))]){
  const name=(e.xmp?'XMP · ':'')+(auditLabels[e.key]??e.key);
  const li=node('li');const title=`${name}: ${e.present?'נמצא':'לא נמצא'}`;
  if(e.present&&e.value!==null){
   const reveal=node('details',undefined,'audit-field');reveal.append(node('summary',`${title} · הצגת הערך`));
   reveal.addEventListener('toggle',()=>{const current=reveal.querySelector('bdi');if(reveal.open&&!current)reveal.append(node('bdi',e.value||'ערך ריק'));else if(!reveal.open)current?.remove();});
   li.append(reveal);
  }else li.textContent=title+(e.present?' · ערך לא נבדק':'' );
  list.append(li);
 }
 item('מזהה מסמך',r.documentId?'נמצא; הערך לא נבדק':'לא נמצא');
 item('חבילת XMP במסמך',xml?(xml.extra?'נמצאה; זוהו גם שדות מחוץ לרשימה, בלי להציג ערכים שלהם':'נמצאה; נבדקו רק השדות המוכרים ברשימה'):r.xmp?'נמצאה; לא הצלחנו לבדוק את שדות החבילה הזו':'לא נמצאה במיקום שנבדק');
 item('קבצים מצורפים במסמך',r.namedAttachments===null?'לא נבדק בהצלחה':String(r.namedAttachments));
 item('קבצים משויכים ברמת המסמך',r.associatedFiles?'נמצא רישום; התוכן לא נבדק':'לא נמצא');
 item('JavaScript או פעולות אוטומטיות',r.javascript?'נמצאו במסמך':'לא נמצאו');
 item('חתימה דיגיטלית',r.signature?'נמצאה במסמך':'לא נמצאה');
 item('תמונות ממוזערות מוטמעות',r.thumbPages.length?`עמודים ${r.thumbPages.map(i=>i+1).join(', ')}`:'לא נמצאו בשדות שנבדקו');
 container.replaceChildren(...(r.editLimit?[node('p','אפשר להציג דוח חלקי בלבד. הקובץ הזה לא נפתח לעריכה.','small')]:[]),list,node('p','בעותק הערוך שמורידים מהאתר מוסרים מטא־דאטה, JavaScript ופעולות, קבצים מצורפים וחתימה דיגיטלית. לא בדקנו מידע בתוך התמונות עצמן.','small'));
}
async function extractText(all){
 if(!doc||!ready||phase)return;clearText();const stamp=txtEpoch,where=!all&&showSource?base:doc;
 const index=all?null:where.ids.findIndex(i=>i.key===doc.ids[selection].key);
 if(index===-1){$('txt-status').textContent='לא נמצא עמוד מקביל במקור.';return;}
 $('txt-status').textContent='קורא את שכבת הטקסט במכשיר…';
 const r=await query('extract',{bytes:where.bytes,index},12000);if(stamp!==txtEpoch)return;
 if(!r.ok){$('txt-status').textContent=messages[r.reason]??messages.output;return;}
 txtSnapshot=r.text;$('txt-preview').value=r.text;$('txt-result').hidden=false;
 $('txt-status').textContent=`${where===base?'מהמקור':'מהטיוטה הנוכחית'}. סדר הקריאה אינו מובטח, במיוחד בטבלאות ובטורים.${r.limited.length?` עמודים ${r.limited.join(', ')}: טקסט חסר או סדר לא ודאי.`:''}`;
}
$('doc-audit').onclick=()=>{if(!doc||!ready||phase)return;const stamp=++auditEpoch;showInventory($('doc-inventory'),doc.bytes,()=>auditEpoch===stamp);};
let entryEpoch=0;
$('audit-file').onchange=async()=>{
 const stamp=++entryEpoch;const f=$('audit-file').files[0];$('audit-file').value='';if(!f||!ready)return;
 const box=$('entry-inventory');if(f.size>mb){box.textContent=messages.limit;return;}
 try{const bytes=new Uint8Array(await f.arrayBuffer());if(stamp===entryEpoch&&!doc)await showInventory(box,bytes,()=>stamp===entryEpoch&&!doc);}
 catch{if(stamp===entryEpoch)box.textContent=messages.unreadable;}
};
$('txt-page').onclick=()=>extractText(false);$('txt-all').onclick=()=>extractText(true);
$('txt-copy').onclick=async()=>{
 if(txtSnapshot===null)return;const stamp=txtEpoch;const box=$('txt-preview');
 try{if(!navigator.clipboard?.writeText)throw Error();await navigator.clipboard.writeText(txtSnapshot);if(stamp===txtEpoch)$('txt-status').textContent='הטקסט הועתק ללוח במכשיר.';}
 catch{if(stamp!==txtEpoch)return;box.focus();box.select();$('txt-status').textContent='הדפדפן לא אפשר העתקה ישירה. הטקסט סומן ואפשר להעתיק אותו ידנית.';}
};
$('txt-download').onclick=()=>{
 if(txtSnapshot===null)return;try{const a=node('a');const u=URL.createObjectURL(new Blob([txtSnapshot],{type:'text/plain;charset=utf-8'}));a.href=u;a.download='טקסט מהמסמך.txt';a.click();setTimeout(()=>URL.revokeObjectURL(u),3000);$('txt-status').textContent='בקשת הורדת הטקסט הועברה לדפדפן.';}
 catch{$('txt-status').textContent='ההורדה לא החלה. תצוגת הטקסט נשארה פתוחה.';}
};
let draftMeta=null,draftBusy=false,draftKnown=false,draftReading=false,draftReadEpoch=0,draftTimer=null,documentId=null,deviceVersion=null,savedDoc=null;
const draftNotice=text=>$('draft-status').textContent=text;
function draftButtons(){
 const save=$('draft-save'),restore=$('draft-open'),del=$('draft-delete'),meta=$('draft-meta');
 const hasDrawnMark=!!doc?.journal.some(b=>b.some(x=>x.kind==='drawn-mark'));
 $('drawn-local-only').hidden=!hasDrawnMark;save.hidden=!doc?.journal.length||hasDrawnMark;restore.hidden=!!doc||!draftMeta;del.hidden=!draftMeta;
 save.disabled=draftBusy||!draftKnown||!ready||!!phase||!!proposal||!documentId;
 restore.disabled=draftBusy||!ready||!!phase;del.disabled=draftBusy;
 save.textContent=draftMeta?.documentId===documentId&&draftMeta?'עדכנו את הטיוטה השמורה':'שמרו את הטיוטה במכשיר';
 if(!draftKnown){meta.textContent='לא ניתן לאמת אחסון מקומי כרגע.';return;}
 const date=x=>new Date(x).toLocaleString('he-IL',{dateStyle:'short',timeStyle:'short'});
 meta.textContent=draftMeta?`נשמרה במכשיר: ${date(draftMeta.savedAt)}. תפוגה: ${date(draftMeta.expiresAt)}.${doc?(savedDoc===doc.stateId&&deviceVersion===draftMeta.version?' העותק הנוכחי שמור.':' השינויים בעותק הנוכחי לא שמורים בטיוטה הזו.'):''}`:doc?.journal.length?'אין טיוטה שמורה. השינויים נשארו בלשונית בלבד.':'אין טיוטה שמורה.';
}
function acceptDraftMeta(meta){
 draftMeta=meta??null;draftKnown=true;clearTimeout(draftTimer);
 if(draftMeta)draftTimer=setTimeout(refreshDeviceDraft,Math.max(0,draftMeta.expiresAt-Date.now()));
 draftButtons();
}
async function refreshDeviceDraft(){
 if(draftBusy||draftReading)return;draftReading=true;const stamp=++draftReadEpoch;
 try{const r=await draftStatus();if(stamp!==draftReadEpoch)return;acceptDraftMeta(r.meta);
  if(r.status==='expired')draftNotice('הטיוטה פגה ונמחקה מהאחסון.');
  if(r.status==='invalid')draftNotice('רשומת טיוטה לא תקינה הוסרה בלי לפתוח אותה.');
 }catch{if(stamp!==draftReadEpoch)return;draftKnown=false;draftButtons();}finally{draftReading=false;}
}
function showDocumentUI(){
 $('opening').hidden=true;entryEpoch++;$('entry-report').hidden=true;$('more-work').append($('device-draft'));$('device-draft').hidden=false;$('entry-inventory').replaceChildren();$('work').hidden=false;document.querySelector('.mobile-nav').hidden=false;
 $('file-label').textContent=doc.name;$('doc-title').title=doc.name;document.body.classList.add('doc-open');mobile('display',false);refresh();
}
function checkedDraftShape(r,nb,nw){
 if(!Array.isArray(r.ids)||r.ids.length!==nw)return false;
 if(r.ids.some(x=>!x||typeof x.key!=='string'||x.key.length>80||typeof x.name!=='string'||x.name.length>120))return false;
 return new Set(r.ids.map(x=>x.key)).size===nw&&!r.ids.some(x=>/^s:/u.test(x.key)&&!Array.from({length:nb},(_,i)=>`s:${i}`).includes(x.key));
}
async function persistDeviceDraft(expected){
 if(draftBusy||!doc?.journal.length||phase||proposal||!documentId)return;
 if(doc.journal.some(b=>b.some(x=>x.kind==='drawn-mark')))return;
 const current=doc,source=base,id=documentId;draftBusy=true;draftReadEpoch++;draftButtons();draftNotice('שומר במכשיר…');
 try{
  if(current.bytes.byteLength>mb||source.bytes.byteLength>mb||!checkedDraftShape(current,source.pages.length,current.pages.length))throw Error('safety');
  const [baseHash,workHash]=await Promise.all([fingerprint(source.bytes),fingerprint(current.bytes)]);
  if(documentId!==id||doc!==current||phase||proposal)throw Error('changed');
  const r=await saveDraft({documentId:id,name:current.name,original:source.bytes,working:current.bytes,baseHash,workHash,ids:current.ids},expected);
  if(r.status==='conflict'){acceptDraftMeta(r.meta);draftNotice('הטיוטה השתנתה בלשונית אחרת. לא נכתבה גרסה מעליה. בדקו שוב ובחרו במפורש אם להחליף.');return;}
  if(r.status!=='saved')throw Error('storage');
  if(documentId===id){deviceVersion=r.meta.version;savedDoc=current.stateId;}
  acceptDraftMeta(r.meta);draftNotice('הטיוטה נשמרה במכשיר, מוצפנת.');
 }catch{draftNotice('לא ניתן היה לשמור את הטיוטה. העותק בלשונית נשאר פתוח. לא דרסנו טיוטה קודמת.');}
 finally{draftBusy=false;draftButtons();}
}
$('draft-save').onclick=()=>{
 if($('draft-save').disabled)return;
 const offered=draftMeta,expected=offered?.version??null;
 if(offered&&(offered.documentId!==documentId||offered.version!==deviceVersion)){
  confirmAction('כבר יש טיוטה שמורה. להחליף אותה בעותק הנוכחי? אי אפשר להחזיר את הטיוטה הקודמת אחרי ההחלפה.',()=>persistDeviceDraft(expected));
 }else persistDeviceDraft(expected);
};
$('draft-delete').onclick=()=>{
 if(!draftMeta||draftBusy)return;const version=draftMeta.version;
 confirmAction('המחיקה תסיר את הטיוטה מהדפדפן. מסמך פתוח בלשונית או קובץ שכבר הורד לא יימחקו.',async()=>{
  if(draftBusy)return;draftBusy=true;draftReadEpoch++;draftButtons();
  try{const r=await removeDraft(version);acceptDraftMeta(r.meta);
   draftNotice(r.status==='conflict'?'הטיוטה השתנתה בלשונית אחרת; לא מחקנו אותה.':r.status==='expired'?'הטיוטה פגה ונמחקה מהאחסון.':'אין עוד טיוטה שמורה במכשיר.');
  }catch{draftNotice('לא ניתן לאמת שהטיוטה נמחקה. נסו שוב.');}finally{draftBusy=false;draftButtons();}
 });
};
$('draft-open').onclick=async()=>{
 if(!ready||phase||doc||draftBusy||!draftMeta)return;const version=draftMeta.version;
 draftBusy=true;draftReadEpoch++;phase='restore';statusUI();draftNotice('בודק מחדש את הטיוטה במכשיר…');
 try{
  const result=await loadDraft(version);acceptDraftMeta(result.meta);
  if(result.status!=='present'){draftNotice(result.status==='expired'?'הטיוטה פגה ונמחקה מהאחסון.':'הטיוטה השתנתה או שאינה זמינה. לא נפתח קובץ.');return;}
  const r=result.record;
  if(!(r.original instanceof Uint8Array)||!(r.working instanceof Uint8Array)||r.original.byteLength>mb||r.working.byteLength>mb)throw Error('safety');
  const [a,b]=await Promise.all([fingerprint(r.original),fingerprint(r.working)]);if(a!==r.baseHash||b!==r.workHash)throw Error('safety');
  const source=await query('inspect',{bytes:r.original}),work=await query('inspect',{bytes:r.working});
  if(!source.ok||!work.ok||!checkedDraftShape(r,source.pages.length,work.pages.length)||!ready||phase!=='restore')throw Error('safety');
  const final=await draftStatus();acceptDraftMeta(final.meta);
  if(final.meta?.version!==version||r.expiresAt<=Date.now()||!ready||phase!=='restore'){
   draftNotice(final.status==='expired'?'הטיוטה פגה ונמחקה מהאחסון.':'הטיוטה השתנתה במהלך הבדיקה. לא נפתח קובץ.');return;
  }
  const ids=source.pages.map((_,i)=>({key:`s:${i}`,name:`עמוד ${i+1} במקור`}));
  base={name:r.name||'טיוטה ששוחזרה מהמכשיר',bytes:r.original,pages:source.pages,ids,journal:[]};
  doc={name:base.name,bytes:r.working,pages:work.pages,ids:r.ids,stateId:++serial,journal:[[{kind:'restored'}]]};
  documentId=r.documentId;deviceVersion=version;savedDoc=doc.stateId;generation++;showSource=false;
  showDocumentUI();picture('paper',work.png,'תצוגה חזותית של העמוד הראשון בטיוטה ששוחזרה');$('view-status').textContent='עמוד 1 · טיוטה';
  notice('הטיוטה השמורה נפתחה אחרי בדיקה. היסטוריית הביטול מהלשונית הקודמת לא נשמרה.');$('doc-title').focus();
  draftNotice('שוחזרה הטיוטה השמורה. שעת התפוגה לא השתנתה.');
 }catch{draftNotice('לא הצלחנו לאמת את הטיוטה; היא לא נפתחה.');}
 finally{draftBusy=false;if(phase==='restore')phase=null;statusUI();}
};
if(advanced){window.addEventListener('focus',refreshDeviceDraft);window.addEventListener('pageshow',refreshDeviceDraft);}
function statusUI(){
 draftButtons();
 for(const id of ['choose','demo'])$(id).disabled=!ready||!!phase;
 for(const id of ['interpret','manual-plan','prepare'])$(id).disabled=!ready||!!phase;
 $('cancel').hidden=!phase||phase==='boot';$('restart').hidden=ready||!!phase;
 $('undo').disabled=!back.length||!!phase;$('redo').disabled=!forward.length||!!phase;
 $('history-clear').disabled=!back.length&&!forward.length||!!phase;
 const label=back.at(-1)?.action??forward.at(-1)?.action;
 $('history-status').textContent=back.length?`הבא לביטול: ${label}.`:forward.length?`הבא לחידוש: ${label}.`:historyLimit?'פעולות ישנות יותר אינן זמינות לביטול.':'';
 $('close').disabled=!!phase;$('reset').disabled=!!phase;
 $('export').hidden=!doc?.journal.length||!!proposal||!!phase;
 $('download').disabled=!doc?.journal.length||!!proposal||!!phase;
 $('signature-btn').disabled=!doc||!!proposal||!!phase;
 $('add-text-btn').disabled=!doc||!!proposal||!!phase||showSource;
 $('search-run').disabled=!ready||!!phase;
 for(const id of ['doc-audit','txt-page','txt-all','audit-file','outline-load'])$(id).disabled=!ready||!!phase;
 const sameDownload=lastDownload?.doc===doc&&lastDownload.name===currentDownloadName();
 $('share-confirm').hidden=!advanced||!supportsShare||!sameDownload||lastDownload?.confirmed;
 $('share').hidden=!advanced||!supportsShare;$('share').disabled=$('download').disabled||!sameDownload||!lastDownload?.confirmed;
 for(const key of pageActionKeys)$(key).disabled=!doc||!!phase||showSource;
 $('page-prev').disabled=!doc||selection<=0;$('page-next').disabled=!doc||selection>=doc.pages.length-1;
 const multi=!!doc&&doc.pages.length>1;
 $('page-side-prev').hidden=!multi;$('page-side-next').hidden=!multi;
 $('page-side-prev').disabled=!doc||selection<=0;
 $('page-side-next').disabled=!doc||selection>=doc.pages.length-1;
 $('page-indicator').textContent=multi?`עמוד ${selection+1} מתוך ${doc.pages.length}`:'';
 if(doc){$('page-up').disabled||=selection===0;$('page-down').disabled||=selection>=doc.pages.length-1;$('page-omit').disabled||=doc.pages.length<=1;}
}
function query(type,extra={},ms=19000){
 if(!worker)return Promise.resolve({ok:false,reason:'cancelled'});
 const id=++workId;
 return new Promise(resolve=>{const timer=setTimeout(()=>{if(!waiting.has(id))return;stop('timeout');},ms);waiting.set(id,(v)=>{clearTimeout(timer);resolve(v);});worker.postMessage({id,type,...extra});});
}
function stop(reason){
 worker?.terminate();worker=null;ready=false;phase=null;const calls=[...waiting.values()];waiting.clear();for(const resolve of calls)resolve({ok:false,reason});statusUI();notice(messages[reason]??messages.unreadable,true);
}
async function boot(){
 if(phase)return;phase='boot';ready=false;statusUI();notice('רכיבי העריכה המקומיים נטענים…');
 worker=new Worker(new URL('./editor-worker.mjs',import.meta.url),{type:'module'});
 let bootSignal;const signaled=new Promise(resolve=>{const t=setTimeout(()=>resolve(false),14000);bootSignal=()=>{clearTimeout(t);resolve(true);};});
 worker.onmessage=({data:v})=>{if(v.type==='boot'){bootSignal();return;}if(v.type==='progress'){if(phase==='edit')notice(`בדיקת טיוטה במכשיר: ${v.current} מתוך ${v.total} פעולות אומתו.`);return;}
  const found=waiting.get(v.id);if(found){waiting.delete(v.id);found(v);}};
 worker.onerror=()=>stop('unreadable');
 if(!await signaled||!worker){if(worker)stop('timeout');return;}const r=await query('warm',{bytes:bin(sample)});if(!r.ok){if(worker)stop(r.reason);return;}
 ready=true;phase=null;statusUI();notice(doc?'המנוע המקומי מוכן. הטיוטה נשארה בלשונית.':'אפשר לבחור מסמך מהמכשיר או לפתוח דוגמה סינתטית.');
}
function mobile(mode,focus=true){
 document.querySelector('.desk').dataset.mode=mode;
 for(const key of ['instruct','display','pages'])$('nav-'+key).setAttribute('aria-current',String(mode===key));
 if(focus)$(({instruct:'instruct-title',display:'display-title',pages:'pages-title'})[mode]).focus();
}
function compareMode(mode){$('compare-visual').dataset.mode=mode;for(const m of ['both','before','after'])$('compare-'+m).setAttribute('aria-pressed',String(m===mode));}
function cleanProposal(){
 for(const [key,url] of urls)if(key instanceof Element&&$('placements').contains(key)){URL.revokeObjectURL(url);urls.delete(key);}
 compareMode('both');proposal=null;pending=null;$('approve-bar').hidden=true;$('approve-commit').disabled=true;document.body.classList.remove('approving');comparisonEpoch++;mergeFiles=[];$('proposal').hidden=true;$('comparison').hidden=true;$('compare-page').replaceChildren();$('before-empty').hidden=true;$('after-empty').hidden=true;$('placements').replaceChildren();$('merge-files').value='';$('merge-range').value='';$('merge-state').textContent='';$('merge-box').hidden=true;picture('before',null);picture('after',null);$('commit').disabled=true;statusUI();
}
function clarify(text,error=true){
 $('question').textContent=text;$('clarification').hidden=false;notice(text,error);$('clarify-title').focus();
}

function wipeHeld(){
 const seen=new Set();
 const wipe=b=>{if(b instanceof Uint8Array&&!seen.has(b)){seen.add(b);b.fill(0);}};
 wipe(doc?.bytes);wipe(base?.bytes);
 for(const h of [...back,...forward])wipe(h?.snapshot?.bytes);
 wipe(lastDownload?.doc?.bytes);
 for(const m of mergeFiles)wipe(m?.bytes);
}
function clearDoc(){wipeHeld();
 generation++;viewEpoch++;resetSearch(true);cleanProposal();doc=base=null;lastDownload=null;back=[];forward=[];historyLimit=false;documentId=deviceVersion=savedDoc=null;selection=0;zoom=100;$('paper-inner').className='';$('paper-inner').style.width='';baseFraction=null;$('zoom-value').textContent='100%';showSource=false;dirtyDownloaded=false;
 clearTools();$('document-tools').open=false;$('outline-panel').open=false;$('more-work').open=false;$('more-opening').open=false;$('work').hidden=true;$('opening').hidden=false;$('entry-report').hidden=false;$('more-opening').insertBefore($('device-draft'),$('entry-report'));$('device-draft').hidden=false;$('file').value='';document.body.classList.remove('doc-open');$('instruction').value='';$('old').value='';$('replacement').value='';$('new-text').value='';$('download-name').value='מסמך ערוך';downloadNameManual=false;$('file-label').textContent='';$('doc-summary').textContent='';$('page-list').replaceChildren();$('manual-page').replaceChildren();$('change-list').replaceChildren();$('clarification').hidden=true;$('question').textContent='';picture('paper',null);statusUI();
}
async function openFile(f){
 if(!f||!ready||phase||doc)return;
 if(f.size>mb){notice(messages.limit,true);return;}
 phase='inspect';statusUI();notice('בודק התאמה, הגנה ומספר עמודים במכשיר…');
 let bytes;try{bytes=new Uint8Array(await f.arrayBuffer());}catch{phase=null;statusUI();notice(messages.unreadable,true);return;}
 if(phase!=='inspect')return;
 let result=await query('inspect',{bytes});
 if(!result.ok&&result.reason==='protected'){
  const password=prompt('המסמך מוגן בסיסמה. מה הסיסמה?');
  if(password)result=await query('inspect',{bytes,password});
 }
 phase=null;statusUI();
 if(!result.ok){notice(messages[result.reason]??messages.unreadable,true);$('choose').focus();return;}
 if(result.bytes)bytes=result.bytes;
 const ids=result.pages.map((_,i)=>({key:`s:${i}`,name:`עמוד ${i+1} במקור`}));
 base=doc={name:f.name,bytes,pages:result.pages,ids,journal:[]};documentId=crypto.randomUUID?.()??null;generation++;
 recordDoc(result.pages.length);ocrCache.clear();
 downloadNameManual=false;$('download-name').value=safeName(f.name);
 showDocumentUI();
 picture('paper',result.png,'תצוגה חזותית של עמוד 1 במסמך המקורי');$('view-status').textContent='עמוד 1 · מקור';hoverKey='';refreshHoverWords();
 notice(result.signed?'המסמך נפתח. הוא חתום דיגיטלית — אפשר לערוך, והחתימה הדיגיטלית תוסר מהעותק הערוך.':'המסמך נפתח. אפשר ללחוץ על מילה, שורה או חתימה ולשנות.');$('doc-title').focus();
}
function labelIndex(i){return `עמוד ${i+1}`;}
function refresh(){
 if(!doc)return;resetSearch();clearTools();selection=Math.min(selection,doc.pages.length-1);const n=doc.pages.length;
 $('doc-summary').textContent=`${n} ${n===1?'עמוד':'עמודים'} · ${doc===base?'המקור ללא שינויים':'טיוטה שנבדקה'}`;
 document.documentElement.style.setProperty('--page-aspect',String(doc.pages[selection].width/doc.pages[selection].height));
 $('page-list').replaceChildren();$('manual-page').replaceChildren();
 doc.pages.forEach((p,i)=>{
  const li=node('li'),b=node('button',labelIndex(i),'secondary');b.type='button';if(i===selection)b.setAttribute('aria-current','true');
  b.append(node('span',`${doc.ids[i].name} · ${p.text?(p.bounded?'נמצא טקסט; עריכה דורשת בדיקה':'כיסוי הטקסט לא אומת'):'לא נמצא טקסט קריא; ללא החלפת טקסט'}`,'sub'));
  b.addEventListener('click',()=>{searchHighlight=null;selection=i;if(showSource&&!base.ids.some(x=>x.key===doc.ids[i].key))showSource=false;
   q('#page-list button').forEach((k,j)=>{if(i===j)k.setAttribute('aria-current','true');else k.removeAttribute('aria-current');}); $('manual-page').value=i;showPage();if(matchMedia('(max-width: 770px)').matches)mobile('display');});
  li.append(b);$('page-list').append(li);const opt=node('option',labelIndex(i));opt.value=String(i);$('manual-page').append(opt);
 });$('manual-page').value=selection;
 $('page-region').hidden=n<=1;$('source-toggle').disabled=doc===base;
 $('change-list').replaceChildren(...doc.journal.flatMap(entry=>entry.map(x=>changeLine(x))));
 statusUI();
}
async function showPage(){
 scanManual=false;
 if(!doc)return;clearText();document.querySelectorAll('.sig-choice').forEach(el=>el.remove());statusUI();const tick=++viewEpoch, selected=doc.ids[selection], where=showSource?base:doc,index=showSource?where.ids.findIndex(x=>x.key===selected.key):selection;
 document.documentElement.style.setProperty('--page-aspect',String(doc.pages[selection].width/doc.pages[selection].height));
 $('source-toggle').setAttribute('aria-pressed',String(showSource));$('source-toggle').textContent=showSource?'חזרה לטיוטה':'מקור';
 picture('paper',null);highlightPaper();
 if(index<0){$('view-status').textContent='לעמוד שנוסף אין תצוגה במסמך המקורי.';return;}
 $('view-status').textContent=`${labelIndex(index)} · ${where===base?'מקור':'טיוטה'}`;
 const r=await query('page',{bytes:where.bytes,index});if(tick!==viewEpoch)return;
 if(r.ok){picture('paper',r.png,`תצוגה חזותית של עמוד ${index+1} ${where===base?'במקור':'בטיוטה'}`);highlightPaper();refreshHoverWords();}
 else $('view-status').textContent=messages[r.reason]??messages.render;
}
function changeLine(x){
 const li=node('li',undefined,'change-line');li.append(node('strong',`${kinds[x.kind]}${Number.isInteger(x.page)?` · עמוד ${x.page+1}`:Number.isInteger(x.id)?` · עמוד ${x.id+1}`:''}`));
 if(x.normalized)li.append(node('span',' · נמצאה התאמה לפי רווחים או צורת המירכאות. בדקו את הנוסח המדויק.','small'));
 if(x.kind==='rotate')li.append(node('span',` · 90 מעלות ${x.turn===90?'ימינה':'שמאלה'}`));
 if(x.title)li.append(node('span',' · הכותרת זוהתה לפי מיקום וגודל בראש העמוד.','small'));
 if(x.old!==undefined){
  // One short row: old (changed part marked) <- new (changed part marked),
  // both in logical order for display even if the PDF line was visual/glued.
  const rawNext=x.replacement??x.next;
  const parts=diffParts(displayText(x.old,rawNext),displayText(rawNext));
  const side=([before,changed,after])=>{const inline=node('bdi',undefined,'literal');inline.dir='auto';
   inline.append(before);if(changed)inline.append(node('mark',changed,'changed-part'));inline.append(after);return inline;};
  const row=node('div',undefined,'change-row');
  row.append(side(parts.old),node('span',' ← ','change-arrow'),side(parts.next));
  li.append(row);
 }
 if(x.text!==undefined){const line=node('div');const inline=node('bdi',displayText(x.text),'literal');inline.dir='auto';line.append(inline);li.append(line);}
 if(Array.isArray(x.order)&&x.order.every(Number.isInteger))li.append(node('div',`סדר לפי הטיוטה שממנה התחלתם: ${x.order.map(i=>i+1).join(', ')}`,'small'));
 return li;
}
function coords(section,step,p){
 const w=p.width,h=p.height, dx=step.horizontal==='right', dy=step.vertical==='bottom';
 const size=step.kind==='drawn-mark'?Math.min(116,Math.floor(w*.35)):txKind(step.kind)?18:Math.min(96,Math.floor(w*.32));
 const x=Math.floor(dx?Math.max(24,w-(txKind(step.kind)?Math.max(120,step.text.length*11):size)-22):Math.min(34,w*.12));
 const y=Math.floor(dy?h-Math.min(h*.28,103):Math.min(h*.22,txKind(step.kind)?56:35));
 const grid=node('div',undefined,'coords');section.append(grid);
 const fields={};for(const [key,label,value,min,max] of [['x','מרחק משמאל (נק׳)',x,0,2000],['y','מרחק מלמעלה (נק׳)',y,0,2000],[txKind(step.kind)?'size':'width',txKind(step.kind)?'גודל גופן':'רוחב (נק׳)',size,txKind(step.kind)?9:step.kind==='image'?12:20,txKind(step.kind)?44:step.kind==='image'?360:240]]){
  const l=node('label',label),input=node('input');input.type='number';input.value=value;input.min=min;input.max=max;input.step=key==='x'||key==='y'?'any':'1';l.append(input);grid.append(l);fields[key]=input;
 }
 return fields;
}
function keyboardPlacement(section,step,p,edit){
 const help=node('p','בכלי המיקום: חצים לצעד עדין, Shift עם חץ לצעד גס. אפשר גם להשתמש בכפתורים או בשדות המיקום.','small');help.id=`move-help-${section.dataset.step}`;
 const pad=node('div',undefined,'placement-controls');pad.tabIndex=0;pad.setAttribute('role','group');pad.setAttribute('aria-label','כלי מיקום בעמוד');pad.setAttribute('aria-describedby',help.id);
 const live=node('p','','small');live.setAttribute('role','status');live.setAttribute('aria-atomic','true');
 section.append(help,pad,live);const dims=()=>{
   const width=edit.fields.width.valueAsNumber;
   if(!Number.isFinite(width)||width<12)return null;
   const height=step.kind==='drawn-mark'?Math.max(15,Math.round(width*.35)):edit.dimensions?width*edit.dimensions.h/edit.dimensions.w:null;
   return height===null?null:{width,height};
 };
 function stepBy(axis,sgn,large){
   if(phase||!proposal)return;
   const d=dims();if(!d){live.textContent='בחרו תמונה נתמכת לפני שימוש בכלי המיקום.';return;}
   const edge=step.kind==='drawn-mark'?3:2, cap=(axis==='x'?p.width-d.width:p.height-d.height)-edge;
   if(cap<edge){live.textContent='הפריט גדול מדי ביחס לעמוד. בחרו רוחב קטן יותר.';return;}
   const input=edit.fields[axis],v=input.valueAsNumber,span=axis==='x'?p.width:p.height;
   const change=(large ? .05 : .005)*span,max=Math.floor(cap*1000)/1000;
   const next=Math.min(max,Math.max(edge,(Number.isFinite(v)?v:edge)+sgn*change));
   if(Math.abs(next-v)<.0001)return;
   input.value=String(Math.round(next*1000)/1000);
   const boundary=next===edge||next===max;
   live.textContent=`${boundary?'הגעתם לקצה. ':''}עמוד ${step.page+1}: ${input.value} נקודות ${axis==='x'?'משמאל':'מלמעלה'}.`;
 }
 const directions={ArrowLeft:['x',-1,'שמאלה'],ArrowRight:['x',1,'ימינה'],ArrowUp:['y',-1,'למעלה'],ArrowDown:['y',1,'למטה']};
 for(const [axis,sign,label] of Object.values(directions)){
  const b=node('button',label,'secondary');b.type='button';b.setAttribute('aria-label',`הזז ${label} צעד עדין`);b.onclick=()=>stepBy(axis,sign,false);pad.append(b);
 }
 pad.addEventListener('keydown',e=>{if(e.target!==pad||e.altKey||e.ctrlKey||e.metaKey||!(e.key in directions))return;e.preventDefault();stepBy(...directions[e.key].slice(0,2),e.shiftKey);});
}
function textStyle(section,step,edit){
 const group=node('div',undefined,'coords');section.append(group);
 const add=(key,label,opts)=>{
  const l=node('label',label),select=node('select');for(const [value,title] of opts){const o=node('option',title);o.value=value;select.append(o);}l.append(select);group.append(l);edit[key]=select;
 };
 add('align','יישור לעוגן',[['left','שמאל'],['right','ימין'],['center','מרכז']]);
 add('direction','כיוון טקסט',[['rtl','מימין לשמאל'],['ltr','משמאל לימין'],['auto','לפי הטקסט']]);
 add('color','צבע',[['ink','כחול כהה'],['black','שחור'],['teal','ירוק כהה']]);
 if(step.horizontal==='right'){
  edit.align.value='right';edit.fields.x.value=String(Math.max(4,Math.floor(doc.pages[step.page].width-22)));
 }
 if(!advanced||step.kind!=="add-text")return;
 const box=node('details',undefined,'snap-tool');const summary=node('summary','הצמדה מוצעת לשורה קיימת');
 const note=node('p','מקמו את נקודת העוגן ליד שורה, ברווח מחוץ לטקסט. העורך יחפש קו בסיס אחד שניתן לזהות בבטחה, בלי למלא שדה או לשנות את המסמך.','small');
 const check=node('button','בדיקת הצמדה','secondary'), use=node('button','השתמשו בהצמדה','secondary');check.type=use.type='button';use.hidden=true;
 const status=node('p','','small');status.setAttribute('role','status');const visual=node('figure',undefined,'snap-figure');visual.hidden=true;
 const image=node('img');image.alt='עמוד עם קו מנחה של ההצמדה המוצעת';visual.append(image);
 const actions=node('div',undefined,'actions');actions.append(check,use);box.append(summary,note,actions,status,visual);section.append(box);
 let requestId=0,target=null;
 const clear=()=>{requestId++;target=null;edit.snapGuard=null;use.hidden=true;visual.hidden=true;image.removeAttribute('src');if(urls.has(image)){URL.revokeObjectURL(urls.get(image));urls.delete(image);}};
 section.addEventListener('input',clear);
 check.onclick=async()=>{
  if(phase||!proposal)return;clear();const qid=requestId,version=generation,x=edit.fields.x.valueAsNumber,y=edit.fields.y.valueAsNumber;
  status.textContent='בודק קו בסיס במכשיר…';
  const r=await query('snap',{bytes:doc.bytes,index:step.page,x,y});
  if(qid!==requestId||version!==generation||!section.isConnected)return;
  if(!r.ok){status.textContent=r.reason==='snap'?'לא נמצאה שורה אחת קרובה שאפשר להצמיד אליה בבטחה. אפשר למקם ידנית.':messages[r.reason]??messages.output;return;}
  target=r.target;const p=doc.pages[step.page];
  const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');svg.setAttribute('viewBox',`0 0 ${p.width} ${p.height}`);svg.setAttribute('aria-hidden','true');
  const line=document.createElementNS('http://www.w3.org/2000/svg','line');line.setAttribute('x1','0');line.setAttribute('x2',p.width);line.setAttribute('y1',target.y);line.setAttribute('y2',target.y);svg.append(line);visual.replaceChildren(image,svg);
  const link=URL.createObjectURL(new Blob([r.png],{type:'image/png'}));urls.set(image,link);image.src=link;visual.hidden=false;use.hidden=false;
  status.textContent=`הצעה לקו בסיס: ${Number(target.y.toFixed(1))} נקודות מלמעלה. גודל מוצע: ${Math.round(target.size)} נקודות.`;
 };
 use.onclick=()=>{if(!target||phase||!proposal)return;const picked=target;
  edit.fields.x.value=String(Number(picked.x.toFixed(2)));edit.fields.y.value=String(Number(picked.y.toFixed(2)));edit.fields.size.value=String(Math.round(picked.size));edit.align.value=picked.align;edit.direction.value=picked.direction;
  clear();edit.snapGuard=picked.reference;status.textContent='נתוני ההצמדה הועתקו לשדות. אפשר לשנות אותם לפני בניית התצוגה.';edit.fields.x.focus();
 };
}
function placement(step,i){
 const el=node('fieldset',undefined,'placement');el.dataset.step=String(i);el.append(node('legend',`${i+1}. ${kinds[step.kind]} · עמוד ${step.page+1}`));
 const edit={fields:coords(el,step,doc.pages[step.page])};
 if(step.kind==='image'){
  const label=node('label','תמונה מהמכשיר (PNG או JPEG)');const input=node('input');input.type='file';input.accept='image/png,image/jpeg';label.append(input);el.append(label);edit.image=input;
  const demo=node('button','תמונת דוגמה','secondary');demo.type='button';const name=node('p','', 'small');name.setAttribute('role','status');el.append(demo,name);let media=0;
  async function imageInfo(f,demo=false){
   const id=++media;edit.dimensions=null;if(!demo&&(!f||f.size>imageLimit)){name.textContent=f?messages.image:'';return;}
   try{const bytes=demo?bin(icon):new Uint8Array(await f.arrayBuffer());if(id!==media||!el.isConnected)return;
    const v=await query('image-info',{bytes},5000);if(id!==media||!el.isConnected)return;
    if(v.ok){edit.dimensions={w:v.w,h:v.h};name.textContent=demo?'נבחרה תמונה סינתטית.':'נבחרה תמונה מהמכשיר.';}
    else name.textContent=messages[v.reason]??messages.image;
   }catch{name.textContent=messages.image;}
  }
  demo.onclick=()=>{edit.demo=true;input.value='';imageInfo(null,true);};input.onchange=()=>{edit.demo=false;imageInfo(input.files[0]);};
 }else if(step.kind==='drawn-mark'){
  const hint=node('p','ציירו חתימה משלכם בלבד. זו חתימה מצוירת, לא חתימה דיגיטלית. במקלדת: רווח מוריד או מרים את העט, חיצים להזזה, Escape לסיום קו.','small');hint.id=`pad-hint-${i}`;
  const canvas=node('canvas',undefined,'pad');canvas.width=400;canvas.height=140;canvas.tabIndex=0;canvas.setAttribute('role','img');canvas.setAttribute('aria-label','משטח לציור החתימה');canvas.setAttribute('aria-describedby',hint.id);
  const status=node('p','','small');status.setAttribute('role','status');const actions=node('div',undefined,'actions');el.append(hint,canvas,status,actions);edit.pad=setupPad(canvas,status,()=>{});
  for(const [label,f] of [['בטל קו',edit.pad.undo],['נקה ציור',edit.pad.clear]]){const b=node('button',label,'secondary');b.type='button';b.onclick=f;actions.append(b);}
 }
 if(!txKind(step.kind))keyboardPlacement(el,step,doc.pages[step.page],edit);else textStyle(el,step,edit);
 $('placements').append(el);return edit;
}
async function setPlan(steps,origin="interpret"){
 if(!doc||phase||!ready)return;
 if(steps.some(s=>!allowedKind(s.kind))){clarify('הפעולה הזו אינה זמינה בתצוגת הליבה.',true);return;}
 cleanProposal();$('clarification').hidden=true;
 const stamp=generation;phase='resolve';statusUI();notice('בודק לאיזה יעד ההוראה מתייחסת…');
 const r=await query('resolve',{bytes:doc.bytes,steps});phase=null;statusUI();if(stamp!==generation)return;
 if(!r.ok){const msg=`${Number.isInteger(r.count)?`נמצאו ${r.count} מופעים. `:''}${messages[r.reason]??messages.output}`;
  if(origin==='word-edit'){notice(msg,true);return;}clarify(msg);return;}
 proposal={stamp,steps:r.steps,fields:[],origin};$('plan-list').replaceChildren(...r.steps.map(changeLine));
 for(const [i,s] of r.steps.entries())if(overlay.has(s.kind)&&origin!=='word-edit')proposal.fields[i]=placement(s,i);
 $('merge-box').hidden=!r.steps.some(s=>s.kind==='merge');$('prepare').disabled=false;$('discard').disabled=false;
 if(origin==='word-edit'){ // click-a-word flow: no card, prepare() shows the changed document + short approve bar
  $('proposal').hidden=true;statusUI();notice('מכין את השינוי…');return;
 }
 $('proposal-actions').hidden=false;$('proposal').hidden=false;$('placements').hidden=false;statusUI();
 notice('נמצאה תוכנית לבדיקה. ה־PDF עדיין לא השתנה.');$('proposal-title').focus();
}
function range(s){if(!/^\s*\d{1,2}(?:\s*[-–]\s*\d{1,2})?(?:\s*,\s*\d{1,2}(?:\s*[-–]\s*\d{1,2})?)*\s*$/u.test(s))return null;const rows=[];for(const item of s.split(',')){const [a,b=a]=item.trim().split(/\s*[-–]\s*/u).map(Number);if(a<1||b<a||b>doc.pages.length)return null;for(let j=a;j<=b;j++)rows.push(j-1);}return new Set(rows).size===rows.length?rows:null;}
function toggleManual(){
 const k=$('kind').value;
 $('manual-rotate').hidden=k!=='rotate';$('manual-stamp').hidden=k!=='stamp';
 $('manual-text').hidden=k!=='replace';$('manual-new').hidden=k!=='add-text';$('manual-where').hidden=!overlay.has(k);$('manual-order').hidden=k!=='reorder'&&k!=='split';$('manual-page-row').hidden=['merge','reorder','split'].includes(k);
 $('range-label').textContent=k==='split'?'עמודים לחילוץ, למשל 2–3 או 1, 3':'סדר מלא של כל העמודים, למשל 2, 1';
}
async function mergePick(){
 if(!proposal||phase||!ready)return;
 const stamp=proposal, selected=[...$('merge-files').files];mergeFiles=[];
 if(!selected.length||selected.length>2||selected.some(f=>f.size>mb)){$('merge-state').textContent='בחרו קובץ אחד או שניים, עד 32 MB לכל קובץ.';return;}
 phase='merge-check';statusUI();$('merge-state').textContent='בודק כל קובץ נוסף בנפרד…';
 try{let arr=[];for(const [i,f] of selected.entries()){
  const bytes=new Uint8Array(await f.arrayBuffer());const r=await query('inspect',{bytes});
  if(!r.ok){$('merge-state').textContent=`מקור ${i+2}: ${messages[r.reason]??messages.output} אין מיזוג חלקי.`;return;}arr.push({bytes,name:f.name,count:r.pages.length});
 }if(proposal!==stamp)return;mergeFiles=arr;
 const out=$('merge-state');out.replaceChildren(node('span',`מקור 1: ${doc.pages.length} עמודים. `));arr.forEach((f,i)=>out.append(node('span',`מקור ${i+2}: `),node('bdi',f.name),node('span',` (${f.count} עמודים). `)));
 }catch{$('merge-state').textContent=messages.unreadable;}finally{phase=null;statusUI();}
}
async function prepare(){
 const request=proposal,quick=request?.origin==='word-edit';if(!request||phase||!ready||request.stamp!==generation)return;
 phase='edit';statusUI();$('prepare').disabled=true;$('discard').disabled=true;
 notice('בודק את כל הפעולות יחד. אם אחת נכשלת, הטיוטה לא משתנה.');
 try{
  const steps=[];for(const [i,s] of request.steps.entries()){
   const step={...s}, data=request.fields[i];
   if(data){for(const [k,input] of Object.entries(data.fields)){if(!input.value||!input.validity.valid)throw new Error('placement');step[k]=input.valueAsNumber;}
    if(step.kind==='image'){const f=data.image.files[0];if(!data.demo&&(!f||f.size>imageLimit))throw new Error('image');step.bytes=data.demo?bin(icon):new Uint8Array(await f.arrayBuffer());}
    if(txKind(step.kind)){step.align=data.align.value;step.color=data.color.value;step.direction=data.direction.value;step.snapGuard=data.snapGuard;}
    if(step.kind==='drawn-mark'){step.strokes=data.pad.get();step.height=Math.max(15,Math.round(step.width*.35));if(!step.strokes.length)throw new Error('mark');}
   }
   if(step.kind==='merge'){
    if(!mergeFiles.length)throw new Error('merge-input');const r=$('merge-range').value.trim();
    if(r){if(!/^\d{1,2}:\d{1,2}(?:\s*,\s*\d{1,2}:\d{1,2})*$/u.test(r))throw new Error('page-plan');step.selected=r.split(',').map(t=>{const [a,b]=t.trim().split(':').map(Number);return {doc:a-1,page:b-1};});}
   }steps.push(step);
  }
  if(proposal!==request||phase!=='edit')return;
  const r=await query('edit',{bytes:doc.bytes,steps,extra:mergeFiles.map(x=>x.bytes)},22000);
  if(proposal!==request||request.stamp!==generation)return;
  if(!r.ok){const at=steps[r.index]?.page;if(quick)cleanProposal();notice(`${Number.isInteger(at)?`לא ניתן היה להשלים פעולה בעמוד ${at+1}. `:''}לא בוצעו שינויים. ${messages[r.reason]??messages.output}`,true);return;}
  const uid=++serial;
  const ids=r.order.map((n,i)=>Number.isInteger(n)?doc.ids[n]:typeof n==='object'?{key:`${uid}:new:${i}`,name:n.kind==='blank'?'עמוד ריק חדש':`עותק של ${doc.ids[n.origin].name}`}:{key:`${uid}:${n}`,name:`מקור ${Number(n.slice(1).split(':')[0])+1} · עמוד ${Number(n.split(':')[1])+1}`});
  pending={name:doc.name,stateId:uid,bytes:r.output,signatureRemoved:!!r.signatureRemoved,pages:r.pages,ids,journal:[...doc.journal,r.changes],stamp:request.stamp,origin:request.origin,review:request.origin==='search-plan'?new Set(steps.map(s=>doc.ids[s.page].key)):new Set(),shown:new Set(),
   flattened:new Set([...(doc.flattened??[]),...(r.flattened??[]).map(i=>ids[i]?.key).filter(Boolean)])};
  $('proposal-actions').hidden=true;$('placements').hidden=true;$('merge-box').hidden=true;$('comparison').hidden=false;
  const select=$('compare-page');select.replaceChildren();
  const omitted=doc.ids.filter(x=>!ids.some(y=>y.key===x.key));
  for(const [i,x] of [...ids,...omitted].entries()){
   const a=node('option',i<ids.length?`עמוד ${i+1} בתוצאה · ${x.name}`:`הושמט: ${x.name}`);a.value=x.key;select.append(a);
  }
  select.value=(steps.some(s=>s.kind==='omit')&&omitted.length?omitted[0]:ids[r.focus]).key;
  if(quick){
   // Show the document after the change right away, with a short sticky
   // approve/cancel bar. compare() still runs (hidden) so approval is only
   // enabled once both pages rendered from the checked copy.
   $('proposal').hidden=true;$('comparison').hidden=true;
   if(Number.isInteger(r.focus)&&r.focus!==selection){selection=r.focus;
    q('#page-list button').forEach((k,j)=>{if(j===selection)k.setAttribute('aria-current','true');else k.removeAttribute('aria-current');});$('manual-page').value=selection;}
   picture('paper',r.png,'המסמך אחרי השינוי, לפני אישור');
   if(wordTarget&&wordTarget.page===selection)markSelection(wordTarget.mode==='line'?wordTarget.lineBox:wordTarget.box);
   $('view-status').textContent=`עמוד ${selection+1} · אחרי השינוי, לפני אישור`;
   await compare(select.value,r.png,r.focus);
   if(proposal!==request||!pending)return;
   if($('commit').disabled){cleanProposal();showPage();return;} // compare() left the error notice
   showApproveBar(request);
   notice('כך נראה המסמך אחרי השינוי. אשרו או בטלו בסרגל למטה.');
   $('approve-commit').focus({preventScroll:true});
   return;
  }
  $('comparison-title').focus();await compare(select.value,r.png,r.focus);
 }catch(e){if(quick)cleanProposal();notice(`לא בוצעו שינויים. ${messages[e.message]??messages.output}`,true);}
 finally{phase=null;$('discard').disabled=false;statusUI();}
}
async function compare(key,firstPng=null,focus=-1){
 if(!pending||pending.stamp!==generation)return;
 const epoch=++comparisonEpoch, old=doc, candidate=pending;
 const before=old.ids.findIndex(i=>i.key===key),after=candidate.ids.findIndex(i=>i.key===key);
 for(const id of ['before','after'])picture(id,null);
 $('before-empty').hidden=before>=0;$('after-empty').hidden=after>=0;$('commit').disabled=true;
 $('before-caption').textContent=before<0?'לפני השינוי':`לפני · עמוד ${before+1}`;
 $('after-caption').textContent=after<0?'אחרי השינוי':`אחרי · עמוד ${after+1}`;
 $('compare-summary').textContent='טוען את העמוד מתוך העותק שנבדק…';
 const sides=await Promise.all([before<0?null:query('page',{bytes:old.bytes,index:before}),after<0?null:after===focus&&firstPng?{ok:true,png:firstPng}:query('page',{bytes:candidate.bytes,index:after})]);
 if(epoch!==comparisonEpoch||pending!==candidate||generation!==candidate.stamp)return;
 if(sides.some(r=>r&&!r.ok)){notice('לא ניתן להציג את ההשוואה. האישור חסום.',true);$('compare-summary').textContent='לא ניתן להציג את ההשוואה.';return;}
 for(const [i,id] of ['before','after'].entries())if(sides[i])picture(id,sides[i].png,`${i?'אחרי':'לפני'} · תצוגה חזותית של עמוד ${(i?after:before)+1}`);
 $('compare-summary').textContent=after<0?`עמוד ${before+1} הושמט מהעותק בלבד.`:before<0?`עמוד ${after+1} נוסף לעותק.`:`עמוד ${before+1} לפני השינוי, עמוד ${after+1} בטיוטה החדשה.`;
 candidate.shown.add(key);const remaining=[...candidate.review].filter(x=>!candidate.shown.has(x)).length;
 $('commit').disabled=remaining>0;
 if(remaining){$('compare-summary').textContent+=` עברו להשוואה של ${remaining===1?'העמוד הנוסף':`${remaining} העמודים הנוספים`} לפני אישור.`;notice('לפני האישור צריך להציג כל עמוד שנבחר להחלפה.');}
 else notice('התוצאה עברה בדיקה מקומית. אשרו רק אחרי השוואת העמודים.');
}
function historyBytes(rows){return [...new Set(rows.map(x=>x.bytes))].reduce((n,b)=>n+b.byteLength,0);}
function activity(candidate){
 const batch=candidate.journal.at(-1),first=batch[0];
 if(batch.length!==1)return 'הוראה עם כמה פעולות';
 return `${kinds[first.kind]??'שינוי'}${Number.isInteger(first.id)?` בעמוד ${first.id+1}`:''}`;
}
function showApproveBar(request){
 const step=request.steps[0];let summary='';const clip=t=>t.length>28?t.slice(0,28)+'…':t;
 if(step?.delete){summary=`נמחק: ${clip(displayText(step.old))}`;}
 else if(step?.old!==undefined){const rawNext=step.replacement??step.next;
  const parts=diffParts(displayText(step.old,rawNext),displayText(rawNext));
  summary=`${clip(parts.old[1]||displayText(step.old,rawNext))} ← ${clip(parts.next[1]||displayText(rawNext))}`;
 }else summary=kinds[step?.kind]??'שינוי';
 $('approve-summary').textContent=summary;$('approve-summary').title=summary;
 $('approve-bar').hidden=false;$('approve-commit').disabled=$('commit').disabled;
 document.body.classList.add('approving');
}
function commit(){
 if(!pending||$('commit').disabled||pending.stamp!==generation||phase)return;
 if(historyBytes([base,doc,pending])>HISTORY_BYTES){notice('הפעולה גדולה מכדי לאפשר ביטול, ולכן לא בוצעה.',true);return;}
 lastDownload=null;const candidate=pending,branch=forward.length>0,quick=candidate.origin==='word-edit';
 back.push({snapshot:doc,action:activity(candidate),key:doc.ids[selection]?.key});forward=[];
 while(back.length>HISTORY_STEPS||historyBytes([base,candidate,...back.map(x=>x.snapshot)])>HISTORY_BYTES){back.shift();historyLimit=true;}
 doc=candidate;generation++;showSource=false;cleanProposal();refresh();showPage();
 notice((quick?`השינוי אושר. אפשר להוריד את העותק מהסרגל למעלה, או לבטל.${branch?' פעולה חדשה בוצעה; אי אפשר עוד לחדש את מה שבוטל.':''}`
  :`השינוי אושר. אפשר לבטל אותו או להוריד עותק שנבדק.${branch?' פעולה חדשה בוצעה; אי אפשר עוד לחדש את מה שבוטל.':''}`)
  +(candidate.signatureRemoved?' החתימה הדיגיטלית הוסרה מהעותק הערוך.':''));
 if(quick)$('display-title').focus({preventScroll:true});else $('download').focus();
}
function history(which){
 const from=which==='undo'?back:forward,to=which==='undo'?forward:back;
 if(!from.length||phase)return;const change=from.pop();
 to.push({snapshot:doc,action:change.action,key:doc.ids[selection]?.key});
 lastDownload=null;doc=change.snapshot;const i=doc.ids.findIndex(id=>id.key===change.key);if(i>=0)selection=i;
 generation++;cleanProposal();showSource=false;refresh();showPage();
 notice(`${which==='undo'?'בוטל':'הוחזר'}: ${change.action}.${dirtyDownloaded?' העותק שכבר הורד לא השתנה.':''}`);
 if($(which).disabled)$(which==='undo'?'redo':'undo').focus();
}
$('history-clear').onclick=()=>{
 if($('history-clear').disabled)return;
 confirmAction('ניקוי ההיסטוריה לא ישנה את העותק הנוכחי, אבל לא תוכלו לבטל אותו.',()=>{back=[];forward=[];historyLimit=true;statusUI();notice('היסטוריית הביטול נוקתה. העותק הנוכחי לא השתנה.');$('close').focus();});
};
function confirmAction(text,fn){const dialog=$('confirm');$('confirm-body').textContent=text;dialog.returnValue='cancel';dialog.addEventListener('close',()=>{if(dialog.returnValue==='ok')fn();},{once:true});dialog.showModal();}
function safeName(text){
 const tail=text.normalize('NFC').split(/[\\/]/u).at(-1);
 let name=tail.replace(/[\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069<>:"|?*]/gu,' ').replace(/\s+/gu,' ').trim().replace(/(?:\.pdf)+$/iu,'').replace(/^[. ]+|[. ]+$/gu,'').slice(0,180).trim()||'מסמך ערוך';
 if(/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(name))name=`מסמך ${name}`.slice(0,180);
 return name;
}
function currentDownloadName(){
 // Default: exactly the uploaded file's name, Hebrew and spaces included.
 if(!downloadNameManual&&doc?.name)return /\.pdf$/iu.test(doc.name)?doc.name:`${doc.name}.pdf`;
 return `${$('download-name').value}.pdf`;
}
function approvedFilename(){
 if(!downloadNameManual&&doc?.name)return currentDownloadName();
 const raw=$('download-name').value,name=safeName(raw);
 if(raw!==name){$('download-name').value=name;notice(`שם העותק עודכן ל־${name}.pdf. בדקו אותו לפני הפעולה.`);$('download-name').focus();return null;}
 return `${name}.pdf`;
}
function directPage(kind,turn){
 if(!doc||phase||showSource)return;const page=selection,order=doc.pages.map((_,i)=>i);
 if(kind==='rotate'){setPlan([{kind,page,turn}],turn===90?'page-cw':'page-ccw');return;}
 if(kind==='omit'){if(order.length>1)setPlan([{kind,page,order:order.filter(i=>i!==page)}],'page-omit');return;}
 const next=page+turn;if(next<0||next>=order.length)return;
 [order[next],order[page]]=[order[page],order[next]];setPlan([{kind:'reorder',page,order}],turn<0?'page-up':'page-down');
}
$('choose').onclick=()=>$('file').click();$('demo').onclick=()=>openFile(new File([bin(sample)],'מסמך לדוגמה.pdf',{type:'application/pdf'}));
$('file').onchange=()=>{const f=$('file').files[0];$('file').value='';openFile(f);};
$('opening').addEventListener('dragover',e=>e.preventDefault());$('opening').addEventListener('drop',e=>{e.preventDefault();if(e.dataTransfer.files.length!==1){notice('בחרו קובץ אחד בכל פעם.',true);return;}openFile(e.dataTransfer.files[0]);});
$('restart').onclick=boot;$('cancel').onclick=()=>{stop('cancelled');$('restart').focus();};
$('close').onclick=()=>{if(!doc||phase)return;const close=()=>{clearDoc();notice('המסמך נסגר והטיוטה נמחקה מהלשונית.');$('choose').focus();};if(doc.journal.length||proposal)confirmAction('סגירה מסירה את העותק מהלשונית. טיוטה ששמרתם במכשיר תישאר עד למחיקה או פקיעת תוקף.',close);else close();};
$('reset').onclick=()=>{if(!doc||doc===base||phase)return;confirmAction('חזרה למקור תסיר את טיוטת העבודה ואת צעדי הביטול והחזרה.',()=>{doc=base;back=[];forward=[];historyLimit=false;generation++;showSource=false;cleanProposal();refresh();showPage();notice('גרסת העבודה חזרה למקור. קבצים שכבר הורדו לא השתנו.');$('doc-title').focus();});};
for(const key of ['instruct','display','pages'])$('nav-'+key).onclick=()=>mobile(key);
$('source-toggle').onclick=()=>{showSource=!showSource;showPage();};
function goToPage(i){
 if(!doc||i<0||i>=doc.pages.length||i===selection)return;
 if(sigPlacing){sigPlacing.page=i;}
 selection=i;showSource=false;searchHighlight=null;
 q('#page-list button').forEach((k,j)=>{if(j===selection)k.setAttribute('aria-current','true');else k.removeAttribute('aria-current');});
 $('manual-page').value=selection;
 showPage().then(()=>{if(sigPlacing)sigPlaceRender();});
}
$('page-prev').onclick=()=>goToPage(selection-1);
$('page-next').onclick=()=>goToPage(selection+1);
$('page-side-prev').onclick=()=>goToPage(selection-1);
$('page-side-next').onclick=()=>goToPage(selection+1);
const levels=[50,75,100,125,150,200,300];
const paperCanvas=document.querySelector('.paper-canvas');
let baseFraction=null;
function baseWidthPx(){
  const inner=$('paper-inner'),cw=paperCanvas.clientWidth;
  if(zoom===100&&!inner.style.width&&cw)baseFraction=inner.offsetWidth/cw;
  if(baseFraction&&cw)return baseFraction*cw;
  return inner.offsetWidth*100/Math.max(zoom,1);
}
function applyZoom(next,anchorX,anchorY){
  const inner=$('paper-inner');
  const before=inner.getBoundingClientRect();
  const fx=anchorX!=null&&before.width?(anchorX-before.left)/before.width:null;
  const fy=anchorY!=null&&before.height?(anchorY-before.top)/before.height:null;
  const base=baseWidthPx();
  zoom=Math.min(400,Math.max(40,next));
  if(Math.abs(zoom-100)<0.5){zoom=100;inner.style.width='';inner.className='zoom100';}
  else{inner.className='';inner.style.width=`${base*zoom/100}px`;}
  $('zoom-value').textContent=`${Math.round(zoom)}%`;
  if(fx!=null){
    // Keep the page point under the pinch centre / cursor stationary.
    // scrollLeft sign differs in RTL, so correct by measured error.
    for(let i=0;i<2;i++){
      const r=inner.getBoundingClientRect();
      const dx=(r.left+fx*r.width)-anchorX,dy=(r.top+fy*r.height)-anchorY;
      if(Math.abs(dx)<0.5&&Math.abs(dy)<0.5)break;
      paperCanvas.scrollLeft+=i? -dx:dx;
      paperCanvas.scrollTop+=dy;
    }
  }
}
function changeZoom(delta){
  const next=delta>0?levels.find(l=>l>zoom+0.5)??400
    :[...levels].reverse().find(l=>l<zoom-0.5)??40;
  const c=paperCanvas.getBoundingClientRect();
  applyZoom(next,c.left+c.width/2,c.top+c.height/2);
}
paperCanvas.addEventListener('wheel',e=>{if(!e.ctrlKey&&!e.metaKey)return;e.preventDefault();applyZoom(zoom*(e.deltaY<0?1.12:1/1.12),e.clientX,e.clientY);},{passive:false});
$('zoom-in').onclick=()=>changeZoom(1);$('zoom-out').onclick=()=>changeZoom(-1);
// Pinch zoom + one-finger pan on the page (Samsung fix 2026-12-31).
// touch-action:none (editor.css) delivers every touch as pointer events;
// without a handler here pinch did nothing at all. Signature/manual-frame
// drags keep owning the pointer in their modes; a plain tap still clicks
// a word, and any pan/pinch suppresses the click that follows it.
(function pinchPan(){
  const pointers=new Map();
  let pinch=null,pan=null,gestured=false,vel=null,momentum=0;
  const stopMomentum=()=>{if(momentum)cancelAnimationFrame(momentum);momentum=0;};
  paperCanvas.addEventListener('pointerdown',e=>{
    if(e.pointerType==='mouse')return;
    if(sigPlacing||sigManual||scanManual)return;
    stopMomentum();
    pointers.set(e.pointerId,{x:e.clientX,y:e.clientY});
    if(pointers.size===2){
      const [a,b]=[...pointers.values()];
      pinch={dist:Math.hypot(a.x-b.x,a.y-b.y)||1,zoom};
      pan=null;gestured=true;
    }else if(pointers.size===1){
      pan={x:e.clientX,y:e.clientY,moved:false,t:performance.now()};
      vel=null;
    }
  });
  paperCanvas.addEventListener('pointermove',e=>{
    if(e.pointerType==='mouse'||!pointers.has(e.pointerId))return;
    pointers.set(e.pointerId,{x:e.clientX,y:e.clientY});
    if(pinch&&pointers.size>=2){
      const [a,b]=[...pointers.values()];
      const dist=Math.hypot(a.x-b.x,a.y-b.y)||1;
      applyZoom(pinch.zoom*dist/pinch.dist,(a.x+b.x)/2,(a.y+b.y)/2);
      e.preventDefault();return;
    }
    if(pan&&pointers.size===1){
      const dx=e.clientX-pan.x,dy=e.clientY-pan.y;
      if(!pan.moved&&Math.hypot(dx,dy)<7)return;
      pan.moved=true;gestured=true;
      const now=performance.now(),dt=Math.max(now-pan.t,1);
      vel={x:dx/dt,y:dy/dt};
      // Content follows the finger. scrollLeft is negative-going in RTL
      // Chrome, hence the sign flip check by measured movement.
      paperCanvas.scrollLeft-=dx;
      paperCanvas.scrollTop-=dy;
      pan.x=e.clientX;pan.y=e.clientY;pan.t=now;
      e.preventDefault();
    }
  },{passive:false});
  const finish=e=>{
    if(e.pointerType==='mouse')return;
    const wasPinch=!!pinch;
    pointers.delete(e.pointerId);
    if(pointers.size<2)pinch=null;
    if(pointers.size===1){ // pinch -> one finger left: restart pan there
      const [p]=[...pointers.values()];
      pan={x:p.x,y:p.y,moved:true,t:performance.now()};vel=null;
    }
    if(!pointers.size){
      if(gestured)suppressClickUntil=Date.now()+450;
      gestured=false;
      if(pan?.moved&&vel&&(Math.abs(vel.x)>0.25||Math.abs(vel.y)>0.25)){
        let vx=vel.x*16,vy=vel.y*16;
        const step=()=>{
          vx*=0.94;vy*=0.94;
          paperCanvas.scrollLeft-=vx;
          paperCanvas.scrollTop-=vy;
          momentum=(Math.abs(vx)>0.4||Math.abs(vy)>0.4)?requestAnimationFrame(step):0;
        };
        momentum=requestAnimationFrame(step);
      }
      pan=null;vel=null;
    }
    if(wasPinch)e.preventDefault();
  };
  paperCanvas.addEventListener('pointerup',finish);
  paperCanvas.addEventListener('pointercancel',finish);
})();
for(const b of q('[data-example]'))b.onclick=()=>{$('instruction').value=b.dataset.example;cleanProposal();$('instruction').focus();};
function changedInput(){
 const had=!!proposal;
 if(had)cleanProposal();
 if(phase==='resolve'){generation++;notice('הקלט השתנה. בדקו את ההוראה מחדש.');}
 else if(had)notice('הקלט השתנה. ההצעה הקודמת בוטלה ולא ניתן לאשר אותה.');
}
$('instruction').addEventListener('input',changedInput);
$('manual-form').addEventListener('input',changedInput);
for(const mode of ['both','before','after'])$('compare-'+mode).onclick=()=>compareMode(mode);
$('instruction-form').onsubmit=e=>{
 e.preventDefault();if(!doc||phase)return;
 const result=interpret($('instruction').value,doc.pages.length);
 if(!result.ok){cleanProposal();clarify(result.question,result.kind==='unsupported');return;}setPlan(result.steps);
};
$('kind').onchange=toggleManual;$('manual-form').onsubmit=e=>{
 e.preventDefault();if(!doc||phase)return;
 const kind=$('kind').value,page=Number($('manual-page').value),step={kind,page};
 if(kind==='replace'){step.old=$('old').value;step.replacement=$('replacement').value;if(!step.old||!step.replacement){clarify('מלאו את השורה הישנה ואת הטקסט החלופי.');return;}}
 if(kind==='add-text'){step.text=$('new-text').value;if(!step.text){clarify('כתבו את הטקסט שתרצו להוסיף.');return;}}
 if(overlay.has(kind)){const side=$('manual-anchor').value;step.horizontal=side.endsWith('r')?'right':'left';step.vertical=side.startsWith('b')?'bottom':'top';}
 if(kind==='reorder'||kind==='split'){step.order=range($('manual-range').value);if(!step.order||(kind==='reorder'&&(step.order.length!==doc.pages.length||step.order.every((p,i)=>p===i)))){clarify('כתבו סדר או טווח חוקי עם שינוי ממשי.');return;}step.page=step.order[0];}
 if(kind==='stamp'){step.stamp=$('stamp-kind').value;step.date=$('stamp-date').value;step.text=stampText(step.stamp,step.date);if(!step.text){clarify('בחרו נוסח ותאריך תקין לחותמת המשרדית.');return;}}
 if(kind==='rotate')step.turn=Number($('manual-turn').value);
 if(kind==='omit'){if(doc.pages.length===1){clarify('אי אפשר להשמיט את כל העמודים.');return;}step.order=doc.pages.map((_,i)=>i).filter(i=>i!==page);}
 if(kind==='merge')step.page=null;
 setPlan([step],"manual-plan");
};
$('search-form').onsubmit=e=>{e.preventDefault();findInDoc('exact');};
$('search-query').addEventListener('input',()=>{if(proposal?.origin==='search-plan'||phase==='resolve')changedInput();resetSearch();});
$('search-unpointed').onclick=()=>findInDoc('unpointed');$('search-partial').onclick=()=>findInDoc('partial');
$('search-next').onclick=()=>navSearch((searchState?.current??-1)+1);$('search-prev').onclick=()=>navSearch((searchState?.current??0)-1);
$('search-edit').onsubmit=e=>{e.preventDefault();const s=searchState,replacement=$('search-replacement').value;
 if(!s||s.stamp!==generation||!replacement||!s.selected.size||phase)return;
 setPlan([...s.selected].map(i=>s.matches[i]).map(row=>({kind:'replace',page:row.page,old:row.text,replacement})),'search-plan');
};
$('search-replacement').addEventListener('input',changedInput);
$('revise').onclick=()=>{$('clarification').hidden=true;$('instruction').focus();};
$('merge-files').onchange=mergePick;
$('prepare').onclick=prepare;$('discard').onclick=()=>{if(phase)return;const origin=proposal?.origin;cleanProposal();notice('ההצעה בוטלה. הטיוטה הקודמת לא השתנתה.');const trigger=origin?$(origin):null;if(trigger&&!trigger.disabled&&trigger.getClientRects().length)trigger.focus();else $('display-title').focus();};
$('compare-page').onchange=e=>compare(e.target.value);
$('tune').onclick=()=>{pending=null;comparisonEpoch++;$('commit').disabled=true;$('comparison').hidden=true;$('placements').hidden=false;$('proposal-actions').hidden=false;$('merge-box').hidden=!proposal?.steps.some(s=>s.kind==='merge');picture('before',null);picture('after',null);notice('חזרתם להצעה. יש ליצור תצוגה מעודכנת ולאשר מחדש.');$('proposal-title').focus();};
$('commit').onclick=commit;
$('approve-commit').onclick=()=>commit();
$('approve-cancel').onclick=()=>{if(phase)return;cleanProposal();showPage();notice('השינוי בוטל. המסמך לא השתנה.');$('display-title').focus({preventScroll:true});};$('undo').onclick=()=>history('undo');$('redo').onclick=()=>history('redo');
$('page-up').onclick=()=>directPage('reorder',-1);$('page-down').onclick=()=>directPage('reorder',1);
$('page-omit').onclick=()=>directPage('omit');$('page-cw').onclick=()=>directPage('rotate',90);$('page-ccw').onclick=()=>directPage('rotate',-90);
$('download').onclick=()=>{
 if(!doc||!doc.journal.length||proposal||phase)return;
 const name=approvedFilename();if(!name)return;
 try{const u=URL.createObjectURL(new Blob([doc.bytes],{type:'application/pdf'}));const a=node('a');a.href=u;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(u),3000);dirtyDownloaded=true;lastDownload={doc,name,confirmed:false};statusUI();notice('בקשת ההורדה הועברה לדפדפן. בדקו את תיקיית ההורדות או ההודעה שלו.');}catch{notice('ההורדה לא החלה. הטיוטה נשארה פתוחה ואפשר לנסות שוב.',true);}
};
$('download-name').addEventListener('input',()=>{downloadNameManual=true;lastDownload=null;statusUI();});
$('share-confirm').onclick=()=>{if(lastDownload?.doc===doc&&lastDownload.name===currentDownloadName()&&!phase&&!proposal){lastDownload.confirmed=true;statusUI();$('share').focus();}};
$('share').onclick=async()=>{
 if(!advanced||!doc||!doc.journal.length||proposal||phase||!supportsShare||$('share').disabled)return;
 const name=approvedFilename();if(!name)return;
 const file=new File([doc.bytes],name,{type:'application/pdf'}), data={files:[file]};
 try{if(!navigator.canShare(data)){notice('הדפדפן לא יכול לפתוח שיתוף לקובץ הזה. אפשר להוריד את העותק.',true);return;}
  // The user chooses the app and recipient in the device dialog. The editor
  // neither sends data itself nor claims that a recipient received it.
  await navigator.share(data);notice('העותק הועבר לתפריט השיתוף של המכשיר. העורך לא בחר יעד.');
 }catch(e){notice(e.name==='AbortError'?'השיתוף בוטל. העותק עדיין זמין להורדה.':'לא ניתן לשתף דרך הדפדפן. העותק עדיין זמין להורדה.',e.name!=='AbortError');}
};
window.addEventListener('beforeunload',e=>{if(doc?.journal.length||proposal){e.preventDefault();e.returnValue='';}});
window.addEventListener('pagehide',()=>{try{wipeHeld();for(const id of ['instruction','old','replacement','new-text','download-name'])$(id).value='';for(const url of urls.values())URL.revokeObjectURL(url);urls.clear();worker?.terminate();}catch{}});
toggleManual();boot();

if(advanced)refreshDeviceDraft();

// ---- Click a word in the document to edit it ----
let wordTarget=null;
for(const f of FONTS){const o=node('option',f.label);o.value=f.id;$('word-font').append(o);}
function logicalWordAndLine(hit){
  // Match the visual word against logical lines; never guess.
  const rev=[...hit.word].reverse().join('');
  const candidates=[...new Set([hit.word,rev])];
  for(const line of hit.logical??[]){
    for(const w of candidates){
      const parts=line.split(w);
      if(parts.length===2&&w.trim())return {word:w,line};
    }
  }
  return null;
}
let hoverBox=null;
function markSelection(box,kind='selected'){
 const el=$('paper-highlight');el.replaceChildren();el.setAttribute('hidden','');
 hoverBox=kind==='hover'?box:null;
 if(!doc||!box)return;
 const p=doc.pages[selection];
 el.setAttribute('viewBox',`0 0 ${p.width} ${p.height}`);
 const marker=document.createElementNS('http://www.w3.org/2000/svg','rect');
 if(kind==='hover')marker.setAttribute('class','hover');
 const pad=2;
 for(const [k,v] of Object.entries({x:Math.max(0,box[0]-pad),y:Math.max(0,box[1]-pad),width:box[2]-box[0]+pad*2,height:box[3]-box[1]+pad*2,rx:2}))marker.setAttribute(k,v);
 el.append(marker);el.removeAttribute('hidden');
}
function wordMode(mode){
 if(!wordTarget)return;
 wordTarget.mode=mode;
 if(mode==='scan'){
  $('word-title').textContent='כתיבה מחדש על סריקה';
  $('word-text-label').textContent='הטקסט החדש';
  $('word-delete-btn').textContent='מחיקת האזור';
  $('word-text').value='';
  $('word-line-btn').hidden=true;$('word-word-btn').hidden=true;
  markSelection(wordTarget.box);
  $('word-text').focus();return;
 }
 const line=mode==='line';
 const noun=line?'שורה':wordTarget.isDate?(wordTarget.dateKind==='time'?'שעה':'תאריך'):'מילה';
 $('word-title').textContent=`שינוי ${noun}`;
 $('word-text-label').textContent=line?'השורה החדשה':wordTarget.isDate?'התאריך החדש':'המילה החדשה';
 $('word-delete-btn').textContent=line?'מחיקת השורה':`מחיקת ה${noun}`;
 $('word-text').value=line?wordTarget.line:wordTarget.word;
 $('word-line-btn').hidden=line;$('word-word-btn').hidden=!line;
 markSelection(line?wordTarget.lineBox:wordTarget.box);
 $('word-text').focus();$('word-text').select();
}
async function openWordEdit(hit,mode='word'){
  if(proposal){notice('אשרו או בטלו את השינוי הנוכחי קודם.');return;}
  // The worker returns the logical word/line from the glyph geometry
  // itself (dates included), so a readable click always opens editing.
  const matched=hit.logicalWord?{word:hit.logicalWord,line:hit.logicalLine??hit.logicalWord}
    :logicalWordAndLine(hit)??{word:displayText(hit.word),line:displayText(hit.line)};
  wordTarget={...matched,page:selection,size:hit.size,baseline:hit.baseline,box:hit.box,lineBox:hit.lineBox,mode,fontName:hit.fontName??'',bold:!!hit.bold,isDate:!!hit.isDate,dateKind:hit.dateKind??null,rtlLine:hit.rtlLine};
  $('word-line').textContent=`בשורה: ${displayText(matched.line)}`;
  $('word-font').value='original';
  $('word-size').value='';
  $('word-size').placeholder=`כמו המקור (${Math.round(hit.size*10)/10})`;
  $('word-dialog').showModal();
  wordMode(mode);
}
$('word-line-btn').onclick=()=>wordMode('line');
$('word-word-btn').onclick=()=>wordMode('word');
let suppressClickUntil=0,scanManual=false;
$('paper-inner').addEventListener('click',async e=>{
  if(Date.now()<suppressClickUntil)return;
  if(sigPlacing||sigManual||scanManual||placingAdd)return; // drag handlers own the pointer now
  if(addMode){handleAddClick(e);return;}
  if(proposal){notice('אשרו או בטלו את השינוי הנוכחי קודם.');return;}
  if(!doc||phase||showSource||$('paper').hidden)return;
  const rect=$('paper').getBoundingClientRect();if(!rect.width)return;
  const p=doc.pages[selection];
  const x=(e.clientX-rect.left)/rect.width*p.width, y=(e.clientY-rect.top)/rect.height*p.height;
  const stamp=generation;
  // Yoni's rule: a signature is chosen ONLY via the "חתימה" button and
  // then tapping the signature itself. A plain tap in the document is
  // always word/line editing (table cells included), never signature.
  clearSigChoices();
  const r=await query('word',{bytes:doc.bytes,index:selection,x,y},12000);
  if(stamp!==generation||!doc)return;
  if(!r.ok){
    // A page with a FULL text layer never triggers OCR (it only slows
    // dense pages down): the click simply missed every word. But a
    // page flattened by an earlier edit is a picture plus only the
    // new line as text, and a reopened such file has just a handful
    // of text words — there the pictured words must go to OCR, never
    // to a dead-end notice (Yoni 2027-01-01: after two edits no word
    // could be chosen).
    await refreshHoverWords();
    if(stamp!==generation||!doc)return;
    if(p.text&&!pageNeedsOcr()){
      notice('לא נמצאה מילה קריאה במקום הזה. אפשר ללחוץ על מילה או קרוב אליה — היא תודגש במעבר העכבר.',true);
      return;
    }
    // No readable word from the text layer. Diagnose why and learn:
    // a scanned page gets local Hebrew OCR (loaded only now), its
    // words become clickable/hoverable, and the nearest one opens.
    // Only if OCR also finds nothing near the click do we fall back
    // to dragging a frame, with a plain explanation. Never a refusal.
    const words=await ocrWordsForPage();
    if(stamp!==generation||!doc)return;
    const hit=nearestFrom(words,x,y);
    if(hit){recordClickDistance(distToBox(hit.box,x,y));openOcrEdit(hit);return;}
    if(words.length){
      notice('זוהו מילים בעמוד הסרוק, אבל לא ליד הלחיצה. לחצו על מילה או קרוב אליה — היא תודגש במעבר העכבר. אפשר גם לגרור מסגרת: „כתיבה מחדש על סריקה” בתפריט ☰.',true);
      return;
    }
    startScanManual(true);
    return;
  }
  recordClickDistance(distToBox(r.box,x,y));
  openWordEdit(r);
});
$('word-cancel').onclick=()=>{$('word-dialog').close();markSelection(null);};
$('word-delete-btn').onclick=async()=>{
  if(!wordTarget)return;
  const line=wordTarget.mode==='line',scan=wordTarget.mode==='scan';
  const current=scan?'טקסט סרוק':line?wordTarget.line:wordTarget.word;
  const step={kind:'replace',page:wordTarget.page,old:current,replacement:'',delete:true,
    geometry:{box:line?wordTarget.lineBox:wordTarget.box,baseline:wordTarget.baseline,size:wordTarget.size,mode:scan?'word':wordTarget.mode,scan,fontName:wordTarget.fontName??'',rtl:wordTarget.rtlLine}};
  $('word-dialog').close();markSelection(null);
  await setPlan([step],'word-edit');
  if(proposal?.origin==='word-edit'){compareMode('after');await prepare();}
};
$('word-form').addEventListener('submit',async e=>{
  e.preventDefault();
  if(!wordTarget)return;
  const next=$('word-text').value.trim();
  const scan=wordTarget.mode==='scan';
  const current=scan?'':wordTarget.mode==='line'?wordTarget.line:wordTarget.word;
  // Learn from OCR corrections: same misread word is fixed next time.
  if(wordTarget.ocrWord){
    if(next&&next!==wordTarget.ocrWord&&!next.includes(' '))recordCorrection(wordTarget.ocrWord,next);
    else if(next===wordTarget.ocrWord)recordAccepted();
  }
  if(!next||next===current){$('word-dialog').close();markSelection(null);return;}
  recordEdit();
  const step={kind:'replace',page:wordTarget.page,old:scan?'טקסט סרוק':current,replacement:next,
    geometry:{box:wordTarget.mode==='line'?wordTarget.lineBox:wordTarget.box,baseline:wordTarget.baseline,size:wordTarget.size,mode:scan?'word':wordTarget.mode,scan,fontName:wordTarget.fontName??'',rtl:wordTarget.rtlLine}};
  const fontId=$('word-font').value;
  if(fontId&&fontId!=='original'){
    step.fontId=fontId;
    step.fontBytes=await fontBytes(fontId);
    step.fallbackBytes=await fontBytes(latinCompanion(fontId));
    if(!step.fontBytes){notice('לא הצלחנו לטעון את הפונט שנבחר.',true);return;}
  }
  const size=$('word-size').valueAsNumber;
  if(Number.isFinite(size)&&size>0)step.sizeOverride=size;
  $('word-dialog').close();markSelection(null);
  await setPlan([step],'word-edit');
  if(proposal?.origin==='word-edit'){compareMode('after');await prepare();}
});
// Keyboard / no-click alternative: edit a line from a list.
async function refreshLineList(){
  const box=$('line-list');box.replaceChildren();
  if(!doc)return;
  const stamp=generation,index=selection;
  const r=await query('lines',{bytes:doc.bytes,index},12000);
  if(stamp!==generation||index!==selection||!r.ok)return;
  for(const line of r.lines){
    const b=node('button',line.text);b.type='button';b.dir='auto';
    b.onclick=async()=>{
      const cx=(line.box[0]+line.box[2])/2, cy=(line.box[1]+line.box[3])/2;
      const hit=await query('word',{bytes:doc.bytes,index,x:cx,y:cy},12000);
      if(hit.ok)openWordEdit(hit,'line');else notice('לא הצלחנו לזהות את השורה בוודאות.',true);
    };
    box.append(b);
  }
  if(!r.lines.length)box.append(node('p','לא נמצא טקסט קריא בעמוד הזה.','small'));
}
$('line-list-box').addEventListener('toggle',e=>{if(e.target.open)refreshLineList();});


// ---- Add new text anywhere, with style + sampling from existing text ----
let addMode=null,pendingAdd=null,placingAdd=null;
for(const f of FONTS){if(f.id==='original')continue;const o=node('option',f.label);o.value=f.id;$('add-font').append(o);}
$('add-font').value='sans';
const rgbToHex=c=>'#'+c.map(v=>Math.round(Math.min(1,Math.max(0,v))*255).toString(16).padStart(2,'0')).join('');
const hexToRgb=h=>[1,3,5].map(i=>parseInt(h.slice(i,i+2),16)/255);
function boldVariant(id){
  const map={sans:'sans-bold','sans-medium':'sans-bold','sans-semibold':'sans-bold','sans-light':'sans-bold',
   'sans-condensed':'sans-condensed-bold',serif:'serif-bold','serif-medium':'serif-bold',rashi:'rashi-bold',
   'latin-sans':'latin-sans-bold','latin-serif':'latin-serif-bold'};
  return map[id]??id;
}
function addPreview(){
  const el=$('add-preview'),text=$('add-text-input').value.trim();
  el.textContent=text||'תצוגה מקדימה';
  el.style.color=$('add-color').value;
  el.style.fontSize=Math.min(40,Math.max(12,$('add-size').valueAsNumber||14))+'px';
  el.style.fontWeight=$('add-bold').checked?'700':'400';
  el.style.fontStyle=$('add-italic').checked?'italic':'normal';
  el.style.textDecoration=$('add-underline').checked?'underline':'none';
  el.style.textAlign=$('add-align').value;
}
for(const id of ['add-text-input','add-font','add-size','add-color','add-align','add-bold','add-italic','add-underline'])
  $(id).addEventListener('input',addPreview);
function openAddDialog(){
  addPreview();
  if(!$('add-text-dialog').open)$('add-text-dialog').showModal();
  $('add-text-input').focus();
}
$('add-text-btn').onclick=()=>{
  if(!doc||proposal||phase)return;
  pendingAdd=null;addMode='place';markSelection(null);
  notice('לחצו על המקום בעמוד שבו יופיע הטקסט החדש.');
  $('display').scrollIntoView({block:'nearest'});
};
$('add-cancel').onclick=()=>{$('add-text-dialog').close();pendingAdd=null;addMode=null;};
$('add-sample').onclick=()=>{
  $('add-text-dialog').close();addMode='sample';
  notice('לחצו על מילה קיימת במסמך — הסגנון שלה יועתק לטקסט החדש.');
};
async function handleAddClick(e){
  if(!doc||phase||proposal||showSource)return;
  const rect=$('paper').getBoundingClientRect();if(!rect.width)return;
  const p=doc.pages[selection];
  const x=(e.clientX-rect.left)/rect.width*p.width, y=(e.clientY-rect.top)/rect.height*p.height;
  if(addMode==='place'){
    addMode=null;pendingAdd={x,y,page:selection};
    $('add-sample-note').textContent='';
    openAddDialog();return;
  }
  if(addMode==='sample'){
    addMode=null;const stamp=generation;
    const r=await query('word',{bytes:doc.bytes,index:selection,x,y},12000);
    if(stamp!==generation||!doc)return;
    if(!r.ok){notice('לא נמצאה מילה לדגימה במקום הזה. נסו ללחוץ על מילה עצמה.',true);openAddDialog();return;}
    const fontId=closestFont(r.fontName??'');
    $('add-font').value=fontId;
    $('add-size').value=String(Math.round(r.size*10)/10);
    if(Array.isArray(r.color))$('add-color').value=rgbToHex(r.color);
    $('add-bold').checked=!!r.bold;
    $('add-italic').checked=!!r.italic;
    $('add-align').value=r.rtlLine?'right':'left';
    const exact=/noto/i.test(r.fontName??'');
    $('add-sample-note').textContent=exact
      ?`נדגם מהמילה „${displayText(r.logicalWord??r.word)}”: אותו גופן, גודל, משקל וצבע בדיוק.`
      :`נדגם מהמילה „${displayText(r.logicalWord??r.word)}”: אותו גודל, משקל וצבע בדיוק. הגופן המקורי (${r.fontName||'לא ידוע'}) אינו חופשי לכתיבה, אז נבחר הפונט החופשי הקרוב ביותר באותו משקל.`;
    notice('הסגנון נדגם מהמילה. אפשר לשנות כל פרט לפני המיקום.');
    openAddDialog();
  }
}
function clearPlacingAdd(){
  placingAdd?.el.remove();placingAdd=null;$('add-place-bar').hidden=true;
}
$('add-text-form').addEventListener('submit',e=>{
  e.preventDefault();
  const text=$('add-text-input').value.trim();
  if(!text){notice('כתבו את הטקסט שתרצו להוסיף.',true);$('add-text-input').focus();return;}
  if(!pendingAdd)pendingAdd={x:doc.pages[selection].width-40,y:60,page:selection};
  const size=Math.min(72,Math.max(6,$('add-size').valueAsNumber||14));
  const fontId=$('add-bold').checked?boldVariant($('add-font').value):$('add-font').value;
  const step={kind:'add-text',page:pendingAdd.page,text,x:pendingAdd.x,y:pendingAdd.y,size,
    fontId,align:$('add-align').value,direction:'auto',
    colorRgb:hexToRgb($('add-color').value),italic:$('add-italic').checked,underline:$('add-underline').checked};
  $('add-text-dialog').close();
  // Draggable overlay on the page before committing.
  clearPlacingAdd();
  const el=node('div',text,'add-text-overlay');el.dir='auto';
  el.style.color=$('add-color').value;
  el.style.fontWeight=$('add-bold').checked?'700':'400';
  el.style.fontStyle=$('add-italic').checked?'italic':'normal';
  el.style.textDecoration=$('add-underline').checked?'underline':'none';
  $('paper-inner').append(el);
  placingAdd={step,el};
  const place=()=>{
    const inner=$('paper-inner'),p=doc.pages[selection];
    const scale=inner.clientWidth/p.width;
    el.style.fontSize=(size*scale)+'px';
    const w=el.offsetWidth;
    const leftPx=step.x*scale-(step.align==='right'?w:step.align==='center'?w/2:0);
    el.style.left=leftPx+'px';
    el.style.top=(step.y*scale-size*scale)+'px';
  };
  place();requestAnimationFrame(place);
  $('add-place-bar').hidden=false;
  notice('גררו את הטקסט למקום הרצוי ואשרו בסרגל למטה.');
  let drag=null;
  el.addEventListener('pointerdown',ev=>{
    ev.preventDefault();el.setPointerCapture(ev.pointerId);
    drag={x0:ev.clientX,y0:ev.clientY,stepX:step.x,stepY:step.y};
  });
  el.addEventListener('pointermove',ev=>{
    if(!drag)return;
    const inner=$('paper-inner'),p=doc.pages[selection],scale=inner.clientWidth/p.width;
    step.x=Math.min(p.width-4,Math.max(4,drag.stepX+(ev.clientX-drag.x0)/scale));
    step.y=Math.min(p.height-4,Math.max(10,drag.stepY+(ev.clientY-drag.y0)/scale));
    place();
  });
  el.addEventListener('pointerup',()=>{drag=null;suppressClickUntil=Date.now()+400;});
  el.addEventListener('pointercancel',()=>{drag=null;});
});
$('add-place-cancel').onclick=()=>{clearPlacingAdd();pendingAdd=null;notice('הוספת הטקסט בוטלה.');};
$('add-place-ok').onclick=async()=>{
  if(!placingAdd)return;
  const step=placingAdd.step;clearPlacingAdd();pendingAdd=null;
  recordEdit();
  await setPlan([step],'word-edit');
  if(proposal?.origin==='word-edit'){compareMode('after');await prepare();}
};

// ---- Hover/touch highlight + scanned-area rewrite ----
// Word boxes of the shown page, fetched once per page, so moving the
// mouse (or touching) highlights exactly the word a click would pick —
// in a dense table you see the target before you click.
let hoverWords=[],hoverKey='',textWordCount=0,hoverLoading=null;
const ocrCache=new Map();
// True when the shown page's text layer cannot cover what is pictured:
// no text at all, a page flattened by an earlier edit, or only a
// handful of text words (a flattened file reopened from disk).
function pageNeedsOcr(){
 if(!doc)return false;
 if(!doc.pages[selection]?.text)return true;
 if(doc.flattened?.has(doc.ids[selection]?.key))return true;
 return textWordCount<25;
}
const distToBox=(box,x,y)=>Math.hypot(Math.max(box[0]-x,0,x-box[2]),Math.max(box[1]-y,0,y-box[3]));
function nearestFrom(words,x,y){
 let best=null;const scale=clickToleranceScale();
 for(const w of words){
  const dx=Math.max(w.box[0]-x,0,x-w.box[2]),dy=Math.max(w.box[1]-y,0,y-w.box[3]);
  const score=Math.hypot(dx/(Math.max(44,(w.size||10)*5)*scale),dy/(Math.max(16,(w.size||10)*1.8)*scale))*(w.isDate?.8:1);
  if(score<=1&&(!best||score<best.score))best={w,score};
 }
 return best?.w??null;
}
// Local Hebrew OCR for a page with no usable text layer. Runs once per
// page, explains itself in plain Hebrew, learns from the result, and
// makes the recognised words hoverable/clickable like real text.
async function ocrWordsForPage(){
 if(!doc)return[];
 if(doc.pages[selection]?.text&&!pageNeedsOcr())return[]; // full text layer: never OCR
 const key=generation+':'+selection;
 if(ocrCache.has(key))return ocrCache.get(key);
 const p=doc.pages[selection];
 const diag=diagnose({hasText:!!p.text,wordCount:hoverWords.length});
 if(diag){notice(diag.he);recordFailure(diag.kind);}
 else notice('מזהה אותיות מקומית במכשיר…');
 try{
  const r=await query('page-hi',{bytes:doc.bytes,index:selection},30000);
  if(!r.ok)throw Error('render');
  const bmp=await createImageBitmap(new Blob([r.png],{type:'image/png'}));
  const canvas=document.createElement('canvas');
  canvas.width=bmp.width;canvas.height=bmp.height;
  canvas.getContext('2d').drawImage(bmp,0,0);
  const out=await ocrPage(canvas,p.width,p.height,{
    onProgress:pr=>notice(`מזהה אותיות במכשיר… ${Math.round(pr*100)}%`),
    onDiagnose:d=>notice(d.he),
  });
  const words=out.words.filter(w=>w.confidence>=ocrConfidenceThreshold()-15);
  ocrCache.set(key,words);
  recordSizes(words);
  if(words.length){
    hoverWords=[...hoverWords,...words];
    notice(`זוהו ${words.length} מילים בעמוד הסרוק${out.fixed?`, ${out.fixed} תוקנו ממה שלמדתי קודם`:''}. לחצו על מילה כדי לשנות אותה.`);
  }else{
    recordFailure('ocr-empty');
    notice('לא זוהו מילים בעמוד הזה גם בזיהוי אותיות — ייתכן שזה כתב יד או סריקה מטושטשת מאוד. אפשר לגרור מסגרת סביב הטקסט ולכתוב אותו מחדש.',true);
  }
  return words;
 }catch{
  recordFailure('ocr-error');
  notice('זיהוי האותיות לא הצליח הפעם. אפשר לגרור מסגרת סביב הטקסט הסרוק ולכתוב אותו מחדש.',true);
  ocrCache.set(key,[]);
  return[];
 }
}
function openOcrEdit(w){
 wordTarget={word:w.text,line:w.text,page:selection,size:w.size,baseline:w.baseline,
   box:w.box,lineBox:w.box,mode:'scan',fontName:'',bold:false,isDate:false,rtlLine:true,
   ocrWord:w.rawText??w.text};
 $('word-line').textContent=w.learned
   ?`זוהה מהסריקה ותוקן ממה שלמדתי: ${w.text}. אפשר לשנות.`
   :`זוהה מהסריקה: ${w.text} (ביטחון ${w.confidence}%). אם הזיהוי שגוי, תקנו — אלמד מזה לפעם הבאה.`;
 $('word-font').value='original';$('word-size').value='';
 $('word-size').placeholder=`לפי הסריקה (${Math.round(w.size*10)/10})`;
 $('word-dialog').showModal();wordMode('scan');
 $('word-text').value=w.text;$('word-text').select();
}
async function refreshHoverWords(){
 if(!doc||showSource){hoverWords=[];hoverKey='';textWordCount=0;return;}
 const key=generation+':'+selection;
 if(key===hoverKey)return hoverLoading;
 hoverKey=key;
 hoverLoading=(async()=>{
  const r=await query('words',{bytes:doc.bytes,index:selection},12000);
  if(hoverKey===key&&r.ok){
    hoverWords=[...r.words,...(ocrCache.get(key)??[])];
    textWordCount=r.words.length;
    recordSizes(r.words);
  }
 })();
 return hoverLoading;
}
function nearestHover(x,y){return nearestFrom(hoverWords,x,y);}
function hoverAt(e){
 if(!doc||phase||proposal||showSource||sigPlacing||sigManual||scanManual||$('paper').hidden||$('word-dialog').open)return;
 const rect=$('paper').getBoundingClientRect();if(!rect.width)return;
 const p=doc.pages[selection];
 const x=(e.clientX-rect.left)/rect.width*p.width,y=(e.clientY-rect.top)/rect.height*p.height;
 const hit=nearestHover(x,y);
 if(hit){if(!hoverBox||hoverBox!==hit.box)markSelection(hit.box,'hover');}
 else if(hoverBox)markSelection(null);
}
$('paper-inner').addEventListener('pointermove',hoverAt);
$('paper-inner').addEventListener('pointerdown',hoverAt);
$('paper-inner').addEventListener('pointerleave',()=>{if(hoverBox)markSelection(null);});
function startScanManual(fromMiss=false){
 if(!doc||phase||proposal){if(proposal)notice('אשרו או בטלו את השינוי הנוכחי קודם.');return;}
 scanManual=true;markSelection(null);
 $('more-work').open=false;
 notice(fromMiss?'לא נמצאה מילה קריאה במקום הזה. אם זה טקסט סרוק, גררו מסגרת סביבו כדי לכתוב אותו מחדש באותו מקום. לחתימה: כפתור „חתימה” למעלה.'
   :'גררו מסגרת סביב הטקסט הסרוק כדי לכתוב אותו מחדש באותו מקום ובאותו גודל בערך.');
 document.querySelector('.paper-canvas')?.scrollIntoView({block:'center'});
}
function openScanEdit(box){
 const size=Math.min(72,Math.max(6,(box[3]-box[1])*.82));
 wordTarget={word:'',line:'',page:selection,size,baseline:box[3]-size*.28,box,lineBox:box,mode:'scan',fontName:'',bold:false,isDate:false,rtlLine:true};
 $('word-line').textContent='האזור שסימנתם ייכתב מחדש באותו מקום ובאותו גודל בערך, בלי OCR. אפשר לשנות פונט וגודל למטה.';
 $('word-font').value='original';$('word-size').value='';
 $('word-size').placeholder=`לפי האזור (${Math.round(size*10)/10})`;
 $('word-dialog').showModal();wordMode('scan');
}
$('scan-area').onclick=()=>startScanManual();

// ---- Signature: click it, copy/move/delete, drag to place ----
// Detection lives in the worker (signature.mjs). Here: dialog with a
// transparent preview, then a draggable overlay on the document itself.
let sigTarget=null,sigPlacing=null,sigManual=false,sigPreviewUrl=null;
function sigPreview(bytes){
  if(sigPreviewUrl)URL.revokeObjectURL(sigPreviewUrl);
  sigPreviewUrl=bytes?URL.createObjectURL(new Blob([bytes],{type:'image/png'})):null;
  $('signature-preview').src=sigPreviewUrl??'';
  return sigPreviewUrl;
}
let sigFullBox=null;
async function sigApplyTrim(){
  if(!sigTarget||!sigFullBox)return;
  const trim=$('sig-trim-only').checked;
  const prev=await query('signature-preview',{bytes:doc.bytes,index:sigTarget.page,box:sigFullBox,trimText:trim},12000);
  if(!prev.ok)return;
  sigTarget.box=prev.box;sigPreview(prev.png);markSelection(prev.box);
}
$('sig-trim-only').onchange=sigApplyTrim;
$('sig-trim-with').onchange=sigApplyTrim;
function openSignature(sig){
  if(proposal){notice('אשרו או בטלו את השינוי הנוכחי קודם.');return;}
  sigTarget={page:selection,box:sig.box,confident:true};
  sigFullBox=sig.box;
  $('sig-trim-only').checked=true;
  sigApplyTrim();
  $('signature-title').textContent='חתימה';
  $('signature-note').textContent='זוהתה חתימה במסמך. אפשר להעתיק אותה לכל מקום, להעביר או למחוק.';
  sigPreview(sig.png);
  markSelection(sig.box);
  $('signature-dialog').showModal();
}
async function openSignatureImage(sig){
  // An image that is not confidently a signature (maybe a logo): never
  // auto-select it, but let the user say it is the signature, or pick
  // the area manually. No refusal.
  const stamp=generation;
  const prev=await query('signature-preview',{bytes:doc.bytes,index:selection,box:sig.imageBox},12000);
  if(stamp!==generation||!doc)return;
  if(!prev.ok){notice('לא הצלחנו לחתוך את התמונה הזו. אפשר לבחור אזור חתימה ידנית מ״עוד אפשרויות״.',true);return;}
  sigTarget={page:selection,box:prev.box,confident:false};
  sigFullBox=sig.imageBox;$('sig-trim-only').checked=true;sigApplyTrim();
  $('signature-title').textContent='זו החתימה?';
  $('signature-note').textContent='לא זיהינו בוודאות חתימה כאן. אם זו החתימה, אפשר להעתיק אותה; אם לא, בחרו אזור ידנית.';
  sigPreview(prev.png);
  markSelection(prev.box);
  $('signature-dialog').showModal();
}
function sigCloseDialog(){$('signature-dialog').close();markSelection(null);}
$('sig-cancel').onclick=sigCloseDialog;
async function sigStep(mode,dstPage,dstBox){
  const step={kind:'signature',mode,page:dstPage,srcPage:sigTarget.page,
              srcBox:sigTarget.box,dstBox};
  await setPlan([step],'word-edit');
  if(proposal?.origin==='word-edit'){compareMode('after');await prepare();}
}
$('sig-delete').onclick=async()=>{
  if(!sigTarget)return;
  sigCloseDialog();
  await sigStep('delete',sigTarget.page,sigTarget.box);
};
$('sig-copy').onclick=()=>{if(sigTarget){sigCloseDialog();startSigPlacement('copy');}};
$('sig-move').onclick=()=>{if(sigTarget){sigCloseDialog();startSigPlacement('move');}};
$('sig-manual2').onclick=()=>{sigCloseDialog();startSigManual();};
$('sig-manual').onclick=()=>startSigManual();
function clearSigChoices(){document.querySelectorAll('.sig-choice').forEach(el=>el.remove());}
// Dedicated toolbar button (Yoni): press "חתימה", the detected
// signatures are highlighted on the document, tap one to choose it.
// Nothing detected -> manual area selection, never a refusal.
$('signature-btn').onclick=async()=>{
  scanManual=false;
  if(!doc||phase)return;
  if(proposal){notice('אשרו או בטלו את השינוי הנוכחי קודם.');return;}
  if(document.querySelector('.sig-choice')){
    clearSigChoices();notice('בחירת החתימה בוטלה.');return;
  }
  const stamp=generation,index=selection;
  const r=await query('signatures',{bytes:doc.bytes,index},12000);
  if(stamp!==generation||index!==selection||!doc)return;
  const candidates=r.ok?r.candidates:[];
  if(!candidates.length){
    notice('לא זוהתה חתימה בעמוד הזה. גררו מסגרת סביב החתימה.');
    startSigManual();return;
  }
  const p=doc.pages[selection];
  candidates.forEach((c,i)=>{
    const b=node('button',undefined,'sig-choice');b.type='button';
    b.setAttribute('aria-label',`בחירת חתימה ${i+1}`);
    b.style.left=(c.box[0]/p.width*100)+'%';b.style.top=(c.box[1]/p.height*100)+'%';
    b.style.width=((c.box[2]-c.box[0])/p.width*100)+'%';
    b.style.height=((c.box[3]-c.box[1])/p.height*100)+'%';
    b.append(node('span',candidates.length>1?`חתימה ${i+1}`:'חתימה'));
    b.onclick=async ev=>{
      ev.stopPropagation();clearSigChoices();
      const prev=await query('signature-preview',{bytes:doc.bytes,index:selection,box:c.box},12000);
      if(prev.ok)openSignature({box:prev.box,png:prev.png});
      else notice('לא הצלחנו לחתוך את החתימה הזו. אפשר לבחור אזור ידנית.',true);
    };
    $('paper-inner').append(b);
  });
  notice(candidates.length>1?`זוהו ${candidates.length} חתימות — לחצו על החתימה שרוצים.`:'זוהתה חתימה — לחצו עליה כדי לבחור.');
  document.querySelector('.paper-canvas')?.scrollIntoView({block:'center'});
};

function sigOverlay(){
  let el=$('sig-overlay');
  if(!el){
    el=node('div',undefined,'sig-overlay');el.id='sig-overlay';
    const img=node('img');img.alt='';img.draggable=false;
    const handle=node('div',undefined,'sig-handle');handle.setAttribute('aria-hidden','true');
    el.append(img,handle);
    $('paper-inner').append(el);
  }
  return el;
}
function sigPlaceRender(){
  if(!sigPlacing)return;
  const el=sigOverlay(),p=doc.pages[selection],b=sigPlacing.box;
  el.style.left=(b[0]/p.width*100)+'%';
  el.style.top=(b[1]/p.height*100)+'%';
  el.style.width=((b[2]-b[0])/p.width*100)+'%';
  el.style.height=((b[3]-b[1])/p.height*100)+'%';
  el.hidden=sigPlacing.page!==selection;
  $('sig-place-summary').textContent=
    `${sigPlacing.mode==='move'?'העברת':'העתקת'} חתימה · עמוד ${sigPlacing.page+1} — גררו למקום הרצוי, הפינה משנה גודל`;
  $('sig-page-prev').disabled=sigPlacing.page<=0;
  $('sig-page-next').disabled=sigPlacing.page>=doc.pages.length-1;
}
function startSigPlacement(mode){
  if(!doc||proposal)return;
  const src=sigTarget.box,p=doc.pages[sigTarget.page];
  const w=src[2]-src[0],h=src[3]-src[1];
  // Copy starts offset so it is visible next to the original; move
  // starts exactly on the original.
  let x=src[0],y=src[1];
  if(mode==='copy'){x=Math.min(src[0]+28,p.width-w-4);y=Math.min(src[1]+28,p.height-h-4);
    x=Math.max(4,x);y=Math.max(4,y);}
  sigPlacing={mode,page:sigTarget.page,box:[x,y,x+w,y+h]};
  const el=sigOverlay();
  el.querySelector('img').src=sigPreviewUrl??'';
  el.hidden=false;
  $('sig-place-bar').hidden=false;
  document.body.classList.add('approving');
  markSelection(null);
  sigPlaceRender();
  notice('גררו את החתימה למקום הרצוי ואשרו בסרגל למטה.');
  $('sig-place-ok').focus({preventScroll:true});
}
function endSigPlacement(){
  sigPlacing=null;
  const el=$('sig-overlay');if(el)el.hidden=true;
  $('sig-place-bar').hidden=true;
  document.body.classList.remove('approving');
}
$('sig-place-cancel').onclick=()=>{endSigPlacement();notice('החתימה לא שונתה.');};
$('sig-place-ok').onclick=async()=>{
  if(!sigPlacing)return;
  const {mode,page,box}=sigPlacing;
  endSigPlacement();
  await sigStep(mode,page,box);
};
async function sigGoPage(delta){
  if(!sigPlacing)return;
  const next=sigPlacing.page+delta;
  if(next<0||next>=doc.pages.length)return;
  sigPlacing.page=next;selection=next;showSource=false;
  q('#page-list button').forEach((k,j)=>{if(j===selection)k.setAttribute('aria-current','true');else k.removeAttribute('aria-current');});
  $('manual-page').value=selection;
  await showPage();
  sigPlaceRender();
}
$('sig-page-prev').onclick=()=>sigGoPage(-1);
$('sig-page-next').onclick=()=>sigGoPage(1);

// Dragging: pointer events with touch-action:none on the overlay, so the
// page does not scroll while dragging on a phone.
(function sigDrag(){
  const inner=$('paper-inner');let drag=null;
  const toPoints=e=>{
    const rect=$('paper').getBoundingClientRect(),p=doc.pages[selection];
    return {x:(e.clientX-rect.left)/rect.width*p.width,
            y:(e.clientY-rect.top)/rect.height*p.height,p};
  };
  inner.addEventListener('pointerdown',e=>{
    if(sigManual||scanManual){
      if(!doc||phase||showSource)return;
      const pt=toPoints(e);
      drag={kind:scanManual?'scan':'manual',x0:pt.x,y0:pt.y};
      const el=sigOverlay();el.querySelector('img').removeAttribute('src');
      el.hidden=false;el.classList.add('manual');
      inner.setPointerCapture(e.pointerId);
      e.preventDefault();return;
    }
    if(!sigPlacing||sigPlacing.page!==selection)return;
    const el=sigOverlay();
    if(!el.contains(e.target))return;
    const pt=toPoints(e),b=sigPlacing.box;
    drag={kind:e.target.classList.contains('sig-handle')?'resize':'move',
          dx:pt.x-b[0],dy:pt.y-b[1],w:b[2]-b[0],h:b[3]-b[1],aspect:(b[2]-b[0])/(b[3]-b[1])};
    inner.setPointerCapture(e.pointerId);
    e.preventDefault();
  });
  inner.addEventListener('pointermove',e=>{
    if(!drag||!doc)return;
    const pt=toPoints(e),p=pt.p;
    if(drag.kind==='manual'||drag.kind==='scan'){
      const el=sigOverlay();
      const x=Math.min(drag.x0,pt.x),y=Math.min(drag.y0,pt.y);
      const w=Math.abs(pt.x-drag.x0),h=Math.abs(pt.y-drag.y0);
      el.style.left=(x/p.width*100)+'%';el.style.top=(y/p.height*100)+'%';
      el.style.width=(w/p.width*100)+'%';el.style.height=(h/p.height*100)+'%';
      drag.box=[x,y,x+w,y+h];
      return;
    }
    if(!sigPlacing)return;
    const b=sigPlacing.box;
    if(drag.kind==='move'){
      const w=drag.w,h=drag.h;
      const x=Math.min(Math.max(pt.x-drag.dx,2),p.width-w-2);
      const y=Math.min(Math.max(pt.y-drag.dy,2),p.height-h-2);
      sigPlacing.box=[x,y,x+w,y+h];
    }else{
      let w=Math.max(24,pt.x-b[0]);let h=w/drag.aspect;
      w=Math.min(w,p.width-b[0]-2);h=Math.min(h,p.height-b[1]-2);w=h*drag.aspect;
      sigPlacing.box=[b[0],b[1],b[0]+w,b[1]+h];
    }
    sigPlaceRender();
  });
  const finish=async()=>{
    if(!drag)return;
    const was=drag;drag=null;
    if(was.kind==='scan'){
      scanManual=false;suppressClickUntil=Date.now()+500;
      const el=sigOverlay();el.hidden=true;el.classList.remove('manual');
      const box=was.box;
      if(!box||box[2]-box[0]<16||box[3]-box[1]<8){
        notice('האזור קטן מדי. גררו מסגרת סביב הטקסט הסרוק.',true);return;
      }
      openScanEdit(box);return;
    }
    if(was.kind!=='manual')return;
    sigManual=false;suppressClickUntil=Date.now()+500;
    const el=sigOverlay();el.hidden=true;el.classList.remove('manual');
    const box=was.box;
    if(!box||box[2]-box[0]<16||box[3]-box[1]<8){
      notice('האזור קטן מדי. גררו מסגרת סביב החתימה.',true);return;
    }
    const stamp=generation;
    const prev=await query('signature-preview',{bytes:doc.bytes,index:selection,box},12000);
    if(stamp!==generation||!doc)return;
    if(!prev.ok){notice('באזור שנבחר לא נמצאה חתימה. נסו מסגרת צמודה יותר לחתימה.',true);return;}
    sigTarget={page:selection,box:prev.box,confident:false};
    sigFullBox=box;$('sig-trim-only').checked=true;sigApplyTrim();
    $('signature-title').textContent='חתימה';
    $('signature-note').textContent='זה האזור שבחרתם. אפשר להעתיק אותו לכל מקום, להעביר או למחוק.';
    sigPreview(prev.png);
    markSelection(prev.box);
    $('signature-dialog').showModal();
  };
  inner.addEventListener('pointerup',finish);
  inner.addEventListener('pointercancel',finish);
})();
function startSigManual(){
  scanManual=false;
  if(!doc||phase||proposal){if(proposal)notice('אשרו או בטלו את השינוי הנוכחי קודם.');return;}
  sigManual=true;
  $('more-work').open=false;
  notice('גררו מסגרת סביב החתימה במסמך.');
  document.querySelector('.paper-canvas')?.scrollIntoView({block:'center'});
}

// Prune expired learned corrections on page load, not only on first use.
try{learningSummary();}catch{}
// ---- "מה למדתי": local learning summary + delete ----
const failureHe={'image-text':'טקסט כתמונה סרוקה','low-contrast':'סריקה חלשה','low-confidence':'סריקה מטושטשת','rotated':'עמוד מסובב','blank':'עמוד כמעט ריק','skipped-lines':'שורות שנדלגו','ocr-empty':'זיהוי שלא מצא מילים','ocr-error':'תקלת זיהוי'};
function refreshLearnPanel(){
  const s=learningSummary();
  const fails=Object.entries(s.failures).map(([k,v])=>`${failureHe[k]??k}: ${v}`).join(' · ');
  $('learn-summary').textContent=
    `ראיתי ${s.pages} עמודים ב־${s.docs} מסמכים, ${s.edits} שינויים. `+
    `זיהיתי ${s.ocrWords} מילים ב־${s.ocrPages} עמודים סרוקים. `+
    `למדתי ${s.corrections} תיקוני מילים. `+
    `סבילות הלחיצה הותאמה ל־${Math.round(s.tolerance*100)}%.`+
    (fails?` כשלים שזיהיתי ואבחנתי: ${fails}.`:'');
}
$('learn-panel').addEventListener('toggle',e=>{if(e.target.open)refreshLearnPanel();});
$('learn-clear').onclick=()=>confirmAction(
  'למחוק את כל מה שהעורך למד במכשיר הזה? המסמכים עצמם לא יושפעו.',
  ()=>{clearLearning();refreshLearnPanel();notice('הלמידה נמחקה מהמכשיר.');});
