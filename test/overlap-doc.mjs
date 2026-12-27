import assert from 'node:assert/strict';
import * as pdf from 'mupdf';
import {readFile,writeFile} from 'node:fs/promises';
import {replaceAtGeometry,replaceFlattened,gate} from '../src/engine.mjs';
import {readPdfText} from './read-pdf.mjs';
import {buildFragmentedFixture} from './make-fragmented-fixture.mjs';

// The refusal Yoni hit: "ההצמדה חופפת לשורה המקורית" — glyph advance
// boxes overlap neighbouring lines and images in real official documents.
// This fixture puts an image behind the name, tight lines above/below it
// (16pt spacing, 14pt font => advance boxes overlap), and active content.
// A word edit must still work, long or short, and the flatten fallback
// must work too. Only signed/protected may refuse.
const {meta}=await buildFragmentedFixture();
let input=await readFile(new URL('../fixtures/04-fragmented-official.pdf',import.meta.url));
const norm=s=>s.replace(/\s+/gu,'');
const fontBytes=Buffer.from((await import('../src/fonts/NotoSansHebrew-Regular.mjs')).default,'base64');
const fallbackBytes=Buffer.from((await import('../src/fonts/NotoSans-Regular.mjs')).default,'base64');

function decorate(bytes){
  const d=new pdf.PDFDocument(bytes);
  const pageDict=d.findPage(0);
  // Solid image behind/overlapping the name box (logo/stamp background).
  const pix=new pdf.Pixmap(pdf.ColorSpace.DeviceRGB,[0,0,60,30],false);
  pix.clear(235);
  const resources=pageDict.getInheritable('Resources'),host=d.newDictionary();
  if(resources.isDictionary())resources.forEach((v,k)=>host.put(k,v));
  const xo=d.newDictionary();const priorXo=resources.get('XObject');
  if(priorXo.isDictionary())priorXo.forEach((v,k)=>xo.put(k,v));
  xo.put('LogoBg',d.addImage(new pdf.Image(pix)));host.put('XObject',xo);
  pageDict.put('Resources',host);
  const [x0,y0,x1,y1]=meta.nameBox;
  // Image rect in PDF coords (bottom-left origin) covering the name box.
  const img=`q ${x1-x0+40} 0 0 ${y1-y0+30} ${x0-20} ${842-y1-15} cm /LogoBg Do Q\n`;
  // Tight neighbour lines 16pt above/below the name baseline, drawn with
  // the page's existing first font resource if present; plain rects plus
  // text via a fresh embedded font would need resources — use line art
  // and rely on the fixture's own neighbouring lines for glyph overlap.
  const lines=`q 0.2 0.2 0.8 rg ${x0-30} ${842-(meta.baseline-16)} ${x1-x0+60} 1 re f `+
    `${x0-30} ${842-(meta.baseline+16)} ${x1-x0+60} 1 re f Q\n`;
  const contents=pageDict.get('Contents'),array=d.newArray();
  array.push(d.addStream(img+lines,d.newDictionary()));
  if(contents.isArray())contents.forEach(x=>array.push(x));else array.push(contents);
  pageDict.put('Contents',array);
  // Active content must not block either.
  const root=d.getTrailer().get('Root');
  const js=d.newDictionary();js.put('S',d.newName('JavaScript'));js.put('JS',d.newString('app.alert(1)'));
  root.put('OpenAction',d.addObject(js));
  const out=Uint8Array.from(d.saveToBuffer({incremental:'no',garbage:2,compress:'yes'}).asUint8Array());
  d.destroy();
  return out;
}

input=decorate(input);
await writeFile(new URL('../fixtures/06-overlap-official.pdf',import.meta.url),input);
assert.equal(gate(new pdf.PDFDocument(input)),2,'gate allows image overlap + JavaScript');

// Long name (grows left, shrinks if needed) — no overlap/width refusal.
const long=await replaceAtGeometry(input,{
  page:meta.page,box:meta.nameBox,baseline:meta.baseline,size:meta.size,
  oldText:meta.oldName,newText:'אברהם יצחק יעקב לוי כהן',fontBytes,fallbackBytes,
},readPdfText);
assert.equal(long.ok,true,long.reason);
let pages=await readPdfText(long.output);
assert.ok(norm(pages[0]).includes(norm('אברהם יצחק יעקב לוי כהן')),'long new name present');
assert.ok(!norm(pages[0]).includes(norm(meta.oldName)),'old name removed');
assert.ok(norm(pages[0]).includes('123456789'),'number untouched');

// Short name.
const short=await replaceAtGeometry(input,{
  page:meta.page,box:meta.nameBox,baseline:meta.baseline,size:meta.size,
  oldText:meta.oldName,newText:'דוד',fontBytes,fallbackBytes,
},readPdfText);
assert.equal(short.ok,true,short.reason);
pages=await readPdfText(short.output);
assert.ok(norm(pages[0]).includes(norm('דוד')),'short new name present');
assert.ok(!norm(pages[0]).includes(norm(meta.oldName)),'old name removed (short)');

// Flatten fallback on the same overlapping document.
const flat=await replaceFlattened(input,{
  page:meta.page,box:meta.nameBox,baseline:meta.baseline,size:meta.size,
  oldText:meta.oldName,newText:meta.newName,fontBytes,fallbackBytes,
},readPdfText);
assert.equal(flat.ok,true,flat.reason);
assert.equal(flat.kind,'flattened');
pages=await readPdfText(flat.output);
assert.ok(norm(pages[0]).includes(norm(meta.newName)),'flattened new name extractable');
assert.ok(!norm(pages[0]).includes(norm(meta.oldName)),'flattened old name gone from extraction');
assert.ok(pages[1].trim().length>0,'other page text preserved by graft');

console.log('PASS overlap-doc: image/tight-line overlap + JavaScript edit fine (long/short), flatten fallback works');
