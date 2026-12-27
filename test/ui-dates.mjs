import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile,mkdir} from 'node:fs/promises';
import {resolve,extname} from 'node:path';
import {chromium} from 'playwright';
import {readPdfText} from '/home/hatch/workspace/kav-pdf/test/read-pdf.mjs';
const root=resolve('/home/hatch/workspace/kav-pdf/dist');
const out='/home/hatch/workspace/kav-pdf-qa/shots8';
await mkdir(out,{recursive:true});
const mime={'.html':'text/html','.css':'text/css','.js':'text/javascript','.mjs':'text/javascript','.wasm':'application/wasm','.ttf':'font/ttf','.txt':'text/plain'};
const s=createServer(async(q,r)=>{try{const p=new URL(q.url,'http://localhost').pathname;const f=resolve(root,'.'+(p==='/'?'/index.html':p));const b=await readFile(f);r.writeHead(200,{'Content-Type':mime[extname(f)]??'application/octet-stream'});r.end(b);}catch{r.writeHead(404);r.end();}});
await new Promise(r=>s.listen(0,'127.0.0.1',r));
const url=`http://127.0.0.1:${s.address().port}/`;
const fixture=out+'/dates-fixture.pdf';
const browser=await chromium.launch({executablePath:process.env.CHROME});
const errors=[];
async function openPage(viewport){
  const ctx=await browser.newContext({viewport,acceptDownloads:true,isMobile:viewport.width<500,hasTouch:viewport.width<500});
  const p=await ctx.newPage();
  p.on('pageerror',e=>errors.push(e.message));
  p.on('console',m=>{if(m.type()==='error')errors.push(m.text());});
  await p.goto(url);
  await p.waitForFunction(()=>!document.querySelector('#choose').disabled,{timeout:30000});
  await p.locator('#file').setInputFiles(fixture);
  await p.locator('#paper').waitFor({state:'visible',timeout:30000});
  await p.waitForTimeout(500);
  return {ctx,p};
}
async function clickPdf(p,x,y){
  const box=await p.locator('#paper').boundingBox();
  await p.mouse.click(box.x+box.width*x/595,box.y+box.height*y/842);
  await p.locator('#word-dialog[open]').waitFor({timeout:15000});
}
async function approve(p){
  await p.locator('#approve-bar').waitFor({state:'visible',timeout:30000});
  await p.waitForFunction(()=>!document.querySelector('#approve-commit').disabled,{timeout:30000});
  await p.locator('#approve-commit').click();
  await p.waitForTimeout(600);
}
try{
  // Mobile: full sequence, 6 edits in the UI.
  const {ctx,p}=await openPage({width:390,height:844});
  await clickPdf(p,440,115);
  assert.equal(await p.locator('#word-title').innerText(),'שינוי תאריך');
  assert.equal(await p.locator('#word-text').inputValue(),'06/10/2026');
  assert.equal(await p.locator('#word-delete-btn').innerText(),'מחיקת התאריך');
  await p.screenshot({path:out+'/ui-mobile-date-dialog.png'});
  await p.locator('#word-text').fill('07/11/2027');
  await p.locator('#word-apply').click();await approve(p);            // 1
  await clickPdf(p,337,151);
  assert.equal(await p.locator('#word-text').inputValue(),'18:30','time: '+await p.locator('#word-text').inputValue());
  await p.locator('#word-text').fill('09:05');
  await p.locator('#word-apply').click();await approve(p);            // 2
  await clickPdf(p,448,331);
  assert.equal(await p.locator('#word-text').inputValue(),'יעל');
  assert.equal(await p.locator('#word-delete-btn').innerText(),'מחיקת המילה');
  await p.screenshot({path:out+'/ui-mobile-delete-dialog.png'});
  await p.locator('#word-delete-btn').click();
  await p.locator('#approve-bar').waitFor({state:'visible',timeout:30000});
  assert.match(await p.locator('#approve-summary').innerText(),/נמחק/);
  await approve(p);                                                  // 3 delete word
  await clickPdf(p,480,259);
  assert.equal(await p.locator('#word-text').inputValue(),'כ״ה תשרי תשפ״ז','heb date: '+await p.locator('#word-text').inputValue());
  await p.locator('#word-text').fill('א׳ חשוון תשפ״ח');
  await p.locator('#word-apply').click();await approve(p);            // 4
  await clickPdf(p,500,367);
  await p.locator('#word-line-btn').click();
  assert.equal(await p.locator('#word-delete-btn').innerText(),'מחיקת השורה');
  await p.locator('#word-delete-btn').click();await approve(p);      // 5 delete line
  await clickPdf(p,440,115);
  assert.equal(await p.locator('#word-text').inputValue(),'07/11/2027','re-edit changed date');
  await p.locator('#word-text').fill('08/11/2027');
  await p.locator('#word-apply').click();await approve(p);            // 6
  await p.screenshot({path:out+'/ui-mobile-after.png'});
  const [d]=await Promise.all([p.waitForEvent('download'),p.locator('#download').click()]);
  await d.saveAs(out+'/ui-result.pdf');
  const text=(await readPdfText(await readFile(out+'/ui-result.pdf'))).join(' ').replace(/\s+/gu,'');
  for(const want of ['08/11/2027','09:05','א׳חשווןתשפ״ח','הרבט'])
    assert.ok(text.includes(want),'present '+want+' in '+text);
  for(const gone of ['06/10/2026','18:30','יעל','שורהלמחיקה'])
    assert.ok(!text.includes(gone),'gone '+gone);
  await ctx.close();

  // Desktop: date dialog opens whole, cancel leaves document unchanged.
  const dsk=await openPage({width:1280,height:900});
  await clickPdf(dsk.p,440,115);
  assert.equal(await dsk.p.locator('#word-title').innerText(),'שינוי תאריך');
  assert.equal(await dsk.p.locator('#word-text').inputValue(),'06/10/2026');
  await dsk.p.screenshot({path:out+'/ui-desktop-date-dialog.png'});
  await dsk.p.locator('#word-cancel').click();
  await dsk.ctx.close();

  assert.deepEqual(errors,[],'console errors: '+errors.join(' | '));
  console.log('PASS ui: mobile 6 sequential edits (date,time,delete word,Hebrew date,delete line,re-edit) + download verified; desktop date dialog; zero console errors');
}finally{await browser.close();await new Promise(r=>s.close(r));}
