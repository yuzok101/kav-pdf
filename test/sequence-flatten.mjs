import assert from 'node:assert/strict';
import * as pdf from 'mupdf';
import {wordAt,pageWords,replaceAtGeometry,replaceFlattened,sanitizeOutput,visual} from '../src/engine.mjs';

// Yoni 2027-01-01: official framed form, after two edits clicking a word
// gave "לא נמצאה מילה קריאה במקום הזה" and no word could be chosen.
// Root cause: an edit that falls back to flattening leaves the page as
// a picture plus only the new line as text; the anti-OCR guard then
// treated that sparse text as a full text layer and dead-ended clicks
// on the pictured words. The editor now flags flattened pages (and
// sparse text layers) so those clicks go to OCR. This test proves the
// engine side: 9 sequential edits on a framed official-style form,
// including a flatten in the middle and scan rewrites after it, with
// sanitizeOutput after every edit exactly like the worker.
const load=async n=>Buffer.from((await import(`../src/fonts/${n}.mjs`)).default,'base64');
const fontSet={sans:await load('NotoSansHebrew-Regular'),sansBold:await load('NotoSansHebrew-Bold'),
 serif:await load('NotoSerifHebrew-Regular'),serifBold:await load('NotoSerifHebrew-Bold'),
 latin:await load('NotoSans-Regular'),latinBold:await load('NotoSans-Bold'),
 latinSerif:await load('NotoSerif-Regular'),latinSerifBold:await load('NotoSerif-Bold')};
const fonts={B:new pdf.Font('KavHebBold',fontSet.sansBold),R:new pdf.Font('KavHeb',fontSet.sans),D:new pdf.Font('KavLatin',fontSet.latin)};
const W=595,H=842,num=v=>Number(v.toFixed(3));
const widthOf=(str,size,tag)=>size*[...visual(str)].reduce((a,c)=>a+fonts[tag].advanceGlyph(fonts[tag].encodeCharacter(c)),0);
function draw(str,right,baseline,size=11,tag='R'){
  const vis=visual(str),w=widthOf(str,size,tag);
  const enc=[...vis].map(ch=>fonts[tag].encodeCharacter(ch).toString(16).padStart(4,'0')).join('');
  return {content:`BT /${tag} ${size} Tf 1 0 0 -1 ${num(right-w)} ${baseline} Tm <${enc}> Tj ET\n`,
          box:[right-w,baseline-size,right,baseline+3],baseline};
}
function buildOfficial(){
  const doc=new pdf.PDFDocument();
  const res=doc.newDictionary(),fd=doc.newDictionary();
  for(const [t,f] of Object.entries(fonts))fd.put(t,doc.addFont(f));
  res.put('Font',fd);
  let c=`q 1 0 0 -1 0 ${H} cm\n0 0 0 rg\n`;
  c+=draw('אישור רישום לדוגמה',380,110,16,'B').content;
  const fields=[];
  const frames=[[60,140,535,290],[60,310,535,420],[60,440,535,580]];
  const rows=[
   [['מספר רכב','2719761'],['סוג רכב','פרטי נוסעים'],['תוצר','יצרן לדוגמה'],['שנת ייצור','2017']],
   [['מספר זהות','123456782'],['שם מלא','ישראל דוגמה']],
   [['תאריך','21/12/2026'],['שעה','10:43:05'],['מספר אסמכתא','10236014']],
  ];
  frames.forEach(([x0,y0,x1,y1],fi)=>{
    c+=`q 1 1 1 rg ${x0} ${y0} ${x1-x0} ${y1-y0} re f Q\n`;
    c+=`q 0.2 0.2 0.8 RG 1 w ${x0} ${y0} ${x1-x0} ${y1-y0} re S Q\n`;
    c+=draw(['פרטי רכב','פרטי מוכר','פרטי עסקה'][fi],x1-14,y0+24,11,'B').content;
    rows[fi].forEach(([label,value],ri)=>{
      const base=y0+54+ri*28;
      c+=`q ${x0+4} ${y0+4} ${x1-x0-8} ${y1-y0-8} re W n\n`;
      c+=draw(label+' :',x1-14,base,11,'R').content;
      const val=draw(value,x1-130,base,11,/^[\d/:]+$/.test(value)?'D':'R');
      c+=val.content+'Q\n';
      fields.push({label,value,box:val.box,baseline:base});
    });
  });
  c+='Q\n';
  doc.insertPage(-1,doc.addPage([0,0,W,H],0,res,c));
  const bytes=Uint8Array.from(doc.saveToBuffer({incremental:'no',garbage:2,compress:'yes'}).asUint8Array());
  doc.destroy();
  return {bytes,fields};
}
const reader=async bytes=>{const d=new pdf.PDFDocument(bytes);try{const a=[];
  for(let i=0;i<d.countPages();i++){const p=d.loadPage(i);
    a.push(p.toStructuredText('preserve-whitespace').asText());p.destroy();}
  return a;}finally{d.destroy();}};
const {bytes,fields}=buildOfficial();
let work=bytes;
assert.ok(pageWords(work,0).length>=40,'official page starts with a full text layer');
async function edit(field,repl,label,{forceFlat=false,scan=false}={}){
  const cx=(field.box[0]+field.box[2])/2,cy=field.baseline-4;
  const hit=scan?null:wordAt(work,0,cx,cy);
  if(!scan)assert.ok(hit,`${label}: word selectable before edit`);
  const opts={page:0,box:hit?.box??field.box,baseline:hit?.baseline??field.baseline,
    size:hit?.size??11,oldText:scan?null:hit.logicalWord,newText:repl,
    rtl:hit?.rtlLine??true,fontBytes:fontSet.sans,fallbackBytes:fontSet.latin,fontSet};
  let r=forceFlat?{ok:false,reason:'forced'}:await replaceAtGeometry(work,opts,reader);
  if(!r.ok)r=await replaceFlattened(work,opts,reader);
  assert.equal(r.ok,true,`${label}: edit ok (${r.reason})`);
  work=sanitizeOutput(r.output);
  return r.kind;
}
// 1-2: ordinary geometry edits, like Yoni's first two changes.
assert.equal(await edit(fields[0],'2719762','edit1 number'),'geometry');
assert.equal(await edit(fields[4],'987654321','edit2 id'),'geometry');
assert.ok(pageWords(work,0).length>=40,'text layer still full after geometry edits');
// 3: an edit that falls back to flattening (the official-doc path).
assert.equal(await edit(fields[1],'מסחרי','edit3 flatten',{forceFlat:true}),'flattened');
const sparse=pageWords(work,0);
assert.ok(sparse.length<25,`flattened page has sparse text (${sparse.length} words) — editor must OCR, not dead-end`);
assert.equal(wordAt(work,0,(fields[2].box[0]+fields[2].box[2])/2,fields[2].baseline-4),null,
  'pictured word is not in the text layer after flatten (OCR territory)');
// 4-9: scan rewrites on the pictured fields keep working, one by one.
await edit(fields[2],'יצרן אחר','edit4 scan maker',{scan:true});
await edit(fields[3],'2018','edit5 scan year',{scan:true});
await edit(fields[5],'משה כהן','edit6 scan name',{scan:true});
await edit(fields[6],'22/12/2026','edit7 scan date',{scan:true});
await edit(fields[7],'11:00:00','edit8 scan time',{scan:true});
await edit(fields[8],'20304050','edit9 scan ref',{scan:true});
const text=(await reader(work))[0];
for(const want of ['20304050'])assert.ok(text.includes(want),'final text has '+want);
console.log('PASS sequence-flatten: framed official form, 2 geometry edits, flatten leaves sparse text (OCR territory, no dead end), 6 further scan edits all succeed');
