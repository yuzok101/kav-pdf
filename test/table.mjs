import assert from 'node:assert/strict';
import * as pdf from 'mupdf';
import {mkdir,writeFile} from 'node:fs/promises';
import {wordAt,render,visual} from '../src/engine.mjs';

// Yoni: clicking a word inside a table opened the signature instead of
// word editing. Fixture: Hebrew table with cell borders, words, a date
// and numbers, tight rows, plus a signature image below the table.
const load=async name=>Buffer.from((await import(`../src/fonts/${name}.mjs`)).default,'base64');
const sans=await load('NotoSansHebrew-Regular'),sansBold=await load('NotoSansHebrew-Bold'),latin=await load('NotoSans-Regular');
const num=v=>Number(v.toFixed(3));const W=595,H=842;
const fonts={B:new pdf.Font('KavHebBold',sansBold),R:new pdf.Font('KavHeb',sans),D:new pdf.Font('KavLatin',latin)};
const doc=new pdf.PDFDocument();
const res=doc.newDictionary(),fd=doc.newDictionary(),xo=doc.newDictionary();
for(const [tag,f] of Object.entries(fonts))fd.put(tag,doc.addFont(f));
// signature scribble image below the table
const pix=new pdf.Pixmap(pdf.ColorSpace.DeviceRGB,[0,0,420,150],false);pix.clear(255);
const px=pix.getPixels();
for(let t=0;t<=1;t+=.002){const x=Math.round(10+t*400),y=Math.round(75+Math.sin(t*Math.PI*5)*45);
 for(let dy=-2;dy<=2;dy++)for(let dx=-2;dx<=2;dx++){const X=x+dx,Y=y+dy;if(X<0||Y<0||X>=420||Y>=150)continue;const i=(Y*420+X)*3;px[i]=20;px[i+1]=30;px[i+2]=120;}}
xo.put('Sig',doc.addImage(new pdf.Image(pix)));
res.put('Font',fd);res.put('XObject',xo);
const text=(str,right,baseline,size=14,tag='R')=>{
  const glyphs=[...visual(str)].map(c=>fonts[tag].encodeCharacter(c));
  const w=size*glyphs.reduce((a,g)=>a+fonts[tag].advanceGlyph(g),0);
  const enc=glyphs.map(g=>g.toString(16).padStart(4,'0')).join('');
  return `BT /${tag} ${size} Tf 1 0 0 -1 ${num(right-w)} ${baseline} Tm <${enc}> Tj ET\n`;
};
// Table: x 70..525, rows y 200..320 (4 rows of 30), cols at 70,220,370,525
let c=`q 1 0 0 -1 0 ${H} cm\n0 0 0 rg\n`;
c+=text('טבלת תשלומים',525,150,20,'B');
const rows=[['שם','תאריך','סכום'],['ישראל ישראלי','06/10/2026','1500'],['מרים כהן','07/10/2026','2750'],['דוד לוי','08/10/2026','900']];
rows.forEach((row,r)=>{
  const base=222+r*30;
  c+=text(row[0],515,base,14,r?'R':'B');
  c+=text(row[1],360,base,14,'D');
  c+=text(row[2],210,base,14,'D');
});
c+=text('בברכה,',525,560);
c+='Q\nq 0 0 0 RG 1 w\n';
for(let r=0;r<=4;r++)c+=`70 ${H-(200+r*30)} m 525 ${H-(200+r*30)} l S\n`;
for(const x of [70,220,370,525])c+=`${x} ${H-200} m ${x} ${H-320} l S\n`;
c+='Q\n';
c+=`q 180 0 0 64 70 ${H-664} cm /Sig Do Q\n`;
doc.insertPage(-1,doc.addPage([0,0,W,H],0,res,c));
const bytes=Uint8Array.from(doc.saveToBuffer({incremental:'no',garbage:2,compress:'yes'}).asUint8Array());
for(const f of Object.values(fonts))f.destroy();doc.destroy();
const out='/home/hatch/workspace/kav-pdf-qa/shots10';
await mkdir(out,{recursive:true});
await writeFile(out+'/table-fixture.pdf',bytes);
await writeFile(out+'/table-before.png',render(bytes,0));
// Click a word in a cell, a date, and a number.
const w1=wordAt(bytes,0,470,248);
assert.ok(w1,'word in table cell: '+JSON.stringify(w1));
assert.ok((w1.logicalWord??w1.word).includes('ישראל'),'cell word: '+(w1.logicalWord??w1.word));
const w2=wordAt(bytes,0,300,278);
assert.ok(w2&&(w2.logicalWord??w2.word).includes("07/10/2026"),'cell date: '+JSON.stringify(w2?.logicalWord??w2?.word));
assert.ok(w2.isDate,'date recognised in table');
const w3=wordAt(bytes,0,185,278);
assert.ok(w3&&(w3.logicalWord??w3.word).includes('2750'),'cell number: '+JSON.stringify(w3?.logicalWord??w3?.word));
console.log('PASS table: word/date/number inside bordered cells recognised for editing');
