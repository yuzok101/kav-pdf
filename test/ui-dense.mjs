import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile,mkdir} from 'node:fs/promises';
import {resolve,extname} from 'node:path';
import {chromium} from 'playwright';
import {readPdfText} from './read-pdf.mjs';
import {buildDenseFixture,DENSE} from './dense-form.mjs';

// Desktop acceptance (Yoni 2026-12-29): word/number/date inside a dense
// table cell opens editing at 100%/150%/200% zoom with scrolling, hover
// highlights before click, insurance RTL table cells work, scanned page
// rewrites by area selection, download keeps the exact name and 7 pages.
const root=resolve('/home/hatch/workspace/kav-pdf/dist');
const out='/home/hatch/workspace/kav-pdf-qa/shots10';
await mkdir(out,{recursive:true});
const {bytes,meta}=await buildDenseFixture();
const fileName='טופס צפוף.pdf';
const mime={'.html':'text/html','.css':'text/css','.js':'text/javascript','.mjs':'text/javascript','.wasm':'application/wasm','.ttf':'font/ttf','.txt':'text/plain'};
const s=createServer(async(q,r)=>{
try{const p=new URL(q.url,'http://localhost').pathname;const f=resolve(root,'.'+(p==='/'?'/index.html':p));const b=await readFile(f);r.writeHead(200,{'Content-Type':mime[extname(f)]??'application/octet-stream'});r.end(b);}catch{r.writeHead(404);r.end();}});
await new Promise(r=>s.listen(0,'127.0.0.1',r));
const url=`http://127.0.0.1:${s.address().port}/`;
const browser=await chromium.launch({executablePath:process.env.CHROME,env:{...process.env,LANG:'C.UTF-8',LC_ALL:'C.UTF-8'}});
const errors=[];
async function openPage(viewport){
  const ctx=await browser.newContext({viewport,acceptDownloads:true,isMobile:viewport.width<500,hasTouch:viewport.width<500});
  const p=await ctx.newPage();
  p.on('pageerror',e=>errors.push(e.message));
  p.on('console',m=>{if(m.type()==='error')errors.push(m.text());});
  await p.goto(url);
  await p.waitForFunction(()=>!document.querySelector('#choose').disabled,{timeout:30000});
  await p.locator('#file').setInputFiles({name:fileName,mimeType:'application/pdf',buffer:Buffer.from(bytes)});
  await p.locator('#paper').waitFor({state:'visible',timeout:30000});
  await p.waitForTimeout(900);
  return {ctx,p};
}
async function point(p,x,y){
  await p.evaluate(({x,y})=>{
    const paper=document.querySelector('#paper'),canvas=document.querySelector('.paper-canvas');
    const r=paper.getBoundingClientRect(),c=canvas.getBoundingClientRect();
    const tx=r.left+r.width*x/595,ty=r.top+r.height*y/842;
    canvas.scrollLeft+=tx-(c.left+c.width/2);
    canvas.scrollTop+=ty-(c.top+c.height/2);
  },{x,y});
  await p.waitForTimeout(250);
  const box=await p.locator('#paper').boundingBox();
  return {x:box.x+box.width*x/595,y:box.y+box.height*y/842,box};
}
async function clickPdf(p,x,y){const pt=await point(p,x,y);await p.mouse.click(pt.x,pt.y);return pt;}
async function approve(p){
  await p.locator('#approve-bar').waitFor({state:'visible',timeout:30000});
  await p.waitForFunction(()=>!document.querySelector('#approve-commit').disabled,{timeout:30000});
  await p.locator('#approve-commit').click();
  await p.waitForTimeout(800);
}
async function dialogWord(p){
  await p.locator('#word-dialog[open]').waitFor({timeout:15000});
  return p.locator('#word-text').inputValue();
}
try{
  const {ctx,p}=await openPage({width:1600,height:1000});
  const box0=await p.locator('#paper').boundingBox();
  console.log('desktop paper width',Math.round(box0.width),'of 1600 viewport');
  assert.ok(box0.width>1000,'document fills desktop, width='+box0.width);
  await p.screenshot({path:out+'/desktop-after.png'});
  const t=meta.target,cx=(t.box[0]+t.box[2])/2,cy=t.baseline-4;
  // Hover highlights the word before any click.
  const hp=await point(p,cx,cy);
  await p.mouse.move(hp.x,hp.y);await p.waitForTimeout(400);
  assert.equal(await p.locator('#paper-highlight rect.hover').count(),1,'hover highlight shown');
  await p.screenshot({path:out+'/desktop-table-cell-before.png',
    clip:{x:Math.max(0,hp.x-420),y:Math.max(0,hp.y-160),width:760,height:320}});
  // Imprecise click right of the word (old UI refused here) at 100%.
  await clickPdf(p,562,cy);
  assert.ok((await dialogWord(p)).includes(DENSE.targetWord),'100% imprecise click picks target');
  await p.locator('#word-cancel').click();await p.waitForTimeout(300);
  // Date inside a dense cell opens as one unit.
  await clickPdf(p,360,cy);
  const dateVal=await dialogWord(p);
  assert.ok(/06\/12\/2026/.test(dateVal),'cell date as one unit: '+dateVal);
  await p.locator('#word-cancel').click();await p.waitForTimeout(300);
  // Zoom 150%: exact click after scrolling.
  await p.locator('#zoom-in').click();await p.locator('#zoom-in').click();
  assert.equal(await p.locator('#zoom-value').innerText(),'150%');
  await clickPdf(p,cx,cy);
  assert.ok((await dialogWord(p)).includes(DENSE.targetWord),'150% click picks target');
  await p.locator('#word-cancel').click();await p.waitForTimeout(300);
  // Zoom 200%: imprecise click in empty cell area, edit through download.
  await p.locator('#zoom-in').click();
  assert.equal(await p.locator('#zoom-value').innerText(),'200%');
  await p.screenshot({path:out+'/desktop-zoom200.png'});
  await clickPdf(p,t.box[0]-22,cy);
  assert.ok((await dialogWord(p)).includes(DENSE.targetWord),'200% imprecise click picks target');
  await p.locator('#word-text').fill('אושרבדיקה');
  await p.locator('#word-apply').click();await approve(p);
  const ap=await point(p,cx,cy);
  await p.screenshot({path:out+'/desktop-table-cell-after.png',
    clip:{x:Math.max(0,ap.x-420),y:Math.max(0,ap.y-160),width:760,height:320}});
  // Ctrl+wheel zoom.
  await p.mouse.move(800,500);
  await p.keyboard.down('Control');await p.mouse.wheel(0,-600);await p.keyboard.up('Control');
  await p.waitForTimeout(300);
  assert.ok(parseInt(await p.locator('#zoom-value').innerText())>200,'ctrl+wheel zoom in');
  await p.locator('#zoom-out').click();
  assert.equal(await p.locator('#zoom-value').innerText(),'200%');
  // Insurance RTL table on page 2 at 200%: name cell + ID cell.
  await p.locator('#page-list button').nth(1).click();await p.waitForTimeout(900);
  const ins=meta.ins;
  await clickPdf(p,(ins.nameWordBox[0]+ins.nameWordBox[2])/2,ins.baseline-5);
  assert.ok((await dialogWord(p)).includes(DENSE.insName),'insurance name cell at 200%');
  await p.screenshot({path:out+'/desktop-insurance-cell.png'});
  await p.locator('#word-cancel').click();await p.waitForTimeout(300);
  await clickPdf(p,(ins.idBox[0]+ins.idBox[2])/2,ins.baseline-5);
  assert.ok((await dialogWord(p)).includes(DENSE.insId),'insurance ID cell at 200%');
  await p.locator('#word-text').fill('987654321');
  await p.locator('#word-apply').click();await approve(p);
  // Scanned page 7: click arms area selection, drag frame, rewrite.
  await p.locator('#page-list button').nth(6).click();await p.waitForTimeout(900);
  const sc=meta.scan;
  await clickPdf(p,(sc.box[0]+sc.box[2])/2,155);
  await p.waitForTimeout(2500);
  if(!(await p.locator('#word-dialog[open]').count())){
    assert.ok((await p.locator('#notice').innerText()).includes('גררו מסגרת'),'scan click arms area selection');
    const a=await point(p,sc.box[0]-4,sc.box[1]-2);
    const boxS=await p.locator('#paper').boundingBox();
    const b={x:boxS.x+boxS.width*(sc.box[2]+4)/595,y:boxS.y+boxS.height*(sc.box[3]+2)/842};
    await p.mouse.move(a.x,a.y);await p.mouse.down();
    await p.mouse.move(b.x,b.y,{steps:14});await p.mouse.up();
    await p.locator('#word-dialog[open]').waitFor({timeout:15000});
  }
  assert.equal(await p.locator('#word-title').innerText(),'כתיבה מחדש על סריקה');
  await p.locator('#word-text').fill('מילהחדשה');
  await p.locator('#word-apply').click();await approve(p);
  await p.screenshot({path:out+'/desktop-scan-after.png'});
  const [d]=await Promise.all([p.waitForEvent('download'),p.locator('#download').click()]);
  assert.equal(d.suggestedFilename(),fileName,'exact download name');
  await d.saveAs(out+'/dense-result.pdf');
  const texts=await readPdfText(await readFile(out+'/dense-result.pdf'));
  assert.equal(texts.length,7,'download has 7 pages');
  const all=texts.join(' ');
  assert.ok(all.includes('אושרבדיקה'),'dense edit in download');
  assert.ok(!all.includes(DENSE.targetWord),'old dense word gone');
  assert.ok(all.includes('987654321'),'insurance ID edit in download');
  assert.ok(texts[6].includes('מילהחדשה'),'scan rewrite in download: '+texts[6]);
  await ctx.close();

  // Mobile still works: tap the dense cell word.
  const m=await openPage({width:390,height:844});
  const mp=await point(m.p,cx,cy);
  await m.p.touchscreen.tap(mp.x,mp.y);
  assert.ok((await dialogWord(m.p)).includes(DENSE.targetWord),'mobile tap picks target');
  await m.p.screenshot({path:out+'/mobile-after.png'});
  await m.p.locator('#word-cancel').click();
  const overflow=await m.p.evaluate(()=>document.documentElement.scrollWidth-innerWidth);
  assert.ok(overflow<=1,'mobile no horizontal overflow: '+overflow);
  await m.ctx.close();
  assert.deepEqual(errors,[],'console errors: '+errors.join(' | '));
  console.log('PASS ui-dense: desktop fills screen, hover highlight, table word/date at 100/150/200% + scroll, insurance RTL name/ID cells, scan area rewrite, exact-name 7-page download, mobile tap, zero console errors');
}finally{await browser.close();await new Promise(r=>s.close(r));}
