import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {replaceLine,replaceLineStyled,replaceAtGeometry} from '../src/engine.mjs';
import {readPdfText} from './read-pdf.mjs';
import {buildFragmentedFixture} from './make-fragmented-fixture.mjs';

// Official-style document whose name+number line is fragmented over several
// Tj/TJ runs and fonts (see make-fragmented-fixture.mjs). Regenerating the
// fixture here only fills in the geometry metadata; the edits run on the
// fixture file itself.
const {meta}=await buildFragmentedFixture();
const input=await readFile(new URL('../fixtures/04-fragmented-official.pdf',import.meta.url));
const norm=s=>s.replace(/\s+/gu,'');
const fontBytes=Buffer.from((await import('../src/fonts/NotoSansHebrew-Regular.mjs')).default,'base64');
const fallbackBytes=Buffer.from((await import('../src/fonts/NotoSans-Regular.mjs')).default,'base64');

let pages=await readPdfText(input);
assert.equal(pages.length,2);
assert.ok(norm(pages[0]).includes(norm(meta.oldLine)),'extraction holds the logical line');

// The current single-run paths cannot isolate the fragmented name or line.
for(const [label,run] of [
  ['replaceLine name',replaceLine(input,meta.oldName,meta.newName,readPdfText,0)],
  ['replaceLine line',replaceLine(input,meta.oldLine,meta.newLine,readPdfText,0)],
  ['replaceLineStyled name',replaceLineStyled(input,meta.oldName,meta.newName,readPdfText,0,fontBytes,null,fallbackBytes)],
  ['replaceLineStyled line',replaceLineStyled(input,meta.oldLine,meta.newLine,readPdfText,0,fontBytes,null,fallbackBytes)],
]){
  const r=await run;
  assert.equal(r.ok,false,label);
  assert.equal(r.reason,'unisolated',label+': '+r.reason);
}

// Geometry path, name only: longer name inside the fragmented line.
const named=await replaceAtGeometry(input,{
  page:meta.page,box:meta.nameBox,baseline:meta.baseline,size:meta.size,
  oldText:meta.oldName,newText:meta.newName,fontBytes,fallbackBytes,
},readPdfText);
assert.equal(named.ok,true,named.reason);
assert.equal(named.kind,'geometry');
assert.equal(named.fontSize,meta.size);
assert.equal(named.baseline,meta.baseline);
assert.ok(Math.abs(named.box[2]-named.oldBox[2])<=1.5,'right edge anchored');
assert.ok(named.box[0]<named.oldBox[0],'longer name grew to the left');
assert.ok(Math.abs((named.box[3]-named.box[1])-(named.oldBox[3]-named.oldBox[1]))<2,'height preserved');
assert.ok(named.changedPixels>0);
pages=await readPdfText(named.output);
assert.ok(norm(pages[0]).includes(norm(meta.newName)),'extraction holds the new name');
assert.ok(!norm(pages[0]).includes(norm(meta.oldName)),'old name truly removed');
assert.ok(norm(pages[0]).includes('123456789'),'number on the same line untouched');
assert.ok(norm(pages[0]).includes(norm('מספר זהות:')),'neighbour label untouched');
assert.ok(norm(pages[0]).includes(norm('כתובת:')),'other lines untouched');
assert.equal(norm(pages[1]),norm((await readPdfText(input))[1]),'second page untouched');

// Geometry path, whole fragmented line: same call with the line box, and
// baseline/size derived from the glyphs in the box.
const lined=await replaceAtGeometry(input,{
  page:meta.page,box:meta.lineBox,
  oldText:meta.oldLine,newText:meta.newLine,fontBytes,fallbackBytes,
},readPdfText);
assert.equal(lined.ok,true,lined.reason);
assert.equal(lined.fontSize,meta.size,'size derived from glyphs');
assert.ok(Math.abs(lined.baseline-meta.baseline)<=0.6,'baseline derived from glyphs');
assert.ok(Math.abs(lined.box[2]-lined.oldBox[2])<=1.5,'line right edge anchored');
pages=await readPdfText(lined.output);
assert.ok(norm(pages[0]).includes(norm(meta.newLine)),'extraction holds the new line');
assert.ok(!norm(pages[0]).includes(norm(meta.oldName)),'old name removed with the line');
assert.ok(!norm(pages[0]).includes('123456789'),'old number removed with the line');
assert.ok(norm(pages[0]).includes(norm('כתובת:')),'other lines untouched');

// Shorter name with an explicit size override, still on the same baseline.
const resized=await replaceAtGeometry(input,{
  page:meta.page,box:meta.nameBox,oldText:meta.oldName,newText:'דוד לוי',
  fontBytes,fallbackBytes,sizeOverride:16,
},readPdfText);
assert.equal(resized.ok,true,resized.reason);
assert.equal(resized.fontSize,16);
assert.ok(Math.abs(resized.box[2]-resized.oldBox[2])<=1.5,'resized right edge anchored');
pages=await readPdfText(resized.output);
assert.ok(norm(pages[0]).includes(norm('דוד לוי')));
assert.ok(!norm(pages[0]).includes(norm(meta.oldName)));

// Never refuse a regular document: a wrong oldText for the box still
// edits the glyphs actually in the box.
const wrong=await replaceAtGeometry(input,{
  page:meta.page,box:meta.nameBox,oldText:'משה כהן',newText:meta.newName,fontBytes,fallbackBytes,
},readPdfText);
assert.equal(wrong.ok,true,wrong.reason);
pages=await readPdfText(wrong.output);
assert.ok(norm(pages[0]).includes(norm(meta.newName)));
assert.ok(!norm(pages[0]).includes(norm(meta.oldName)));
// A box with no glyphs: geometry reports not-found, flatten still works.
const empty=await replaceAtGeometry(input,{
  page:meta.page,box:[60,300,200,330],oldText:meta.oldName,newText:meta.newName,fontBytes,fallbackBytes,
},readPdfText);
assert.equal(empty.ok,false);assert.equal(empty.reason,'not-found');
const {replaceFlattened}=await import('../src/engine.mjs');
const flatEmpty=await replaceFlattened(input,{
  page:meta.page,box:[60,300,200,330],oldText:meta.oldName,newText:meta.newName,fontBytes,fallbackBytes,
},readPdfText);
assert.equal(flatEmpty.ok,true,flatEmpty.reason);
pages=await readPdfText(flatEmpty.output);
assert.ok(norm(pages[0]).includes(norm(meta.newName)),'flattened new text extractable');

console.log('PASS fragmented: single-run paths refuse unisolated; geometry name/line replacement verified, old text removed, neighbours and page 2 untouched');
