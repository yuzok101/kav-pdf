import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile,mkdir,copyFile} from 'node:fs/promises';
import {resolve,extname} from 'node:path';
import {chromium} from 'playwright';
import {readPdfText} from '/home/hatch/workspace/kav-pdf/test/read-pdf.mjs';
const root=resolve('/home/hatch/workspace/kav-pdf/dist');
const out='/home/hatch/workspace/kav-pdf-qa/shots9';
await mkdir(out,{recursive:true});
// Hebrew file name with spaces: the download must keep it exactly.
const hebrewName='אישור לימודים 2026.pdf';
await copyFile(out+'/signature-fixture.pdf',out+'/'+hebrewName);
const mime={'.html':'text/html','.css':'text/css','.js':'text/javascript','.mjs':'text/javascript','.wasm':'application/wasm','.ttf':'font/ttf','.txt':'text/plain'};
const s=createServer(async(q,r)=>{try{const p=new URL(q.url,'http://localhost').pathname;const f=resolve(root,'.'+(p==='/'?'/index.html':p));const b=await readFile(f);r.writeHead(200,{'Content-Type':mime[extname(f)]??'application/octet-stream'});r.end(b);}catch{r.writeHead(404);r.end();}});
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
try{
  // Mobile: click signature -> dialog -> copy -> drag -> approve -> download
  // with the exact Hebrew file name.
  const {ctx,p}=await openPage({width:390,height:844});
  await p.screenshot({path:out+'/ui-mobile-before.png'});
  await clickPdf(p,160,632);
  await p.locator('#signature-dialog[open]').waitFor({timeout:15000});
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
  await clickPdf(p,160,632);
  await p.locator('#signature-dialog[open]').waitFor({timeout:15000});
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
  // Vector signature on page 2 via page chip, copy back to page 1.
  await dsk.p.locator('#page-list button').nth(1).click();
  await dsk.p.waitForTimeout(700);
  await clickPdf(dsk.p,185,655);
  await dsk.p.locator('#signature-dialog[open]').waitFor({timeout:15000});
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

  assert.deepEqual(errors,[],'console errors: '+errors.join(' | '));
  console.log('PASS ui signature: mobile click-copy-drag-approve, Hebrew download name exact, logical line list, 3-page side-button editing with one download; desktop logo rejected, vector signature copied to other page; zero console errors');
}finally{await browser.close();await new Promise(r=>s.close(r));}
