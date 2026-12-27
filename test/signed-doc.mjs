import assert from 'node:assert/strict';
import * as pdf from 'mupdf';
import {readFile,mkdir,writeFile} from 'node:fs/promises';
import {gate,hasDigitalSignature,stripDigitalSignature,replaceLine,render} from '../src/engine.mjs';
import {readPdfText} from './read-pdf.mjs';

// Yoni: some pages do not open — "digital signature detected, editing
// blocked" — and then: even a digital signature must not be a problem.
// Signed documents open and edit normally; the signature is removed
// from the edited copy. Empty signature fields open too.
const out='/home/hatch/workspace/kav-pdf-qa/shots10';
await mkdir(out,{recursive:true});
const base=Uint8Array.from(await readFile('/home/hatch/workspace/kav-pdf-qa/shots9/signature-fixture.pdf'));
const reader=async b=>readPdfText(b);

function addSignature(bytes,{empty=false}={}){
  const d=new pdf.PDFDocument(bytes);
  const root=d.getTrailer().get('Root');
  const field=d.newDictionary();
  field.put('FT',d.newName('Sig'));
  field.put('T',d.newString('Signature1'));
  field.put('Type',d.newName('Annot'));
  field.put('Subtype',d.newName('Widget'));
  field.put('Rect',d.newArray());
  const rect=field.get('Rect');[70,600,250,664].forEach(v=>rect.push(d.newInteger(v)));
  field.put('F',d.newInteger(4));
  if(!empty){
    const sig=d.newDictionary();
    sig.put('Type',d.newName('Sig'));
    sig.put('Filter',d.newName('Adobe.PPKLite'));
    sig.put('SubFilter',d.newName('adbe.pkcs7.detached'));
    const br=d.newArray();[0,100,200,300].forEach(v=>br.push(d.newInteger(v)));
    sig.put('ByteRange',br);
    sig.put('Contents',d.newByteString(new TextEncoder().encode('fake-pkcs7-contents')));
    sig.put('M',d.newString("D:20261227220000+02'00'"));
    field.put('V',d.addObject(sig));
    const perms=d.newDictionary();
    perms.put('DocMDP',field.get('V'));
    root.put('Perms',perms);
  }
  const ap=d.newDictionary();
  const apDict=d.newDictionary();
  apDict.put('Type',d.newName('XObject'));apDict.put('Subtype',d.newName('Form'));
  const bbox=d.newArray();[0,0,180,64].forEach(v=>bbox.push(d.newInteger(v)));
  apDict.put('BBox',bbox);
  const apStream=d.addStream('',apDict);
  ap.put('N',apStream);
  field.put('AP',ap);
  const fieldRef=d.addObject(field);
  const acro=d.newDictionary();
  const fields=d.newArray();fields.push(fieldRef);
  acro.put('Fields',fields);
  acro.put('SigFlags',d.newInteger(3));
  acro.put('DA',d.newString('/Helv 0 Tf 0 g'));
  acro.put('DR',d.newDictionary());
  root.put('AcroForm',acro);
  const page=d.findPage(0);
  const annots=d.newArray();annots.push(fieldRef);
  page.put('Annots',annots);
  const bytes2=Uint8Array.from(d.saveToBuffer({incremental:'no',garbage:2,compress:'yes'}).asUint8Array());
  d.destroy();
  return bytes2;
}

for(const [label,empty] of [['signed',false],['empty-field',true]]){
  const doc=addSignature(base,{empty});
  await writeFile(`${out}/${label}-fixture.pdf`,doc);
  // Opens: gate does not refuse.
  const d=new pdf.PDFDocument(doc);
  try{assert.equal(gate(d),3,label+' opens');}finally{d.destroy();}
  assert.equal(hasDigitalSignature(doc),!empty,label+' detection');
  // Strip: no signature left, text and pages intact.
  const stripped=stripDigitalSignature(doc);
  assert.equal(stripped.removed,!empty,label+' removed flag');
  assert.equal(hasDigitalSignature(stripped.bytes),false,label+' signature gone');
  const text=(await reader(stripped.bytes)).join(' ');
  assert.ok(text.includes('בברכה'),label+' text kept');
  // Word edit on the stripped copy works and output has no signature.
  const edited=await replaceLine(stripped.bytes,'שלום עולם','ברכה והצלחה',reader,0);
  assert.equal(edited.ok,true,label+' edit: '+edited.reason);
  assert.equal(hasDigitalSignature(edited.output),false,label+' output unsigned');
  const after=(await reader(edited.output)).join(' ');
  assert.ok(after.includes('ברכה והצלחה')&&!after.includes('שלום עולם'),label+' edit landed');
  await writeFile(`${out}/${label}-after.png`,render(edited.output,0));
}
console.log('PASS signed-doc: signed and empty-signature-field documents open, signature stripped from edited copy, word edit works, output unsigned');
