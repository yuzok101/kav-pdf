// Local learning (Yoni 2026-12-30): the editor learns from every page it
// sees so recognition gets better with use, and when it cannot recognise
// a page it diagnoses why. EVERYTHING stays on this device
// (localStorage): no document, page image or personal content is ever
// sent anywhere. Stored: anonymous counters, failure kinds, click
// distances that worked, font-size buckets, and short word corrections
// the user typed (no digits, capped at 200) so a word OCR misreads the
// same way twice is fixed automatically the second time. Each word
// correction expires 30 days after it was last used (or created), and
// expired corrections are pruned on load — nothing learned is kept
// forever. The "מה למדתי" panel states exactly this to the user.
const KEY='kav-pdf-learn-v1';
const blank=()=>({v:1,pages:0,docs:0,edits:0,ocrPages:0,ocrWords:0,
  failures:{},corrections:{},clickDist:[],sizes:{},confAccepted:0,confCorrected:0,
  lastReasons:[]});
export const CORRECTION_TTL_MS=30*24*60*60*1000;
let state=null;
// Corrections are {to, at} since v1.1; older records stored a bare
// string. Migrate those with a fresh 30-day clock (their true age is
// unknown) and prune anything past its expiry.
function normaliseCorrections(s,now){
  const out={};let changed=false;
  for(const [wrong,v] of Object.entries(s.corrections||{})){
    const entry=typeof v==='string'?{to:v,at:now}:v;
    if(typeof v==='string')changed=true;
    if(!entry||typeof entry.to!=='string'||!Number.isFinite(entry.at)){changed=true;continue;}
    if(now-entry.at>CORRECTION_TTL_MS){changed=true;continue;}
    out[wrong]=entry;
  }
  s.corrections=out;return changed;
}
function load(){
  if(state)return state;
  try{const raw=localStorage.getItem(KEY);state=raw?{...blank(),...JSON.parse(raw)}:blank();}
  catch{state=blank();}
  if(normaliseCorrections(state,Date.now()))save();
  return state;
}
function save(){try{localStorage.setItem(KEY,JSON.stringify(state));}catch{}}
export function learnState(){return load();}
export function clearLearning(){state=blank();try{localStorage.removeItem(KEY);}catch{}save();}
export function recordDoc(pages){const s=load();s.docs++;s.pages+=pages;save();}
export function recordEdit(){const s=load();s.edits++;save();}
export function recordFailure(kind){
  const s=load();s.failures[kind]=(s.failures[kind]||0)+1;
  s.lastReasons=[kind,...s.lastReasons.filter(k=>k!==kind)].slice(0,5);save();
}
export function recordSizes(words){
  const s=load();
  for(const w of words||[]){const b=Math.round((w.size||10)/2)*2;s.sizes[b]=(s.sizes[b]||0)+1;}
  save();
}
// A click that landed this far (in points) from the chosen word still
// worked: widen future tolerance a little, bounded.
export function recordClickDistance(d){
  if(!Number.isFinite(d)||d<0)return;
  const s=load();s.clickDist.push(Math.round(d));s.clickDist=s.clickDist.slice(-60);save();
}
export function clickToleranceScale(){
  const s=load();if(s.clickDist.length<4)return 1;
  const sorted=[...s.clickDist].sort((a,b)=>a-b);
  const p80=sorted[Math.floor(sorted.length*.8)]||0;
  return Math.min(1.6,Math.max(1,1+p80/120));
}
// Word corrections: only short alphabetic words, never numbers/IDs.
const safeWord=w=>typeof w==='string'&&w.length>=2&&w.length<=24&&!/\d/u.test(w);
export function recordCorrection(wrong,right){
  if(!safeWord(wrong)||!safeWord(right)||wrong===right)return;
  const s=load();normaliseCorrections(s,Date.now());
  const keys=Object.keys(s.corrections);
  if(keys.length>=200&&!(wrong in s.corrections)){
    const oldest=keys.sort((a,b)=>s.corrections[a].at-s.corrections[b].at)[0];
    delete s.corrections[oldest];
  }
  s.corrections[wrong]={to:right,at:Date.now()};s.confCorrected++;save();
}
export function recordOcr(words){
  const s=load();s.ocrPages++;s.ocrWords+=words.length;save();
}
export function recordAccepted(){const s=load();s.confAccepted++;save();}
// Confidence threshold adapts: many corrections -> demand more;
// mostly accepted -> trust a little more. Bounded 35..70.
export function ocrConfidenceThreshold(){
  const s=load();const total=s.confAccepted+s.confCorrected;
  if(total<5)return 45;
  const bad=s.confCorrected/total;
  return Math.round(Math.min(70,Math.max(35,40+bad*50)));
}
// Apply learned corrections to freshly recognised words.
export function applyCorrections(words){
  const s=load();const now=Date.now();
  let fixed=0,touched=false;
  if(normaliseCorrections(s,now))touched=true;
  for(const w of words){
    const entry=s.corrections[w.text];
    if(entry&&entry.to!==w.text){
      w.rawText=w.text;w.text=entry.to;w.learned=true;fixed++;
      // Last use restarts the 30-day expiry; persist at most daily.
      if(now-entry.at>24*60*60*1000){entry.at=now;touched=true;}
    }
  }
  if(touched)save();
  return fixed;
}
// Diagnose why a page did not recognise, from anonymous page signals.
// Returns {kind, he, action} — plain Hebrew for the user, and which
// fallback to try automatically.
export function diagnose({hasText,wordCount,meanConf,inkRatio,contrast,rotated}={}){
  if(hasText&&wordCount>0)return null;
  if(rotated)return{kind:'rotated',action:'rotate',
    he:'העמוד נראה מסובב, אז המילים לא נקראו. מנסה לזהות אותו מסובב בחזרה.'};
  if(!hasText&&(inkRatio??1)<0.002)return{kind:'blank',action:'manual',
    he:'בעמוד הזה כמעט אין דיו — נראה ריק או סריקה חלשה מאוד. אפשר לסמן אזור ידנית.'};
  if(!hasText&&(contrast??1)<0.25)return{kind:'low-contrast',action:'contrast',
    he:'הסריקה חלשה והניגודיות נמוכה, לכן לא זוהו מילים. מגביר ניגודיות ומנסה שוב.'};
  if(!hasText&&(meanConf??100)<35)return{kind:'low-confidence',action:'contrast',
    he:'הטקסט סרוק אבל מטושטש, והזיהוי לא בטוח. מחדד את התמונה ומנסה שוב.'};
  if(!hasText)return{kind:'image-text',action:'ocr',
    he:'אין בעמוד שכבת טקסט — הטקסט הוא תמונה סרוקה. מזהה אותיות מקומית במכשיר.'};
  return{kind:'skipped-lines',action:'ocr',
    he:'חלק מהשורות לא נקראו משכבת הטקסט. משלים בזיהוי אותיות מקומי.'};
}
export function learningSummary(){
  const s=load();
  return{pages:s.pages,docs:s.docs,edits:s.edits,ocrPages:s.ocrPages,
    ocrWords:s.ocrWords,corrections:Object.keys(s.corrections).length,correctionTtlDays:30,
    failures:s.failures,tolerance:clickToleranceScale(),
    threshold:ocrConfidenceThreshold()};
}
