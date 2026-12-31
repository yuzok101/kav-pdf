const ordinal={ראשון:1,ראשונה:1,שני:2,שנייה:2,שלישי:3,שלישית:3,רביעי:4,רביעית:4,חמישי:5,חמישית:5,אחרון:-1,אחרונה:-1};
const vocab='[1-9][0-9]?|ראשונ[ה]?|ראשון|שני(?:יה)?|שלישי(?:ת)?|רביעי(?:ת)?|חמישי(?:ת)?|אחרונ[ה]?|אחרון';
const pageRE=new RegExp(`(?:^|\\s)(?:ב?ה?עמוד)\\s+ה?(${vocab})(?=$|\\s|[.,!?])`,'gu');
const verbs={replace:'החלף|תחליף|תשנה|שנה|שני|עדכן|תעדכן|תחליפי', add:'כתוב|תכתוב|כתבי|הוסף|תוסיף|הוסיפי', image:'הוסף|תוסיף|הוסיפי|שים|תשים|שימי|מקם', move:'העבר|תעביר|העבירי|הזז|תזיז|הזיזי', omit:'מחק|תמחק|מחקי|השמט|תשמיט|השמיטי', split:'חלץ|תחלץ|חלצי|פצל|תפצל|ייצא', merge:'מזג|תמזג|מזגי|אחד|תאחד|חבר', sign:'חתום|תחתום|צייר|תצייר',rotate:'סובב|תסובב|סובבי',duplicate:'שכפל|תשכפל|שכפלי'};
const starts=(s,k)=>new RegExp(`^(?:${verbs[k]})(?=\\s|$)`,'u').test(s);
const lookup=t=>/^\d+$/u.test(t)?Number(t):ordinal[t];
const extract=(s)=>{
  let parts=[], shell='', cursor=0;
  // Matching pairs only, with explicit boundaries so inner ASCII quotes (e.g. ש״ח) survive Hebrew quote marks.
  const quoted=/(?:׳([^׳]+)׳|“([^”]+)”|„([^”]+)”|«([^»]+)»|"([^"\n]+)"|'([^'\n]+)')/gu;
  for(const m of s.matchAll(quoted)){
    shell+=s.slice(cursor,m.index)+`§${parts.length}§`;parts.push(m.slice(1).find(v=>v!==undefined));cursor=m.index+m[0].length;
  }
  return {parts,shell:shell+s.slice(cursor)};
};
const fail=(question,kind='clarify')=>({ok:false,kind,question});
const cleaned=s=>s.replace(/^(?:בבקשה\s+|אפשר\s+|נא\s+)/u,'').replace(/[.!?]+$/u,'').trim();
const marker=/^\s*[,;]?\s*(?:(?:ו?באותו עמוד)\s+)?(?:(?:ו?אז|ואחר כך|ולאחר מכן)\s+)?/u;
const commands=s=>s.split(/\s*;\s*|,\s*(?=(?:ו?באותו עמוד|ו?אז|ואחר כך|ולאחר מכן|ו?(?:החלף|תשנה|שנה|הוסף|תוסיף|שים|תשים|כתוב|תכתוב|מחק|תמחק|העבר|תעביר)\s))|\s+(?=(?:ואחר כך|ולאחר מכן|ואז)\s)|\s+ו(?=(?:החלף|תשנה|שנה|הוסף|תוסיף|שים|תשים|כתוב|תכתוב|מחק|תמחק|העבר|תעביר)\s)/u);
function loc(s){return {horizontal:/ימי[ןנ]/u.test(s)?'right':/שמאל/u.test(s)?'left':null,vertical:/למעלה|עליון/u.test(s)?'top':/למטה|תחתון/u.test(s)?'bottom':null};}
function range(s){const tail=s.match(/(?:ה?עמודים|טווח)\s+([\d\s,–-]+)$/u)?.[1]?.trim();if(!tail)return null; const items=[];for(const tok of tail.split(/\s*,\s*/u)){const m=tok.match(/^(\d{1,2})(?:\s*[-–]\s*(\d{1,2}))?$/u);if(!m)return null;const a=+m[1],b=+(m[2]??a);if(a<1||b<a||b-a>7)return null;for(let i=a;i<=b;i++)items.push(i);}return items;}
export function interpret(text,count){
 if(typeof text!=='string'||text.length>800||!Number.isInteger(count)||count<1)return fail('פתחו מסמך והזינו הוראה קצרה.');
 if(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069§]/u.test(text))return fail('ההוראה מכילה תווים שלא ניתן לאמת. נסחו אותה מחדש.');
 const {parts,shell}=extract(text.trim()); const units=commands(shell);
 if(units.length>4)return fail('אפשר לבקש עד ארבע פעולות קצרות יחד.');
 let order=Array.from({length:count},(_,i)=>i),last=null,changedOrder=false;const steps=[];
 for(const unit of units){
   const same=/באותו עמוד/u.test(unit);const follow=/^\s*(?:ו?אז|ואחר כך|ולאחר מכן)\s/u.test(unit);let s=cleaned(unit.replace(marker,'').replace(/^ו(?=החלף|תשנה|שנה|הוסף|תוסיף|שים|תשים|כתוב|תכתוב|מחק|תמחק|העבר|תעביר)/u,''));
   if(/^(?:העתק|תעתיק|חלץ|תחלץ|גרור|תגרור)\b/u.test(s)&&/חתימ/u.test(s)||/חתימ/u.test(s)&&/העתק|תעתיק|חלץ|תחלץ|גרור|תגרור/u.test(s))return fail('אי אפשר להעתיק חתימה ממסמך. אפשר לצייר חתימה משלכם.', 'unsupported');
   if(/(?:שלח|תשלח|שתף|תשתף|השחר|תשחיר|פרוץ|תפרוץ|סיסמה|תתרגם|תרגם|OCR|החלף הכול|החלף הכל)/iu.test(s))return fail('חלק בהוראה אינו נתמך. לא תבוצע אף פעולה מתוכה.', 'unsupported');
   const refs=[...s.matchAll(pageRE)].map(x=>lookup(x[1]));
   const explicitOriginal=/(?:במקור|המקורי)/u.test(s), explicitCurrent=/(?:הנוכחי|עכשיו|בסדר החדש)/u.test(s);
   if(changedOrder&&refs.length&&!explicitOriginal&&!explicitCurrent&&!same)return fail('מספר העמוד השתנה במהלך התוכנית. האם לבחור לפי הסדר המקורי או לפי הסדר החדש?');
   const locate=n=>n===-1?(explicitOriginal?count-1:order.at(-1)):(explicitOriginal?(n<=count?n-1:undefined):order[n-1]);
   if(refs.some(n=>!order.includes(locate(n))))return fail('העמוד שציינתם אינו זמין בסדר שנבחר.');
   if(same&&(last===null||refs.length))return fail('לא ברור לאיזה עמוד מתייחסת ההוראה. ציינו עמוד אחד.');
   const page=same?last:refs.length?locate(refs[0]):(follow||steps.length)&&last!==null?last:count===1?0:null;
   const vals=[...s.matchAll(/§(\d+)§/gu)].map(x=>parts[+x[1]]);
   const pageLess=s.replace(pageRE,' ').replace(/^(?:ב?עמוד\s*|,\s*)/u,'').trim();
   const noRef=s.replace(pageRE,' ').replace(/(?:במקור|המקורי|הנוכחי|עכשיו|בסדר החדש)/gu,'').replace(/\s+/gu,' ').trim();
   if(starts(s,'replace')||starts(pageLess,'replace')){
     const v=`(?:${verbs.replace})`;
     const exact=new RegExp(`^${v}\\s+(?:את\\s+)?§\\d+§\\s+(?:[בל]\\s*|במקום\\s+|לנוסח\\s+)§\\d+§$`,'u');
     const title=new RegExp(`^${v}\\s+(?:את\\s+)?(?:ה?כותרת)(?:\\s+של)?\\s+[בל]\\s*§\\d+§$`,'u');
     if(vals.length===2&&exact.test(noRef))steps.push({kind:'replace',page,old:vals[0],replacement:vals[1]});
     else if(vals.length===1&&title.test(noRef)&&page!==null)steps.push({kind:'title',page,replacement:vals[0]});
     else return fail('כתבו את הטקסט הישן והחדש במירכאות. לכותרת אפשר לציין עמוד ואת הכותרת החדשה.');
   }else if((starts(s,'image')||starts(pageLess,'image'))&&/לוגו|תמונה/u.test(noRef)){
     if(vals.length||refs.length>1||!new RegExp(`^(?:${verbs.image})\\s+(?:את\\s+)?(?:ה?לוגו|ה?תמונה)(?:\\s+(?:למעלה|למטה|מימין|משמאל|בפינה|לימין|לשמאל|בצד|הימנית|השמאלית|העליונה|התחתונה))*$`,'u').test(noRef))return fail('בחרו תמונה ומיקום אחד ברור.');
     if(page===null)return fail('באיזה עמוד להניח את התמונה?');steps.push({kind:'image',page,...loc(noRef)});
   }else if(starts(s,'duplicate')&&new RegExp(`^(?:${verbs.duplicate})(?: את)?$`,'u').test(noRef)||starts(s,'add')&&new RegExp(`^(?:${verbs.add})\\s+עמוד ריק אחרי$`,'u').test(noRef)){
     if(page===null||refs.length!==1||vals.length||units.length!==1)return fail('ציינו עמוד אחד שממנו לבצע שכפול או שאחריו יתווסף עמוד ריק.');
     steps.push({kind:starts(s,'duplicate')?'duplicate':'blank',page});
   }else if(starts(s,'add')||starts(pageLess,'add')){
     const shape=new RegExp(`^(?:${verbs.add})\\s+(?:(?:טקסט|את הטקסט)\\s+)?§\\d+§(?:\\s+(?:למעלה|למטה|מימין|משמאל|בצד|הימני|השמאלי))*$`,'u');
     if(vals.length!==1||!shape.test(noRef))return fail('איזה טקסט להוסיף? כתבו אותו במירכאות.');
     if(page===null)return fail('באיזה עמוד להוסיף את הטקסט?');steps.push({kind:'add-text',page,text:vals[0],...loc(noRef)});
   }else if(starts(s,'move')){
     const dest=noRef.match(/(?:^|\s)(להתחלה|לראש|לסוף|למעלה|למטה|לפני|אחרי)$/u)?.[1];
     const shape=new RegExp(`^(?:${verbs.move})(?: את)?(?: (?:להתחלה|לראש|לסוף|למעלה|למטה|לפני|אחרי))$`,'u');
     if(page===null||!refs.length||!shape.test(noRef)||!dest||vals.length||refs.length!==(/לפני|אחרי/u.test(dest)?2:1))return fail('ציינו עמוד ויעד: להתחלה, לסוף, לפני או אחרי עמוד אחר.');
     const idx=order.indexOf(page), target=refs.length===2?locate(refs[1]):null;
     if(target===page)return fail('בחרו עמוד יעד אחר.');
     const remaining=order.filter(p=>p!==page);
     const at=dest==='לפני'?remaining.indexOf(target):dest==='אחרי'?remaining.indexOf(target)+1:dest==='למעלה'?Math.max(0,idx-1):dest==='למטה'?Math.min(remaining.length,idx+1):dest==='לסוף'?remaining.length:0;
     remaining.splice(at,0,page);if(remaining.every((p,i)=>p===order[i]))return fail('העמוד כבר נמצא במיקום הזה.');
     steps.push({kind:'reorder',page,order:remaining});order=remaining;changedOrder=true;
   }else if(starts(s,'rotate')){
     const shape=new RegExp(`^(?:${verbs.rotate})(?: את)?(?: (?:ימינה|שמאלה|לימין|לשמאל)(?: ב?90 מעלות)?| (?:ב?90 מעלות) (?:ימינה|שמאלה|לימין|לשמאל))?$`,'u');
     const side=/ימינה|לימין/u.test(noRef)?90:/שמאלה|לשמאל/u.test(noRef)?-90:0;
     if(vals.length||refs.length>1||!shape.test(noRef))return fail('ציינו עמוד וכיוון לסיבוב של 90 מעלות.');
     if(page===null||!side)return fail('באיזה עמוד ובאיזה כיוון לסובב, ימינה או שמאלה?');
     steps.push({kind:'rotate',page,turn:side});
   }else if(starts(s,'omit')){
     if(refs.length!==1||page===null||vals.length||!new RegExp(`^(?:${verbs.omit})(?: את)?$`,'u').test(noRef))return fail('ציינו עמוד אחד להשמטה מהעותק.');
     if(order.length===1)return fail('אי אפשר להשמיט את כל העמודים.');
     order=order.filter(p=>p!==page);steps.push({kind:'omit',page,order});changedOrder=true;
   }else if(starts(s,'split')){
     const r=range(s), ids=r?.map(locate)??(refs.length===1?[page]:[]);
     if(!new RegExp(`^(?:${verbs.split})\\s+(?:(?:את\\s+)?ה?עמודים\\s+[0-9, –-]+|(?:את\\s+)?ה?עמוד\\s+ה?(?:${vocab}))$`,'u').test(s)||!ids.length||ids.some(p=>!order.includes(p))||new Set(ids).size!==ids.length||vals.length)return fail('ציינו עמוד או טווח לחילוץ, למשל: חלץ עמודים 2–3.');
     steps.push({kind:'split',page:ids[0],order:ids});order=ids;changedOrder=true;
   }else if(starts(s,'merge')&&/^(?:מזג|תמזג|מזגי|אחד|תאחד|חבר)(?: את)? (?:הקבצים|מסמכים|קבצים|המסמכים|מסמך נוסף|קובץ נוסף)$/u.test(s)&&!vals.length){
     if(units.length>1)return fail('בחרו מיזוג כפעולה נפרדת.');steps.push({kind:'merge',page:null});
   }else if(starts(s,'sign')&&new RegExp(`^(?:${verbs.sign})(?:\\s+(?:חתימה|למעלה|למטה|מימין|משמאל))*$`,'u').test(noRef)&&!vals.length&&refs.length<=1){
     if(page===null)return fail('באיזה עמוד להניח את החתימה המצוירת?');steps.push({kind:'drawn-mark',page,...loc(noRef)});
   }else return fail('לא זוהתה פעולה נתמכת בחלק מההוראה. נסו אחת מהדוגמאות או בחרו כלי עריכה.','unsupported');
   last=steps.at(-1).page;
 }
 return {ok:true,steps};
}
