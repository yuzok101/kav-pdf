import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {replaceLine,replaceLineStyled,wordAt} from '../src/engine.mjs';
import {readPdfText} from './read-pdf.mjs';
const input=await readFile(new URL('../fixtures/03-price.pdf',import.meta.url));
const old='מחיר 150 ש"ח';
// Click-to-edit hit test finds the word and its size.
const hit=wordAt(input,0,320,145);
assert.ok(hit,'word hit');
assert.equal(hit.size,20);
assert.ok(hit.line.includes('150'));
// Same original font/size, longer text: right edge and height unchanged.
const longer=await replaceLine(input,old,'מחיר 1750 ש"ח',readPdfText,0);
assert.equal(longer.ok,true,longer.reason);
assert.equal(longer.fontSize,20);
assert.ok(Math.abs(longer.box[2]-longer.oldBox[2])<0.6,'right edge anchored');
assert.ok(Math.abs(longer.box[1]-longer.oldBox[1])<0.6,'top unchanged');
assert.ok(longer.box[0]<longer.oldBox[0],'grew to the left');
let text=(await readPdfText(longer.output)).join(' ');
assert.match(text,/1750/);assert.doesNotMatch(text,/מחיר 150 ש/);
// User-chosen library font (serif bold) with Latin companion for digits.
const styled=await replaceLineStyled(input,old,'מחיר 150 200',readPdfText,0,
  Buffer.from((await import('../src/fonts/NotoSerifHebrew-Bold.mjs')).default,'base64'),null,
  Buffer.from((await import('../src/fonts/NotoSerif-Bold.mjs')).default,'base64'));
assert.equal(styled.ok,true,styled.reason);
assert.equal(styled.fontSize,20);
assert.ok(Math.abs(styled.box[2]-styled.oldBox[2])<1.5,'styled right edge anchored');
text=(await readPdfText(styled.output)).join(' ');
assert.match(text,/200/);assert.doesNotMatch(text,/ש"ח/);
console.log('PASS word-font: click hit-test, same-font longer replacement anchored, library-font replacement with digits');
