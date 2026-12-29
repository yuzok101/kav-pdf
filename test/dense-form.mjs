import assert from 'node:assert/strict';
import * as pdf from 'mupdf';
import {mkdir,writeFile} from 'node:fs/promises';
import {wordAt,pageWords,replaceFlattened,visual,render} from '../src/engine.mjs';

// Yoni 2026-12-29: 7-page dense form/table, small text, click on a word got
// "לא נמצאה מילה קריאה במקום הזה" even zoomed in, document tiny on desktop.
// Fixture mirrors that structure (no personal data): 7 A4 pages, dense
// bordered table, 8.5pt text split into separate Tj fragments with small
// gaps, dates/numbers, and page 7 as a scanned image with NO text layer.
const load=async name=>Buffer.from((await import(`../src/fonts/${name}.mjs`)).default,'base64');
const sans=await load('NotoSansHebrew-Regular'),sansBold=await load('NotoSansHebrew-Bold'),latin=await load('NotoSans-Regular');
const num=v=>Number(v.toFixed(3));const W=595,H=842;
const fonts={B:new pdf.Font('KavHebBold',sansBold),R:new pdf.Font('KavHeb',sans),D:new pdf.Font('KavLatin',latin)};
const widthOf=(str,size,tag)=>size*[...visual(str)].reduce((a,c)=>a+fonts[tag].advanceGlyph(fonts[tag].encodeCharacter(c)),0);
// Draw right-aligned, split into 2-3 fragments (separate BT/Tm, 0.9pt gaps),
// like real form generators. Returns the word box [x0,y0,x1,y1].
function drawSplit(str,right,baseline,size=8.5,tag='R'){
  const vis=[...visual(str)];
  const chunks=[];const n=vis.length>5?3:2;
  for(let i=0;i<n;i++)chunks.push(vis.slice(Math.floor(i*vis.length/n),Math.floor((i+1)*vis.length/n)).join(''));
  const widths=chunks.map(c=>size*[...c].reduce((a,ch)=>a+fonts[tag].advanceGlyph(fonts[tag].encodeCharacter(ch)),0));
  const total=widths.reduce((a,b)=>a+b,0)+0.9*(n-1);
  let x=right-total,out='';
  chunks.forEach((c,i)=>{
    const enc=[...c].map(ch=>fonts[tag].encodeCharacter(ch).toString(16).padStart(4,'0')).join('');
    out+=`BT /${tag} ${size} Tf 1 0 0 -1 ${num(x)} ${baseline} Tm <${enc}> Tj ET\n`;
    x+=widths[i]+0.9;
  });
  return {content:out,box:[right-total,baseline-size,right,baseline+size*0.3],baseline,size};
}

// Insurance-form style: logical-order glyphs with a -1 text matrix, so
// MuPDF reports the line direction as (-1,0) like real RTL generators.
function drawRtl(str,right,baseline,size=14,tag='B'){
  const enc=[...str].map(c=>fonts[tag].encodeCharacter(c).toString(16).padStart(4,'0')).join('');
  const w=widthOf(str,size,tag);
  return {content:`BT /${tag} ${size} Tf -1 0 0 -1 ${num(right)} ${baseline} Tm <${enc}> Tj ET\n`,
          box:[right-w,baseline-size,right,baseline+size*0.3],baseline,size};
}
export const DENSE={targetWord:'יעדבדיקה',scanWord:'מילהסרוקה',insName:'דוגמה',insId:'123456782'};
export async function buildDenseFixture(){
  const doc=new pdf.PDFDocument();
  const resources=(xo)=>{
    const res=doc.newDictionary(),fd=doc.newDictionary();
    for(const [tag,f] of Object.entries(fonts))fd.put(tag,doc.addFont(f));
    res.put('Font',fd);if(xo)res.put('XObject',xo);return res;
  };
  const cols=[50,175,300,420,545]; // left..right boundaries
  const heads=['שם מלא','תאריך','סכום','סטטוס'];
  const names=['ישראל ישראלי','מרים כהן','דוד לוי','רחל אברהם','משה פרץ','אסתר חדד','יעקב שלום','חנה ביטון'];
  const stats=['מאושר','ממתין','שולם','בבדיקה','מאושר','ממתין','שולם','בבדיקה'];
  let target=null,ins=null;
  for(let page=0;page<6;page++){
    if(page===1){
      // Insurance beneficiary table, big bold RTL text, filled + empty cells.
      let c=`q 1 0 0 -1 0 ${H} cm\n0 0 0 rg\n`;
      c+=drawSplit('בקשה להגדלת סכום הביטוח',545,90,17,'B').content;
      c+=drawSplit('פרטי המוטב',545,140,15,'B').content;
      c+=drawSplit('שם מלא',535,175,13,'B').content;
      c+=drawSplit('מספר זהות',285,175,13,'B').content;
      const nm=drawSplit('ישראל '+DENSE.insName,535,215,14,'R');c+=nm.content;
      const id=drawSplit(DENSE.insId,285,215,14,'D');c+=id.content;
      c+=drawSplit('כתובת',535,255,13,'B').content;
      c+=drawSplit('טלפון',285,255,13,'B').content;
      // empty cells under כתובת/טלפון; paragraph lines below
      c+=drawSplit('המבוטח מצהיר כי הפרטים נכונים ומלאים',545,340,12,'R').content;
      c+=drawSplit('חתימת המבוטח',545,420,12,'R').content;
      const rtlLine=drawRtl('שורתכיוון',545,470,13,'B');c+=rtlLine.content;
      c+='Q\nq 0 0 0 RG 0.8 w\n';
      for(const y of [120,155,190,230,270,310])c+=`50 ${H-y} m 545 ${H-y} l S\n`;
      for(const x of [50,300,545])c+=`${x} ${H-120} m ${x} ${H-310} l S\n`;
      c+='Q\n';
      ins={page:1,rtlBox:rtlLine.box,nameBox:nm.box,nameWordBox:[nm.box[0],nm.box[1],nm.box[0]+widthOf(DENSE.insName,14,'R'),nm.box[3]],idBox:id.box,baseline:215};
      doc.insertPage(-1,doc.addPage([0,0,W,H],0,resources(),c));
      continue;
    }
    let c=`q 1 0 0 -1 0 ${H} cm\n0 0 0 rg\n`;
    c+=drawSplit('טופס בקשה',545,60,15,'B').content;
    c+=drawSplit('תאריך הגשה',545,82,9,'R').content;
    const top=100,rowH=15,rows=32;
    heads.forEach((h,i)=>{c+=drawSplit(h,cols[4-i]-6,top+11,8.5,'B').content;});
    for(let r=0;r<rows;r++){
      const base=top+(r+1)*rowH+11;
      const name=(page===0&&r===5)?DENSE.targetWord:names[(r+page)%names.length];
      const d=drawSplit(name,cols[4]-6,base,8.5,'R');c+=d.content;
      if(page===0&&r===5)target={page:0,box:d.box,baseline:base,word:DENSE.targetWord};
      c+=drawSplit(`0${(r%9)+1}/12/2026`,cols[3]-6,base,8.5,'D').content;
      c+=drawSplit(String(100+r*37+page),cols[2]-6,base,8.5,'D').content;
      c+=drawSplit(stats[(r+page)%stats.length],cols[1]-6,base,8.5,'R').content;
    }
    c+='Q\nq 0 0 0 RG 0.6 w\n';
    for(let r=0;r<=rows+1;r++)c+=`${cols[0]} ${H-(top+r*rowH)} m ${cols[4]} ${H-(top+r*rowH)} l S\n`;
    for(const x of cols)c+=`${x} ${H-top} m ${x} ${H-(top+(rows+1)*rowH)} l S\n`;
    c+='Q\n';
    doc.insertPage(-1,doc.addPage([0,0,W,H],0,resources(),c));
  }
  // Page 7: scanned image only, no text layer.
  const scanDoc=new pdf.PDFDocument();
  const sres=scanDoc.newDictionary(),sfd=scanDoc.newDictionary();
  for(const [tag,f] of Object.entries(fonts))sfd.put(tag,scanDoc.addFont(f));
  sres.put('Font',sfd);
  let sc=`q 1 0 0 -1 0 ${H} cm\n0 0 0 rg\n`;
  sc+=drawSplit('מסמך סרוק',545,90,16,'B').content;
  const sw=drawSplit(DENSE.scanWord,545,160,14,'R');sc+=sw.content;
  sc+=drawSplit('שורה נוספת בסריקה 123',545,200,12,'R').content+'Q\n';
  scanDoc.insertPage(-1,scanDoc.addPage([0,0,W,H],0,sres,sc));
  const spage=scanDoc.loadPage(0);
  const pix=spage.toPixmap(pdf.Matrix.scale(2,2),pdf.ColorSpace.DeviceRGB,false,false);
  const xo=doc.newDictionary();xo.put('Scan',doc.addImage(new pdf.Image(pix)));
  const scanContent=`q ${W} 0 0 ${H} 0 0 cm /Scan Do Q\n`;
  doc.insertPage(-1,doc.addPage([0,0,W,H],0,resources(xo),scanContent));
  const bytes=Uint8Array.from(doc.saveToBuffer({incremental:'no',garbage:2,compress:'yes'}).asUint8Array());
  pix.destroy();spage.destroy();scanDoc.destroy();doc.destroy();
  return {bytes,meta:{target,ins,scan:{page:6,box:sw.box,baseline:160,word:DENSE.scanWord,size:14},pages:7}};
}
if(import.meta.url===`file://${process.argv[1]}`&&process.argv.includes('--write')){
  const {bytes,meta}=await buildDenseFixture();
  const out='/home/hatch/workspace/kav-pdf-qa/shots10';
  await mkdir(out,{recursive:true});
  await writeFile(out+'/dense-fixture.pdf',bytes);
  await writeFile(out+'/dense-meta.json',JSON.stringify(meta,null,1));
  await writeFile(out+'/dense-page1.png',render(bytes,0));
  console.log('wrote dense fixture',bytes.length,'target',meta.target,'scan',meta.scan);
  for(const f of Object.values(fonts))f.destroy();
}else if(import.meta.url===`file://${process.argv[1]}`){
  const {bytes,meta}=await buildDenseFixture();
  const t=meta.target,cx=(t.box[0]+t.box[2])/2,cy=(t.box[1]+t.box[3])/2;
  const wordOf=h=>h?.logicalWord??h?.word??'';
  // Exact click, then imprecise clicks that used to refuse: below the glyph
  // box (cell padding), above it, left of it in the empty cell area, and
  // between two dense rows (nearest row must win).
  for(const [label,x,y] of [
    ['exact',cx,cy],
    ['below glyphs in cell',cx,t.box[3]+1.5],
    ['above glyphs in cell',cx,t.box[1]-1.5],
    ['left in empty cell',t.box[0]-22,cy],
    ['right past word',t.box[2]+10,cy],
    ['diagonal near',t.box[2]+8,t.box[3]+1.5],
  ]){
    const hit=wordAt(bytes,0,x,y);
    assert.ok(hit&&wordOf(hit).includes(DENSE.targetWord),`${label} click (${x},${y}): ${JSON.stringify(hit&&wordOf(hit))}`);
  }
  // Click midway between target row and the row below, closer to target.
  const between=wordAt(bytes,0,cx,t.box[3]+1.2);
  assert.ok(between&&wordOf(between).includes(DENSE.targetWord),'between rows nearest: '+wordOf(between));
  // Insurance RTL table (dir -1,0): name + ID cells clickable, exact and near.
  const ins=meta.ins;
  const nameHit=wordAt(bytes,1,(ins.nameWordBox[0]+ins.nameWordBox[2])/2,ins.baseline-5);
  assert.ok(nameHit&&wordOf(nameHit).includes(DENSE.insName),'insurance name cell: '+JSON.stringify(nameHit&&wordOf(nameHit)));
  const nameNear=wordAt(bytes,1,ins.nameBox[2]+18,ins.baseline+8);
  assert.ok(nameNear,'insurance name near click');
  const idHit=wordAt(bytes,1,(ins.idBox[0]+ins.idBox[2])/2,ins.baseline-5);
  assert.ok(idHit&&wordOf(idHit).includes(DENSE.insId),'insurance ID cell: '+JSON.stringify(idHit&&wordOf(idHit)));
  assert.ok(pageWords(bytes,1).length>=8,'insurance hover words');
  // Regression: a line emitted with direction (-1,0) is clickable too.
  const rtlHit=wordAt(bytes,1,(ins.rtlBox[0]+ins.rtlBox[2])/2,465);
  assert.ok(rtlHit&&wordOf(rtlHit).includes('שורתכיוון'),'RTL-dir line clickable: '+JSON.stringify(rtlHit&&wordOf(rtlHit)));
  // Far click in empty margin still finds nothing (no random word).
  assert.equal(wordAt(bytes,0,297,760),null,'far empty click must not invent a word');
  // Hover candidates exist for the dense page, none on the scanned page.
  const words=pageWords(bytes,0);
  assert.ok(words.length>100,'hover words: '+words.length);
  assert.ok(words.some(w=>(w.logicalWord??'').includes(DENSE.targetWord)),'hover includes target');
  assert.equal(pageWords(bytes,6).length,0,'scanned page has no text words');
  assert.equal(wordAt(bytes,6,(meta.scan.box[0]+meta.scan.box[2])/2,155),null,'scanned click: no text layer');
  // Scanned rewrite without OCR: paint the area out and write the new text
  // in the same place/size; page count and other pages untouched.
  const reader=async b=>{
    const d=new pdf.PDFDocument(b);const out=[];
    try{for(let i=0;i<d.countPages();i++){const p=d.loadPage(i);out.push(p.toStructuredText().asText());p.destroy();}}
    finally{d.destroy();}
    return out;
  };
  const flat=await replaceFlattened(bytes,{page:6,box:meta.scan.box,oldText:null,newText:'מילהחדשה',
    size:14,baseline:160,rtl:true,fontBytes:sans,fallbackBytes:latin},reader);
  assert.ok(flat.ok,'scan rewrite: '+JSON.stringify(flat.reason));
  const texts=await reader(flat.output);
  assert.equal(texts.length,7,'still 7 pages');
  assert.ok(texts[6].includes('מילהחדשה')||texts[6].includes(visual('מילהחדשה')),'new scan text extractable: '+texts[6]);
  assert.ok(texts[0].includes(DENSE.targetWord)||texts[0].includes(visual(DENSE.targetWord)),'page 1 untouched');
  console.log('PASS dense-form: imprecise clicks pick nearest small word in dense 7-page table; scanned page rewrites without refusal');
  for(const f of Object.values(fonts))f.destroy();
}
