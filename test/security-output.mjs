import assert from 'node:assert/strict';
import * as pdf from 'mupdf';
import {readFile} from 'node:fs/promises';
import {sanitizeOutput,stripDigitalSignature,hasDigitalSignature} from '../src/engine.mjs';
import {inventory} from '../src/document-info.mjs';

// Security findings (Yoni, 2027-01-01): JavaScript surviving on a form
// field/widget, embedded files passing through, a "removed" signature
// still present, the hidden-info audit failing on the site's own output,
// and hidden text (off layer / white on white / invisible) staying in
// the copy. Build one hostile document with every variant, prove the
// problems exist, then prove the sanitized output is clean in its
// structure (decompressed streams included), while visible content, an
// ordinary form field and an internal link survive.
const base=Uint8Array.from(await readFile(new URL('../fixtures/03-price.pdf',import.meta.url)));

function hostile(){
  const d=new pdf.PDFDocument(base);
  const root=d.getTrailer().get('Root').resolve();
  const page=d.findPage(0);
  const js=label=>{const a=d.newDictionary();a.put('S',d.newName('JavaScript'));a.put('JS',d.newString(label));return a;};
  const aa=(key,label)=>{const m=d.newDictionary();m.put(key,js(label));return m;};
  const rect=(x0,y0,x1,y1)=>{const a=d.newArray();[x0,y0,x1,y1].forEach(v=>a.push(d.newInteger(v)));return a;};
  // Ordinary text field: widget carries AA + A, parent field carries AA.
  const widget=d.newDictionary();
  widget.put('Type',d.newName('Annot'));widget.put('Subtype',d.newName('Widget'));
  widget.put('Rect',rect(40,40,220,65));widget.put('F',d.newInteger(4));
  widget.put('AA',aa('Fo','MARK-widget-aa'));widget.put('A',js('MARK-widget-a'));
  const widgetRef=d.addObject(widget);
  const field=d.newDictionary();
  field.put('FT',d.newName('Tx'));field.put('T',d.newString('name'));
  field.put('V',d.newString('visible-value'));
  const kids=d.newArray();kids.push(widgetRef);field.put('Kids',kids);
  const fieldAA=d.newDictionary();fieldAA.put('K',js('MARK-field-k'));fieldAA.put('F',js('MARK-field-f'));
  field.put('AA',fieldAA);
  widget.put('Parent',d.addObject(field));
  const fieldRef=widget.get('Parent');
  // Signature field nested under the same AcroForm, widget in Annots.
  const sigWidget=d.newDictionary();
  sigWidget.put('Type',d.newName('Annot'));sigWidget.put('Subtype',d.newName('Widget'));
  sigWidget.put('Rect',rect(40,80,220,110));sigWidget.put('F',d.newInteger(4));
  const sigWidgetRef=d.addObject(sigWidget);
  const sig=d.newDictionary();
  sig.put('Type',d.newName('Sig'));sig.put('Filter',d.newName('Adobe.PPKLite'));
  sig.put('SubFilter',d.newName('adbe.pkcs7.detached'));
  const br=d.newArray();[0,100,200,300].forEach(v=>br.push(d.newInteger(v)));sig.put('ByteRange',br);
  sig.put('Contents',d.newString('MARK-sig-contents'));
  const sigField=d.newDictionary();
  sigField.put('FT',d.newName('Sig'));sigField.put('T',d.newString('sig'));
  sigField.put('V',d.addObject(sig));
  const sigKids=d.newArray();sigKids.push(sigWidgetRef);sigField.put('Kids',sigKids);
  sigWidget.put('Parent',d.addObject(sigField));
  const sigFieldRef=sigWidget.get('Parent');
  const acro=d.newDictionary();
  const fields=d.newArray();fields.push(fieldRef);fields.push(sigFieldRef);
  acro.put('Fields',fields);acro.put('SigFlags',d.newInteger(3));
  const co=d.newArray();co.push(fieldRef);acro.put('CO',co);
  acro.put('DA',d.newString('/Helv 0 Tf 0 g'));
  root.put('AcroForm',acro);
  const perms=d.newDictionary();perms.put('DocMDP',sigField.get('V'));root.put('Perms',perms);
  const dss=d.newDictionary();dss.put('Certs',d.newArray());root.put('DSS',dss);
  root.put('OpenAction',js('MARK-open-action'));
  root.put('AA',aa('O','MARK-doc-aa'));
  // Embedded files: name tree, root AF, page AF, FileAttachment annot.
  const filespec=label=>{
    const ef=d.addStream('MARK-attachment-body',(()=>{const m=d.newDictionary();m.put('Type',d.newName('EmbeddedFile'));return m;})());
    const fs=d.newDictionary();fs.put('Type',d.newName('Filespec'));
    fs.put('F',d.newString(label));fs.put('UF',d.newString(label));
    const efDict=d.newDictionary();efDict.put('F',ef);efDict.put('UF',ef);fs.put('EF',efDict);
    fs.put('AFRelationship',d.newName('Source'));
    return d.addObject(fs);
  };
  const rootFs=filespec('MARK-root-secret.txt');
  const names=d.newDictionary();
  const embedded=d.newDictionary();const pairs=d.newArray();
  pairs.push(d.newString('MARK-root-secret.txt'));pairs.push(rootFs);embedded.put('Names',pairs);
  names.put('EmbeddedFiles',embedded);
  const jsTree=d.newDictionary();const jsPairs=d.newArray();
  jsPairs.push(d.newString('evil'));jsPairs.push(js('MARK-names-js'));jsTree.put('Names',jsPairs);
  names.put('JavaScript',jsTree);
  root.put('Names',names);
  const rootAF=d.newArray();rootAF.push(rootFs);root.put('AF',rootAF);
  const pageAF=d.newArray();pageAF.push(filespec('MARK-page-secret.txt'));page.put('AF',pageAF);
  page.put('AA',aa('O','MARK-page-aa'));
  const attach=d.newDictionary();
  attach.put('Type',d.newName('Annot'));attach.put('Subtype',d.newName('FileAttachment'));
  attach.put('Rect',rect(250,40,270,60));attach.put('FS',filespec('MARK-annot-secret.txt'));
  const link=d.newDictionary();
  link.put('Type',d.newName('Annot'));link.put('Subtype',d.newName('Link'));
  link.put('Rect',rect(40,120,140,140));
  const dest=d.newArray();dest.push(page);dest.push(d.newName('Fit'));link.put('Dest',dest);
  const annots=d.newArray();annots.push(widgetRef);annots.push(sigWidgetRef);
  annots.push(d.addObject(attach));annots.push(d.addObject(link));
  page.put('Annots',annots);
  // Hidden layer + hidden text variants in a second content stream.
  const ocg=d.newDictionary();ocg.put('Type',d.newName('OCG'));ocg.put('Name',d.newString('hidden-layer'));
  const ocgRef=d.addObject(ocg);
  const ocProps=d.newDictionary();const ocgs=d.newArray();ocgs.push(ocgRef);ocProps.put('OCGs',ocgs);
  const config=d.newDictionary();const off=d.newArray();off.push(ocgRef);config.put('OFF',off);
  config.put('BaseState',d.newName('ON'));ocProps.put('D',config);root.put('OCProperties',ocProps);
  const resources=page.getInheritable('Resources').resolve();
  const host=d.newDictionary();
  resources.forEach((v,k)=>{if(k!=='Properties'&&k!=='ExtGState')host.put(k,v);});
  const props=d.newDictionary();props.put('OC1',ocgRef);host.put('Properties',props);
  const gsDict=d.newDictionary();gsDict.put('ca',d.newReal(0));gsDict.put('CA',d.newReal(0));
  const ext=d.newDictionary();ext.put('GS0',gsDict);host.put('ExtGState',ext);
  page.put('Resources',host);
  const hidden=[
    'q 0 0 0 rg 0 0 200 40 re f Q', // dark backdrop
    'BT /F1 14 Tf 1 1 1 rg 1 0 0 1 20 15 Tm (VISIBLE-WHITE-ON-DARK) Tj ET',
    '/OC /OC1 BDC BT /F1 14 Tf 0 0 0 rg 1 0 0 1 20 250 Tm (MARK-hidden-ocg) Tj ET EMC',
    'BT /F1 14 Tf 1 1 1 rg 1 0 0 1 20 230 Tm (MARK-hidden-white) Tj ET',
    'BT /F1 14 Tf 3 Tr 0 0 0 rg 1 0 0 1 20 210 Tm (MARK-hidden-render3) Tj ET',
    'BT /F1 14 Tf 0 0 0 rg 1 0 0 1 20 900 Tm (MARK-hidden-offpage) Tj ET',
    'BT /F1 0.1 Tf 0 0 0 rg 1 0 0 1 20 190 Tm (MARK-hidden-tiny) Tj ET',
    'q /GS0 gs BT /F1 14 Tf 0 0 0 rg 1 0 0 1 20 170 Tm (MARK-hidden-alpha) Tj ET Q',
    'BT /F1 14 Tf 0 0 0 rg 1 0 0 1 20 150 Tm (MARK-hidden-covered) Tj ET',
    'q 1 1 1 rg 10 140 300 30 re f Q',
    'q 0 0 0 rg 0 260 200 40 re f Q',
    'BT /F1 14 Tf 0 0 0 rg 1 0 0 1 20 275 Tm (MARK-hidden-black) Tj ET',
  ].join('\n');
  const contents=d.newArray();
  const old=page.get('Contents');
  if(old.isArray())old.forEach(x=>contents.push(x));else contents.push(old);
  contents.push(d.addStream(hidden,d.newDictionary()));
  page.put('Contents',contents);
  const out=Uint8Array.from(d.saveToBuffer({incremental:'no',garbage:2,compress:'yes'}).asUint8Array());
  d.destroy();
  return out;
}

// Everything a recipient could extract: raw bytes, every decompressed
// stream, every dictionary string, and the extracted page text.
function haystack(bytes){
  const parts=[Buffer.from(bytes).toString('latin1')];
  const d=new pdf.PDFDocument(bytes);
  try{
    for(let i=1;i<d.countObjects();i++){
      const o=d.newIndirect(i);
      if(o.isStream()){try{parts.push(Buffer.from(o.readStream().asUint8Array()).toString('latin1'));}catch{}}
      const r=o.isStream()?o:o.resolve();
      if(r.isDictionary())parts.push(r.toString());
    }
    for(let i=0;i<d.countPages();i++){
      const p=d.loadPage(i);
      try{parts.push(p.toStructuredText('preserve-whitespace').asText());}finally{p.destroy();}
    }
  }finally{d.destroy();}
  return parts.join('\n');
}
const MARKERS=['MARK-widget-aa','MARK-widget-a','MARK-field-k','MARK-field-f','MARK-names-js',
  'MARK-open-action','MARK-doc-aa','MARK-page-aa','MARK-attachment-body','MARK-root-secret',
  'MARK-page-secret','MARK-annot-secret','MARK-sig-contents','ByteRange','SigFlags',
  'MARK-hidden-ocg','MARK-hidden-white','MARK-hidden-render3','MARK-hidden-offpage',
  'MARK-hidden-tiny','MARK-hidden-alpha','MARK-hidden-covered','MARK-hidden-black',
  '/JavaScript','EmbeddedFiles','/AA<<','/AF[','/EF<<','/OCProperties','/Perms','/DSS'];

const evil=hostile();
const before=haystack(evil);
for(const m of MARKERS)assert.ok(before.includes(m),'reproduced before fix: '+m);
assert.equal(hasDigitalSignature(evil),true,'reproduced: signature present');
const auditBefore=inventory(evil);
assert.equal(auditBefore.javascript,true);assert.equal(auditBefore.signature,true);
assert.ok(auditBefore.namedAttachments>=1&&auditBefore.associatedFiles);

for(const [label,out] of [['sanitize-only',sanitizeOutput(evil)],
                          ['strip-then-sanitize',sanitizeOutput(stripDigitalSignature(evil).bytes)]]){
  const after=haystack(out);
  for(const m of MARKERS)assert.ok(!after.includes(m),label+' removed: '+m);
  assert.equal(hasDigitalSignature(out),false,label+': no signature left');
  // Visible content survives: page text, white-on-dark, field value, link.
  assert.ok(after.includes('VISIBLE-WHITE-ON-DARK'),label+': white on dark kept');
  assert.ok(after.includes('visible-value'),label+': ordinary field value kept');
  assert.ok(after.includes('/Widget'),label+': ordinary widget kept');
  assert.ok(after.includes('/Link'),label+': internal link kept');
  assert.ok(after.includes('150'),label+': visible page text kept');
  // The hidden-info audit passes on the site's own output, clean.
  const audit=inventory(out);
  assert.ok(audit.entries.every(e=>!e.present),label+': no Info metadata');
  assert.equal(audit.documentId,false,label+': no document ID');
  assert.equal(audit.xmp,false);assert.equal(audit.namedAttachments,0);
  assert.equal(audit.associatedFiles,false);assert.equal(audit.javascript,false);
  assert.equal(audit.signature,false);assert.deepEqual(audit.thumbPages,[]);
}
// Sanitizing a clean document keeps it clean and readable.
const clean=sanitizeOutput(base);
assert.ok(haystack(clean).includes('150'));
assert.ok(inventory(clean).entries.every(e=>!e.present));
console.log('PASS security-output: field/widget JS, embedded files, signature, hidden text all removed; visible field/link/white-on-dark kept; audit clean on own output');
