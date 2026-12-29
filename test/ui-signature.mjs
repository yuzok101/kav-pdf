import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile,mkdir,copyFile} from 'node:fs/promises';
import {resolve,extname} from 'node:path';
import {chromium} from 'playwright';
import {readPdfText} from '/home/hatch/workspace/kav-pdf/test/read-pdf.mjs';
import {hasDigitalSignature} from '../src/engine.mjs';
const root=resolve('/home/hatch/workspace/kav-pdf/dist');
const out='/home/hatch/workspace/kav-pdf-qa/shots9';
await mkdir(out,{recursive:true});
// Hebrew file name with spaces: the download must keep it exactly.
const hebrewName='אישור לימודים 2026.pdf';
await copyFile(out+'/signature-fixture.pdf',out+'/'+hebrewName);
const mime={'.html':'text/html','.css':'text/css','.js':'text/javascript','.mjs':'text/javascript','.wasm':'application/wasm','.ttf':'font/ttf','.txt':'text/plain'};
const s=createServer(async(q,r)=>{
try{const p=new URL(q.url,'http://localhost').pathname;const f=resolve(root,'.'+(p==='/'?'/index.html':p));const b=await readFile(f);r.writeHead(200,{'Content-Type':mime[extname(f)]??'application/octet-stream'});r.end(b);}catch{r.writeHead(404);r.end();}});
await new Promise(r=>s.listen(0,'127.0.0.1',r));
const url=`http://127.0.0.1:${s.address().port}/`;
const browser=await chromium.launch({executablePath:process.env.CHROME,env:{...process.env,LANG:'C.UTF-8',LC_ALL:'C.UTF-8'}});
const errors=[];
async function openPage(viewport,file=out+'/'+hebrewName){
  const ctx=await browser.newContext({viewport,acceptDownloads:true,isMobile:viewport.width<500,hasTouch:viewport.width<500});
  const p=await ctx.newPage();
  p.on('pageerror',e=>errors.push(e.message));
  p.on('console',m=>{console.log('BROWSER',m.type(),m.text());if(m.type()==='error')errors.push(m.text());});
  await p.goto(url);
  await p.waitForFunction(()=>!document.querySelector('#choose').disabled,{timeout:30000});
  const buf=await readFile(file);
  await p.locator('#file').setInputFiles({name:hebrewName,mimeType:'application/pdf',buffer:buf});
  await p.locator('#paper').waitFor({state:'visible',timeout:30000});
  await p.waitForTimeout(600);
  return {ctx,p};
}
async function clickPdf(p,x,y){
  const box=await p.locator('#paper').boundingBox();
  await p.mouse.click(box.x+box.width*x/595,box.y+box.height*y/842);
}
async function approve(p){
  try{await p.locator('#approve-bar').waitFor({state:'visible',timeout:30000});}
  catch(e){console.log('approve timeout, notice:',await p.locator('#notice').innerText());throw e;}
  await p.waitForFunction(()=>!document.querySelector('#approve-commit').disabled,{timeout:30000});
  await p.locator('#approve-commit').click();
  await p.waitForTimeout(700);
}
async function chooseSignature(p){
  await p.locator('#signature-btn').click();
  await p.locator('.sig-choice').first().waitFor({timeout:15000});
  await p.locator('.sig-choice').first().click();
  await p.locator('#signature-dialog[open]').waitFor({timeout:15000});
}
try{
  // Mobile: click signature -> dialog -> copy -> drag -> approve -> download
  // with the exact Hebrew file name.
  const {ctx,p}=await openPage({width:390,height:844});
  await p.screenshot({path:out+'/ui-mobile-before.png'});
  await chooseSignature(p);
  assert.equal(await p.locator('#signature-title').innerText(),'חתימה');
  await p.screenshot({path:out+'/ui-mobile-sig-dialog.png'});
  await p.locator('#sig-copy').click();
  await p.locator('#sig-place-bar').waitFor({state:'visible',timeout:10000});
  await p.locator('#sig-overlay').waitFor({state:'visible',timeout:10000});
  // Drag the copy upward.
  const ov=await p.locator('#sig-overlay').boundingBox();
  await p.mouse.move(ov.x+ov.width/2,ov.y+ov.height/2);
  await p.mouse.down();
  await p.mouse.move(ov.x+ov.width/2+40,ov.y-130,{steps:12});
  await p.mouse.up();
  await p.screenshot({path:out+'/ui-mobile-sig-drag.png'});
  await p.locator('#sig-place-ok').click();
  await approve(p);
  await p.screenshot({path:out+'/ui-mobile-after-copy.png'});
  console.log('download-name input:',await p.locator('#download-name').inputValue());
  const [d]=await Promise.all([p.waitForEvent('download'),p.locator('#download').click()]);
  assert.equal(d.suggestedFilename(),hebrewName,'download name: '+d.suggestedFilename());
  await d.saveAs(out+'/ui-result.pdf');
  const text=(await readPdfText(await readFile(out+'/ui-result.pdf'))).join(' ');
  assert.ok(text.includes('בברכה'),'text kept');
  // Line list must read logical Hebrew, not reversed.
  await p.locator('#more-work > summary').click();
  await p.locator('#line-list-box > summary').click();
  await p.waitForTimeout(800);
  const lines=await p.locator('#line-list button').allInnerTexts();
  assert.ok(lines.some(l=>l.includes('אישור לימודים')),'logical line list: '+JSON.stringify(lines));
  assert.ok(!lines.some(l=>l.includes('םידומיל')),'no reversed line: '+JSON.stringify(lines));
  await p.locator('#line-list-box').scrollIntoViewIfNeeded();
  await p.screenshot({path:out+'/ui-mobile-line-list.png'});
  await p.locator('#more-work > summary').click();
  // Multi-page: side buttons, edit on every page, one download at the end.
  assert.equal(await p.locator('#page-indicator').innerText(),'עמוד 1 מתוך 3');
  assert.ok(await p.locator('#page-side-next').isVisible(),'side next visible');
  await p.screenshot({path:out+'/ui-mobile-multipage.png'});
  await clickPdf(p,512,295);
  await p.locator('#word-dialog[open]').waitFor({timeout:15000});
  assert.equal(await p.locator('#word-text').inputValue(),'שלום');
  await p.locator('#word-text').fill('ברכה');
  await p.locator('#word-apply').click();await approve(p);
  await p.locator('#page-side-next').click();
  await p.waitForTimeout(800);
  assert.equal(await p.locator('#page-indicator').innerText(),'עמוד 2 מתוך 3');
  await clickPdf(p,415,295);
  await p.locator('#word-dialog[open]').waitFor({timeout:15000});
  assert.equal(await p.locator('#word-title').innerText(),'שינוי תאריך','word value: '+await p.locator('#word-text').inputValue());
  assert.equal(await p.locator('#word-text').inputValue(),'01/01/2027');
  await p.locator('#word-text').fill('02/02/2028');
  await p.locator('#word-apply').click();await approve(p);
  await p.locator('#page-side-next').click();
  await p.waitForTimeout(800);
  assert.equal(await p.locator('#page-indicator').innerText(),'עמוד 3 מתוך 3');
  await chooseSignature(p);
  await p.locator('#sig-copy').click();
  await p.locator('#sig-place-bar').waitFor({state:'visible',timeout:10000});
  await p.locator('#sig-place-ok').click();
  await approve(p);
  await p.locator('#page-side-prev').click();await p.waitForTimeout(600);
  await p.locator('#page-side-prev').click();await p.waitForTimeout(600);
  assert.equal(await p.locator('#page-indicator').innerText(),'עמוד 1 מתוך 3');
  const [d2]=await Promise.all([p.waitForEvent('download'),p.locator('#download').click()]);
  assert.equal(d2.suggestedFilename(),hebrewName,'multi download name');
  await d2.saveAs(out+'/ui-result-multi.pdf');
  const pages=await readPdfText(await readFile(out+'/ui-result-multi.pdf'));
  assert.equal(pages.length,3,'one file, 3 pages');
  const all=pages.join(' ');
  for(const want of ['ברכה','02/02/2028','שלישי'])assert.ok(all.includes(want),'multi present '+want);
  assert.ok(!all.includes('01/01/2027'),'old date gone');
  await ctx.close();

  // Desktop: logo click is not auto-selected as signature; manual area
  // selection copies; copy can move to page 2.
  const dsk=await openPage({width:1280,height:900});
  await clickPdf(dsk.p,490,72); // logo
  await dsk.p.waitForTimeout(1200);
  const logoTitle=await dsk.p.locator('#signature-dialog[open]').count()
    ?await dsk.p.locator('#signature-title').innerText():'';
  assert.notEqual(logoTitle,'חתימה','logo must not auto-select, got: '+logoTitle);
  if(logoTitle)await dsk.p.locator('#sig-cancel').click();
  // Generous nearest-word click may open word editing near the logo; close it.
  if(await dsk.p.locator('#word-dialog[open]').count())await dsk.p.locator('#word-cancel').click();
  // Vector signature on page 2 via page chip, copy back to page 1.
  await dsk.p.locator('#page-list button').nth(1).click();
  await dsk.p.waitForTimeout(700);
  await chooseSignature(dsk.p);
  assert.equal(await dsk.p.locator('#signature-title').innerText(),'חתימה','vector signature dialog');
  await dsk.p.locator('#sig-copy').click();
  await dsk.p.locator('#sig-place-bar').waitFor({state:'visible',timeout:10000});
  await dsk.p.locator('#sig-page-prev').click();
  await dsk.p.waitForTimeout(800);
  await dsk.p.screenshot({path:out+'/ui-desktop-sig-place-page1.png'});
  await dsk.p.locator('#sig-place-ok').click();
  await approve(dsk.p);
  await dsk.p.screenshot({path:out+'/ui-desktop-after.png'});
  await dsk.ctx.close();

  // Regression (Yoni): copy the signature to the right, delete the copy,
  // delete the original, undo/redo, download with the same name. The
  // fixture has a footer rule touching the signature box.
  const del=await openPage({width:390,height:844},out+'/signature-rule-fixture.pdf');
  await chooseSignature(del.p);
  await del.p.locator('#sig-copy').click();
  await del.p.locator('#sig-overlay').waitFor({state:'visible',timeout:10000});
  const ov2=await del.p.locator('#sig-overlay').boundingBox();
  const paperBox=await del.p.locator('#paper').boundingBox();
  const dragPx=Math.round(260*paperBox.width/595);
  await del.p.mouse.move(ov2.x+ov2.width/2,ov2.y+ov2.height/2);
  await del.p.mouse.down();
  await del.p.mouse.move(ov2.x+ov2.width/2+dragPx,ov2.y+ov2.height/2,{steps:12});
  await del.p.mouse.up();
  const ov3=await del.p.locator('#sig-overlay').boundingBox();
  const copyCenter=[(ov3.x+ov3.width/2-paperBox.x)*595/paperBox.width,
                    (ov3.y+ov3.height/2-paperBox.y)*842/paperBox.height];
  console.log('copy centre pdf coords:',copyCenter);
  await del.p.locator('#sig-place-ok').click();
  await approve(del.p);
  await del.p.screenshot({path:out+'/ui-mobile-two-signatures.png'});
  // Delete the right-hand copy, chosen via the dedicated signature
  // button: it highlights both detected signatures, tap the right one.
  await del.p.waitForTimeout(800);
  await del.p.locator('#signature-btn').click();
  await del.p.locator('.sig-choice').first().waitFor({timeout:15000});
  assert.equal(await del.p.locator('.sig-choice').count(),2,'two signatures highlighted');
  await del.p.screenshot({path:out+'/ui-mobile-signature-choices.png'});
  const choices=await del.p.locator('.sig-choice').all();
  let right=null,rightX=-1;
  for(const c of choices){const b=await c.boundingBox();if(b&&b.x>rightX){rightX=b.x;right=c;}}
  await right.click();
  await del.p.locator('#signature-dialog[open]').waitFor({timeout:15000});
  await del.p.locator('#sig-delete').click();
  await approve(del.p);
  // Delete the original.
  await chooseSignature(del.p);
  await del.p.locator('#sig-delete').click();
  await approve(del.p);
  await del.p.screenshot({path:out+'/ui-mobile-signatures-deleted.png'});
  // Undo brings the original back, redo deletes it again.
  await del.p.locator('#undo').click();await del.p.waitForTimeout(700);
  await del.p.screenshot({path:out+'/ui-mobile-delete-undo.png'});
  await del.p.locator('#redo').click();await del.p.waitForTimeout(700);
  const [d3]=await Promise.all([del.p.waitForEvent('download'),del.p.locator('#download').click()]);
  assert.equal(d3.suggestedFilename(),hebrewName,'delete-sequence download name');
  await d3.saveAs(out+'/ui-result-delete.pdf');
  await del.ctx.close();

  // Signed document: opens, word edit works, signature removed from copy.
  const sgn=await openPage({width:390,height:844},'/home/hatch/workspace/kav-pdf-qa/shots10/signed-fixture.pdf');
  assert.ok((await sgn.p.locator('#notice').innerText()).includes('חתום דיגיטלית'),'signed notice');
  await clickPdf(sgn.p,512,295);
  await sgn.p.locator('#word-dialog[open]').waitFor({timeout:15000});
  await sgn.p.locator('#word-text').fill('ברכה');
  await sgn.p.locator('#word-apply').click();await approve(sgn.p);
  assert.ok((await sgn.p.locator('#notice').innerText()).includes('החתימה הדיגיטלית הוסרה'),'removed notice: '+await sgn.p.locator('#notice').innerText());
  const [d4]=await Promise.all([sgn.p.waitForEvent('download'),sgn.p.locator('#download').click()]);
  assert.equal(d4.suggestedFilename(),hebrewName,'signed download name');
  await d4.saveAs(out+'/ui-result-signed.pdf');
  assert.equal(hasDigitalSignature(Uint8Array.from(await readFile(out+'/ui-result-signed.pdf'))),false,'signed output unsigned');
  await sgn.p.screenshot({path:out+'/ui-mobile-signed.png'});
  await sgn.ctx.close();
  // Empty signature field: opens and edits too.
  const emp=await openPage({width:390,height:844},'/home/hatch/workspace/kav-pdf-qa/shots10/empty-field-fixture.pdf');
  await clickPdf(emp.p,512,295);
  await emp.p.locator('#word-dialog[open]').waitFor({timeout:15000});
  await emp.p.locator('#word-text').fill('ברכה');
  await emp.p.locator('#word-apply').click();await approve(emp.p);
  await emp.ctx.close();

  // Table: clicking a word in a cell opens word editing, never the
  // signature; clicking the signature graphic itself also does not
  // open signature (only the dedicated button does).
  const tbl=await openPage({width:390,height:844},'/home/hatch/workspace/kav-pdf-qa/shots10/table-fixture.pdf');
  await clickPdf(tbl.p,470,248);
  await tbl.p.locator('#word-dialog[open]').waitFor({timeout:15000});
  assert.equal(await tbl.p.locator('#signature-dialog[open]').count(),0,'table word is not signature');
  await tbl.p.screenshot({path:out+'/ui-mobile-table-word.png'});
  await tbl.p.locator('#word-text').fill('משה');
  await tbl.p.locator('#word-apply').click();await approve(tbl.p);
  await clickPdf(tbl.p,160,632);
  await tbl.p.waitForTimeout(1500);
  assert.equal(await tbl.p.locator('#signature-dialog[open]').count(),0,'plain tap on signature graphic does not open signature');
  if(await tbl.p.locator('#word-dialog[open]').count())await tbl.p.locator('#word-cancel').click();
  // Dedicated button highlights it; dialog defaults to only-signature.
  await tbl.p.locator('#signature-btn').click();
  await tbl.p.locator('.sig-choice').first().waitFor({timeout:15000});
  await tbl.p.locator('.sig-choice').first().click();
  await tbl.p.locator('#signature-dialog[open]').waitFor({timeout:15000});
  assert.ok(await tbl.p.locator('#sig-trim-only').isChecked(),'only-signature is default');
  await tbl.p.screenshot({path:out+'/ui-mobile-signature-trim.png'});
  await tbl.p.locator('#sig-cancel').click();
  // Hamburger menu contains the secondary options.
  await tbl.p.locator('#more-work > summary').click();
  await tbl.p.waitForTimeout(500);
  assert.ok(await tbl.p.locator('#instruct').isVisible(),'hamburger contains instruction');
  await tbl.p.screenshot({path:out+'/ui-mobile-hamburger.png'});
  await tbl.p.locator('#more-work > summary').click();
  await tbl.ctx.close();

  assert.deepEqual(errors,[],'console errors: '+errors.join(' | '));
  console.log('PASS ui signature: mobile click-copy-drag-approve, Hebrew download name exact, logical line list, 3-page side-button editing with one download; desktop logo rejected, vector signature copied to other page, copy-then-delete-both with undo/redo over footer rule; zero console errors');
}finally{await browser.close();await new Promise(r=>s.close(r));}
