import assert from 'node:assert/strict';
import * as pdf from 'mupdf';
import {mkdir,writeFile} from 'node:fs/promises';
import {detectSignatures,signatureAt,signaturePreview,placeSignature} from '../src/signature.mjs';
import {render,visual,pixels} from '../src/engine.mjs';
import {readPdfText} from './read-pdf.mjs';

// Yoni: click the signature and copy it wherever he wants; the app must
// recognise a signature by itself. Fixture: official-looking letter with
// a logo image at the top (must NOT be picked), a signature image near
// בברכה at the bottom, and a second page with a freehand vector signature.
const load=async name=>Buffer.from((await import(`../src/fonts/${name}.mjs`)).default,'base64');
const sans=await load('NotoSansHebrew-Regular'),sansBold=await load('NotoSansHebrew-Bold'),latin=await load('NotoSans-Regular');
const num=v=>Number(v.toFixed(3));
const W=595,H=842;

function scribblePixmap(w,h,color){
  const pix=new pdf.Pixmap(pdf.ColorSpace.DeviceRGB,[0,0,w,h],false);
  pix.clear(255);
  const px=pix.getPixels();
  const plot=(x,y)=>{for(let dy=-2;dy<=2;dy++)for(let dx=-2;dx<=2;dx++){
    const X=Math.round(x+dx),Y=Math.round(y+dy);
    if(X<0||Y<0||X>=w||Y>=h)continue;const i=(Y*w+X)*3;
    px[i]=color[0];px[i+1]=color[1];px[i+2]=color[2];}};
  for(let t=0;t<=1.001;t+=.002){
    const x=10+t*(w-20),y=h/2+Math.sin(t*Math.PI*5)*h*.3*(1-t*.4)-t*h*.15;
    plot(x,y);
  }
  for(let t=0;t<=1.001;t+=.004)plot(20+t*(w-60),h*.78-t*h*.1);
  return pix;
}
function logoPixmap(w,h){
  const pix=new pdf.Pixmap(pdf.ColorSpace.DeviceRGB,[0,0,w,h],false);
  pix.clear(255);const px=pix.getPixels();
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
    const i=(y*w+x)*3;
    if(x<w*.45){px[i]=10;px[i+1]=85;px[i+2]=72;}
    else if(y<h*.5){px[i]=240;px[i+1]=180;px[i+2]=40;}
  }
  return pix;
}

function buildDoc(){
  const fonts={B:new pdf.Font('KavHebBold',sansBold),R:new pdf.Font('KavHeb',sans),D:new pdf.Font('KavLatin',latin)};
  const doc=new pdf.PDFDocument();
  const res=doc.newDictionary(),fd=doc.newDictionary(),xo=doc.newDictionary();
  for(const [tag,f] of Object.entries(fonts))fd.put(tag,doc.addFont(f));
  xo.put('Logo',doc.addImage(new pdf.Image(logoPixmap(240,90))));
  xo.put('Sig',doc.addImage(new pdf.Image(scribblePixmap(420,150,[20,30,120]))));
  res.put('Font',fd);res.put('XObject',xo);
  const text=(str,right,baseline,size=14,tag='R')=>{
    const glyphs=[...visual(str)].map(c=>fonts[tag].encodeCharacter(c));
    const w=size*glyphs.reduce((a,g)=>a+fonts[tag].advanceGlyph(g),0);
    const enc=glyphs.map(g=>g.toString(16).padStart(4,'0')).join('');
    return `BT /${tag} ${size} Tf 1 0 0 -1 ${num(right-w)} ${baseline} Tm <${enc}> Tj ET\n`;
  };
  // Page 1: logo top-right, letter, בברכה + signature image bottom-left area.
  const sigBox=[70,600,250,664]; // top-left origin
  let c1=`q 1 0 0 -1 0 ${H} cm\n0 0 0 rg\n`;
  c1+=text('אישור לימודים',535,150,20,'B');
  c1+=text('הריני לאשר כי התלמידה לומדת במסגרת המרכז',535,210);
  c1+=text('בשנת הלימודים הנוכחית, בהצלחה רבה.',535,240);
  c1+=text('שלום עולם',535,300);
  c1+=text('בברכה,',535,560);
  c1+=text('מנהלת המרכז',535,700);
  c1+='Q\n';
  c1+=`q 120 0 0 45 430 ${H-95} cm /Logo Do Q\n`;
  c1+=`q ${sigBox[2]-sigBox[0]} 0 0 ${sigBox[3]-sigBox[1]} ${sigBox[0]} ${H-sigBox[3]} cm /Sig Do Q\n`;
  doc.insertPage(-1,doc.addPage([0,0,W,H],0,res,c1));
  // Page 2: freehand vector signature near חתימה, plus a table rule.
  const vecBox=[90,620,280,690];
  let c2=`q 1 0 0 -1 0 ${H} cm\n0 0 0 rg\n`;
  c2+=text('עמוד שני לאישור',535,150,18,'B');
  c2+=text('תאריך',535,300);
  c2+=text('01/01/2027',480,300,14,'D');
  c2+=text('חתימת המאשר:',535,600);
  c2+='Q\n';
  c2+='q 0.1 0.1 0.5 RG 2.2 w 1 J 1 j\n';
  // PDF coords (bottom origin): flip vecBox y.
  const pts=[];
  for(let t=0;t<=1.001;t+=.05){
    const x=vecBox[0]+t*(vecBox[2]-vecBox[0]);
    const yTop=vecBox[1]+(vecBox[3]-vecBox[1])*(.5+Math.sin(t*Math.PI*4)*.32);
    pts.push([x,H-yTop]);
  }
  c2+=pts.map(([x,y],i)=>`${num(x)} ${num(y)} ${i?'l':'m'}`).join('\n')+'\nS\n';
  c2+=`90 ${H-720} m 280 ${H-720} l S\n`; // underline rule, not ink
  c2+='Q\n';
  doc.insertPage(-1,doc.addPage([0,0,W,H],0,res,c2));
  // Page 3: another signature image + text, for multi-page editing.
  let c3=`q 1 0 0 -1 0 ${H} cm\n0 0 0 rg\n`;
  c3+=text('עמוד שלישי ואחרון',535,150,18,'B');
  c3+=text('בברכה,',535,560);
  c3+='Q\n';
  c3+=`q ${sigBox[2]-sigBox[0]} 0 0 ${sigBox[3]-sigBox[1]} ${sigBox[0]} ${H-sigBox[3]} cm /Sig Do Q\n`;
  doc.insertPage(-1,doc.addPage([0,0,W,H],0,res,c3));
  const bytes=Uint8Array.from(doc.saveToBuffer({incremental:'no',garbage:2,compress:'yes'}).asUint8Array());
  for(const f of Object.values(fonts))f.destroy();
  doc.destroy();
  return {bytes,sigBox,vecBox,logoBox:[430,50,550,95]};
}

const {bytes,sigBox,vecBox,logoBox}=buildDoc();
const out='/home/hatch/workspace/kav-pdf-qa/shots9';
await mkdir(out,{recursive:true});
await writeFile(out+'/signature-before.png',render(bytes,0));
await writeFile(out+'/signature-fixture.pdf',bytes);
const reader=async b=>readPdfText(b);
const darkIn=(docBytes,page,box)=>{
  const d=new pdf.PDFDocument(docBytes);
  try{const p=pixels(d,page);let dark=0;
    for(let y=Math.floor(box[1]);y<box[3];y++)for(let x=Math.floor(box[0]);x<box[2];x++){
      const i=((y-p.y)*p.w+(x-p.x))*3;
      if(p.p[i]<160||p.p[i+1]<160||p.p[i+2]<160)dark++;
    }
    return dark;
  }finally{d.destroy();}
};

// Detection: signature confident, logo not.
const det1=detectSignatures(bytes,0);
assert.equal(det1.ok,true);
const top=det1.candidates[0];
assert.ok(top?.confident,'confident candidate: '+JSON.stringify(det1.candidates));
assert.ok(Math.abs(top.box[0]-sigBox[0])<3&&Math.abs(top.box[1]-sigBox[1])<3,'top is signature '+top.box);
const atSig=signatureAt(bytes,0,(sigBox[0]+sigBox[2])/2,(sigBox[1]+sigBox[3])/2);
assert.ok(atSig.found&&atSig.confident,'click signature');
const atLogo=signatureAt(bytes,0,(logoBox[0]+logoBox[2])/2,(logoBox[1]+logoBox[3])/2);
assert.ok(!atLogo.confident,'logo not confident: '+JSON.stringify(atLogo));
// Vector signature on page 2.
const atVec=signatureAt(bytes,1,(vecBox[0]+vecBox[2])/2,(vecBox[1]+vecBox[3])/2);
assert.ok(atVec.found&&atVec.confident,'vector signature: '+JSON.stringify(atVec));
// Preview is a transparent PNG.
const prev=signaturePreview(bytes,0,sigBox);
assert.ok(prev.ok&&prev.png.length>500,'preview png');
// Blank area preview refuses cleanly (manual selection of nothing).
assert.equal(signaturePreview(bytes,0,[60,300,240,360]).ok,false,'blank area');

const srcDark=darkIn(bytes,0,sigBox);
assert.ok(srcDark>300,'src dark '+srcDark);
// Copy to page 2, resized smaller.
const dstBox=[320,300,440,343];
const copied=await placeSignature(bytes,{mode:'copy',srcPage:0,srcBox:sigBox,dstPage:1,dstBox},reader);
assert.equal(copied.ok,true,'copy: '+copied.reason);
assert.ok(darkIn(copied.output,1,dstBox)>150,'copy landed');
assert.ok(darkIn(copied.output,0,sigBox)>300,'original stays');
await writeFile(out+'/signature-copied-page2.png',render(copied.output,1));
// Copy within same page to a new spot.
const dst2=[330,380,510,444];
const copied2=await placeSignature(bytes,{mode:'copy',srcPage:0,srcBox:sigBox,dstPage:0,dstBox:dst2},reader);
assert.equal(copied2.ok,true,'copy same page: '+copied2.reason);
assert.ok(darkIn(copied2.output,0,dst2)>300,'same-page copy landed');
await writeFile(out+'/signature-after.png',render(copied2.output,0));
// Move: original gone, copy present.
const moved=await placeSignature(bytes,{mode:'move',srcPage:0,srcBox:sigBox,dstPage:0,dstBox:dst2},reader);
assert.equal(moved.ok,true,'move: '+moved.reason);
assert.ok(darkIn(moved.output,0,sigBox)<40,'move removed original: '+darkIn(moved.output,0,sigBox));
assert.ok(darkIn(moved.output,0,dst2)>300,'move landed');
// Delete image signature.
const deleted=await placeSignature(bytes,{mode:'delete',srcPage:0,srcBox:sigBox,dstPage:0,dstBox:sigBox},reader);
assert.equal(deleted.ok,true,'delete: '+deleted.reason);
assert.ok(darkIn(deleted.output,0,sigBox)<40,'delete removed');
// Vector signature copy + delete.
const vecDst=[320,180,510,250];
const vecCopied=await placeSignature(bytes,{mode:'copy',srcPage:1,srcBox:atVec.box,dstPage:0,dstBox:vecDst},reader);
assert.equal(vecCopied.ok,true,'vector copy: '+vecCopied.reason);
assert.ok(darkIn(vecCopied.output,0,vecDst)>150,'vector copy landed');
const vecDeleted=await placeSignature(bytes,{mode:'delete',srcPage:1,srcBox:atVec.box,dstPage:1,dstBox:atVec.box},reader);
assert.equal(vecDeleted.ok,true,'vector delete: '+vecDeleted.reason);
assert.ok(darkIn(vecDeleted.output,1,vecBox)<60,'vector deleted: '+darkIn(vecDeleted.output,1,vecBox));
// Manual area (arbitrary box around the signature) copies too.
const manual=await placeSignature(bytes,{mode:'copy',srcPage:0,srcBox:[55,585,265,680],dstPage:1,dstBox:[80,120,290,215]},reader);
assert.equal(manual.ok,true,'manual copy: '+manual.reason);
assert.ok(darkIn(manual.output,1,[80,120,290,215])>200,'manual landed');
// Text untouched everywhere.
const before=(await reader(bytes)).join('|'),after=(await reader(copied.output)).join('|');
assert.equal(after,before,'text unchanged');

// Regression (Yoni, 2026-12-27): two identical signatures, deleting the
// right one failed with "outside-change". Cause: a long footer rule
// touching the signature box was removed whole by touched line-art
// redaction, changing pixels far outside the box. Deleting a copy and
// then the original must work and the rule must survive.
{
  const doc=new pdf.PDFDocument();const res=doc.newDictionary(),xo=doc.newDictionary();
  xo.put('Sig',doc.addImage(new pdf.Image(scribblePixmap(420,150,[20,30,120]))));
  res.put('XObject',xo);
  const box=[70,600,250,664],dst=[330,600,510,664];
  let c=`q ${box[2]-box[0]} 0 0 ${box[3]-box[1]} ${box[0]} ${H-box[3]} cm /Sig Do Q\n`;
  c+=`q 0 0 0 RG 1.5 w 40 ${H-660} m 555 ${H-660} l S 40 ${H-700} m 555 ${H-700} l S Q\n`;
  doc.insertPage(-1,doc.addPage([0,0,W,H],0,res,c));
  const ruleDoc=Uint8Array.from(doc.saveToBuffer({incremental:'no',garbage:2,compress:'yes'}).asUint8Array());
  doc.destroy();
  const ruleDark=b=>darkIn(b,0,[260,655,320,666]); // rule segment between the signatures
  assert.ok(ruleDark(ruleDoc)>50,'footer rule present');
  const cp=await placeSignature(ruleDoc,{mode:'copy',srcPage:0,srcBox:box,dstPage:0,dstBox:dst},reader);
  assert.equal(cp.ok,true,'copy over rule: '+cp.reason);
  const delCopy=await placeSignature(cp.output,{mode:'delete',srcPage:0,srcBox:dst,dstPage:0,dstBox:dst},reader);
  assert.equal(delCopy.ok,true,'delete copy (right): '+delCopy.reason);
  assert.ok(darkIn(delCopy.output,0,[dst[0],dst[1],dst[2],655])<40,'copy gone');
  assert.ok(darkIn(delCopy.output,0,[box[0],box[1],box[2],655])>300,'original stays after copy delete');
  assert.ok(ruleDark(delCopy.output)>50,'footer rule survives copy delete');
  const delOrig=await placeSignature(delCopy.output,{mode:'delete',srcPage:0,srcBox:box,dstPage:0,dstBox:box},reader);
  assert.equal(delOrig.ok,true,'delete original after copy: '+delOrig.reason);
  assert.ok(darkIn(delOrig.output,0,[box[0],box[1],box[2],655])<40,'original gone');
  assert.ok(ruleDark(delOrig.output)>50,'footer rule survives original delete');
  await writeFile(out+'/signature-delete-both.png',render(delOrig.output,0));
  await writeFile(out+'/signature-rule-fixture.pdf',ruleDoc);
}

// "Only the signature, without the text under it": a box that also
// covers the name line below trims to the signature ink alone.
{
  const wide=[70,600,535,715];
  const withText=signaturePreview(bytes,0,wide,false);
  const only=signaturePreview(bytes,0,wide,true);
  assert.ok(withText.ok&&only.ok,'trim previews');
  assert.ok(withText.box[3]>690,'with text includes name line: '+withText.box);
  assert.ok(only.box[3]<680,'only signature excludes name line: '+only.box);
  const cp=await placeSignature(bytes,{mode:'copy',srcPage:0,srcBox:only.box,dstPage:0,dstBox:[330,380,330+(only.box[2]-only.box[0]),380+(only.box[3]-only.box[1])]},reader);
  assert.equal(cp.ok,true,'copy only signature: '+cp.reason);
}
console.log('PASS signature: detect image+vector, logo rejected, copy same/other page resized, move, delete, manual area, transparent preview, text unchanged, copy-then-delete-both over footer rule');
