import assert from 'node:assert/strict';
import * as pdf from 'mupdf';
import {readFile,writeFile} from 'node:fs/promises';
import {replaceAtGeometry,gate,Refusal,hasDigitalSignature,stripDigitalSignature} from '../src/engine.mjs';
import {readPdfText} from './read-pdf.mjs';
import {buildFragmentedFixture} from './make-fragmented-fixture.mjs';

// Official-style document carrying the structure real generators add:
// a link annotation, a text annotation, an AcroForm text field (with
// SigFlags set but nothing signed), optional-content layers, a Form
// XObject stamp and ActualText marked content. None of that may block
// editing a word; only a real digital signature / protection may.
const {meta}=await buildFragmentedFixture();
let input=await readFile(new URL('../fixtures/04-fragmented-official.pdf',import.meta.url));
const norm=s=>s.replace(/\s+/gu,'');
const fontBytes=Buffer.from((await import('../src/fonts/NotoSansHebrew-Regular.mjs')).default,'base64');
const fallbackBytes=Buffer.from((await import('../src/fonts/NotoSans-Regular.mjs')).default,'base64');

function decorate(bytes,{signed=false}={}){
  const d=new pdf.PDFDocument(bytes);
  const page=d.loadPage(0);
  page.createLink([60,760,300,790],'https://example.com');
  const note=page.createAnnotation('Text');
  note.setRect([500,700,530,730]);note.setContents('note');
  page.destroy();
  const root=d.getTrailer().get('Root'),pageDict=d.findPage(0);
  // Form XObject stamp + layer/ActualText marked content, appended stream.
  const stampDict=d.newDictionary();
  stampDict.put('Type',d.newName('XObject'));stampDict.put('Subtype',d.newName('Form'));
  const bbox=d.newArray();[0,0,80,30].forEach(v=>bbox.push(d.newInteger(v)));
  stampDict.put('BBox',bbox);
  const stamp=d.addStream('q 0.8 0.2 0.2 rg 0 0 80 30 re f Q\n',stampDict);
  const ocg=d.newDictionary();ocg.put('Type',d.newName('OCG'));ocg.put('Name',d.newString('layer1'));
  const ocgRef=d.addObject(ocg);
  const resources=pageDict.getInheritable('Resources'),host=d.newDictionary();
  if(resources.isDictionary())resources.forEach((v,k)=>host.put(k,v));
  const xo=d.newDictionary();const priorXo=resources.get('XObject');
  if(priorXo.isDictionary())priorXo.forEach((v,k)=>xo.put(k,v));
  xo.put('Stamp1',stamp);host.put('XObject',xo);
  const props=d.newDictionary();props.put('oc1',ocgRef);host.put('Properties',props);
  pageDict.put('Resources',host);
  const extra='q 1 0 0 1 60 640 cm /Stamp1 Do Q\n'+
    '/OC /oc1 BDC q 0.2 0.2 0.8 rg 60 620 120 4 re f Q EMC\n'+
    '/Span << /ActualText (x) >> BDC EMC\n';
  const contents=pageDict.get('Contents'),array=d.newArray();
  if(contents.isArray())contents.forEach(x=>array.push(x));else array.push(contents);
  array.push(d.addStream(extra,d.newDictionary()));
  pageDict.put('Contents',array);
  // AcroForm: one text field widget (+ optionally a signed signature field).
  const fields=d.newArray();
  const widget=d.newDictionary();
  widget.put('Type',d.newName('Annot'));widget.put('Subtype',d.newName('Widget'));
  widget.put('FT',d.newName('Tx'));widget.put('T',d.newString('field1'));
  const rect=d.newArray();[60,560,260,585].forEach(v=>rect.push(d.newInteger(v)));
  widget.put('Rect',rect);widget.put('F',d.newInteger(4));
  const widgetRef=d.addObject(widget);fields.push(widgetRef);
  const annots=pageDict.get('Annots'),annotsArray=d.newArray();
  if(annots.isArray())annots.forEach(x=>annotsArray.push(x));
  annotsArray.push(widgetRef);pageDict.put('Annots',annotsArray);
  if(signed){
    const sig=d.newDictionary();
    sig.put('Type',d.newName('Sig'));sig.put('Filter',d.newName('Adobe.PPKLite'));
    const br=d.newArray();[0,100,200,300].forEach(v=>br.push(d.newInteger(v)));
    sig.put('ByteRange',br);
    const sigField=d.newDictionary();
    sigField.put('FT',d.newName('Sig'));sigField.put('T',d.newString('sig1'));
    sigField.put('V',d.addObject(sig));fields.push(d.addObject(sigField));
  }
  const acro=d.newDictionary();
  acro.put('Fields',fields);acro.put('SigFlags',d.newInteger(3));
  root.put('AcroForm',d.addObject(acro));
  const ocp=d.newDictionary(),ocgs=d.newArray();ocgs.push(ocgRef);ocp.put('OCGs',ocgs);
  const cfg=d.newDictionary();cfg.put('BaseState',d.newName('ON'));ocp.put('D',cfg);
  root.put('OCProperties',d.addObject(ocp));
  const out=Uint8Array.from(d.saveToBuffer({incremental:'no',garbage:2,compress:'yes'}).asUint8Array());
  d.destroy();
  return out;
}

input=decorate(input);
await writeFile(new URL('../fixtures/05-complex-official.pdf',import.meta.url),input);
assert.equal(gate(new pdf.PDFDocument(input)),2,'gate allows links/form/layers/stamp');

const r=await replaceAtGeometry(input,{
  page:meta.page,box:meta.nameBox,baseline:meta.baseline,size:meta.size,
  oldText:meta.oldName,newText:meta.newName,fontBytes,fallbackBytes,
},readPdfText);
assert.equal(r.ok,true,r.reason);
const pages=await readPdfText(r.output);
assert.ok(norm(pages[0]).includes(norm(meta.newName)),'new name in output');
assert.ok(!norm(pages[0]).includes(norm(meta.oldName)),'old name removed');
assert.ok(norm(pages[0]).includes('123456789'),'number untouched');

// Structure preserved in the output.
const out=new pdf.PDFDocument(r.output),root=out.getTrailer().get('Root');
assert.ok(!root.get('AcroForm').isNull(),'AcroForm preserved');
assert.ok(!root.get('OCProperties').isNull(),'layers preserved');
assert.ok(out.findPage(0).get('Annots').length>=3,'annotations preserved: '+out.findPage(0).get('Annots').length);
out.destroy();

// A real digital signature no longer blocks (Yoni): it opens, and the
// signature is stripped from the edited copy.
const signedBytes=decorate(await readFile(new URL('../fixtures/04-fragmented-official.pdf',import.meta.url)),{signed:true});
assert.ok(gate(new pdf.PDFDocument(signedBytes))>=1,'signed opens');
assert.equal(hasDigitalSignature(signedBytes),true,'signed detected');
const stripped=stripDigitalSignature(signedBytes);
assert.equal(stripped.removed,true,'signature removed');
assert.equal(hasDigitalSignature(stripped.bytes),false,'unsigned after strip');
const editedSigned=await replaceAtGeometry(stripped.bytes,{
  page:meta.page,box:meta.nameBox,baseline:meta.baseline,size:meta.size,
  oldText:meta.oldName,newText:meta.newName,fontBytes,fallbackBytes,
},readPdfText);
assert.equal(editedSigned.ok,true,'signed edit: '+editedSigned.reason);
assert.equal(hasDigitalSignature(editedSigned.output),false,'edited output unsigned');

console.log('PASS complex-doc: links/annotations/form/layers/stamp/ActualText edit fine and are preserved; signed opens, edits, signature stripped');
