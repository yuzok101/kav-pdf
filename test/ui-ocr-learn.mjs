import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile,mkdir} from 'node:fs/promises';
import {resolve,extname} from 'node:path';
import {chromium} from 'playwright';
import {readPdfText} from './read-pdf.mjs';
import {buildDenseFixture} from './dense-form.mjs';

// Yoni 2026-12-30: learn from every page, diagnose unrecognised pages,
// local Hebrew OCR for scans. Scanned page 7 (no text layer): click ->
// diagnosis + OCR -> word dialog -> correction learned -> download.
// Second open in the same browser: learning summary shows it.
const root=resolve('/home/hatch/workspace/kav-pdf/dist');
const out='/home/hatch/workspace/kav-pdf-qa/shots11';
await mkdir(out,{recursive:true});
const {bytes,meta}=await buildDenseFixture();
const mime={'.html':'text/html','.css':'text/css','.js':'text/javascript','.mjs':'text/javascript','.wasm':'application/wasm','.ttf':'font/ttf','.txt':'text/plain','.gz':'application/gzip'};
const s=createServer(async(q,r)=>{
try{const p=decodeURIComponent(new URL(q.url,'http://localhost').pathname);const f=resolve(root,'.'+(p==='/'?'/index.html':p));const b=await readFile(f);r.writeHead(200,{'Content-Type':mime[extname(f)]??'application/octet-stream'});r.end(b);}catch{r.writeHead(404);r.end();}});
await new Promise(r=>s.listen(0,'127.0.0.1',r));
const url=`http://127.0.0.1:${s.address().port}/`;
const browser=await chromium.launch({executablePath:process.env.CHROME,env:{...process.env,LANG:'C.UTF-8',LC_ALL:'C.UTF-8'}});
const errors=[];
const ctx=await browser.newContext({viewport:{width:1600,height:1000},acceptDownloads:true});
const p=await ctx.newPage();
p.on('pageerror',e=>errors.push(e.message));
p.on('console',m=>{if(m.type()==='error')errors.push(m.text());});
async function openDoc(){
  await p.goto(url);
  await p.waitForFunction(()=>!document.querySelector('#choose').disabled,{timeout:30000});
  await p.locator('#file').setInputFiles({name:'טופס סרוק.pdf',mimeType:'application/pdf',buffer:Buffer.from(bytes)});
  await p.locator('#paper').waitFor({state:'visible',timeout:30000});
  await p.waitForTimeout(700);
  // go to scanned page 7
  for(let i=0;i<6;i++){await p.locator('#page-side-next').click();await p.waitForTimeout(500);}
}
async function clickScanWord(){
  const box=await p.locator('#paper').boundingBox();
  const cx=(meta.scan.box[0]+meta.scan.box[2])/2,cy=meta.scan.baseline-5;
  await p.mouse.click(box.x+box.width*cx/595,box.y+box.height*cy/842);
}
try{
  await openDoc();
  await p.screenshot({path:out+'/scan-before.png'});
  await clickScanWord();
  await p.locator('#word-dialog[open]').waitFor({timeout:90000});
  const recognised=await p.locator('#word-text').inputValue();
  const note=await p.locator('#word-line').textContent();
  console.log('OCR recognised:',JSON.stringify(recognised),'note:',note);
  assert.ok(recognised.length>=3,'OCR word in dialog');
  assert.ok(/זוהה מהסריקה|למדתי/.test(note),'dialog explains OCR');
  await p.screenshot({path:out+'/scan-ocr-dialog.png'});
  // Correct it: this teaches the editor.
  await p.locator('#word-text').fill('מילהחדשה');
  await p.locator('#word-apply').click();
  await p.locator('#approve-bar').waitFor({state:'visible',timeout:30000});
  await p.waitForFunction(()=>!document.querySelector('#approve-commit').disabled,{timeout:30000});
  await p.screenshot({path:out+'/scan-after-edit.png'});
  await p.locator('#approve-commit').click();await p.waitForTimeout(900);
  const dlPromise=p.waitForEvent('download',{timeout:30000});
  await p.locator('#download').click();
  const dl=await dlPromise;
  assert.equal(dl.suggestedFilename(),'טופס סרוק.pdf','exact download name');
  const path=await dl.path();
  const text=await readPdfText(await readFile(path));
  console.log('download pages/text has new word:',text.includes('מילהחדשה'));
  assert.ok(text.includes('מילהחדשה'),'new word in output');
  // Learning panel
  await p.locator('#more-work > summary').click();await p.waitForTimeout(300);
  await p.locator('#learn-panel > summary').click();await p.waitForTimeout(300);
  const summary=await p.locator('#learn-summary').textContent();
  console.log('learn summary:',summary);
  assert.ok(/עמודים/.test(summary)&&/תיקוני מילים/.test(summary),'learn summary');
  await p.screenshot({path:out+'/learn-panel.png'});
  const stored=await p.evaluate(()=>localStorage.getItem('kav-pdf-learn-v1'));
  console.log('stored learning:',stored);
  assert.ok(stored&&JSON.parse(stored).ocrWords>0,'learning stored on device');
  // Second open: learning persists, OCR words clickable again.
  await openDoc();
  await clickScanWord();
  await p.locator('#word-dialog[open]').waitFor({timeout:90000});
  const second=await p.locator('#word-text').inputValue();
  const note2=await p.locator('#word-line').textContent();
  console.log('second open word:',JSON.stringify(second),'note:',note2);
  await p.screenshot({path:out+'/scan-second-open.png'});
  assert.deepEqual(errors,[],'zero console errors: '+errors.join(' | '));
  console.log('UI OCR+LEARN PASS');
}finally{await browser.close();s.close();}
