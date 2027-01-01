import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile,mkdir} from 'node:fs/promises';
import {resolve,extname} from 'node:path';
import {chromium} from 'playwright';
import {buildDenseFixture} from './dense-form.mjs';

// Yoni 2027-01-01 (mobile screenshot): after two edits, clicking a word
// on an official framed form gave "לא נמצאה מילה קריאה במקום הזה" and
// no word could be chosen. An edit that flattens the page leaves a
// picture plus only the new line as text; the anti-OCR guard mistook
// that sparse text for a full text layer. Reproduce exactly: edit a
// scanned word (flattens, sparse text), approve, then click another
// pictured word — OCR must open editing again, never the dead end.
// Desktop and mobile.
const root=resolve('/home/hatch/workspace/kav-pdf/dist');
const out='/home/hatch/workspace/kav-pdf-qa/shots14';
await mkdir(out,{recursive:true});
const {bytes,meta}=await buildDenseFixture();
const mime={'.html':'text/html','.css':'text/css','.js':'text/javascript','.mjs':'text/javascript','.wasm':'application/wasm','.ttf':'font/ttf','.txt':'text/plain','.gz':'application/gzip'};
const s=createServer(async(q,r)=>{
try{const p=decodeURIComponent(new URL(q.url,'http://localhost').pathname);const f=resolve(root,'.'+(p==='/'?'/index.html':p));const b=await readFile(f);r.writeHead(200,{'Content-Type':mime[extname(f)]??'application/octet-stream'});r.end(b);}catch{r.writeHead(404);r.end();}});
await new Promise(r=>s.listen(0,'127.0.0.1',r));
const url=`http://127.0.0.1:${s.address().port}/`;
const browser=await chromium.launch({executablePath:process.env.CHROME,env:{...process.env,LANG:'C.UTF-8',LC_ALL:'C.UTF-8'}});
const errors=[];
async function run(viewport,label){
  const ctx=await browser.newContext({viewport,acceptDownloads:true,isMobile:viewport.width<500,hasTouch:viewport.width<500});
  const p=await ctx.newPage();
  p.on('pageerror',e=>errors.push(label+': '+e.message));
  p.on('console',m=>{if(m.type()==='error')errors.push(label+': '+m.text());});
  await p.goto(url);
  await p.waitForFunction(()=>!document.querySelector('#choose').disabled,{timeout:30000});
  await p.locator('#file').setInputFiles({name:'טופס רשמי.pdf',mimeType:'application/pdf',buffer:Buffer.from(bytes)});
  await p.locator('#paper').waitFor({state:'visible',timeout:30000});
  await p.waitForTimeout(700);
  for(let i=0;i<6;i++){await p.locator('#page-side-next').click();await p.waitForTimeout(450);}
  const tap=async(x,y)=>{
    const box=await p.locator('#paper').boundingBox();
    const px=box.x+box.width*x/595,py=box.y+box.height*y/842;
    if(viewport.width<500)await p.touchscreen.tap(px,py);else await p.mouse.click(px,py);
  };
  const approve=async()=>{
    await p.locator('#approve-bar').waitFor({state:'visible',timeout:30000});
    await p.waitForFunction(()=>!document.querySelector('#approve-commit').disabled,{timeout:30000});
    await p.locator('#approve-commit').click();await p.waitForTimeout(900);
  };
  const sc=meta.scan,cx=(sc.box[0]+sc.box[2])/2;
  // Edit 1: scanned word -> flatten, sparse text layer remains.
  await tap(cx,sc.baseline-5);
  await p.locator('#word-dialog[open]').waitFor({timeout:90000});
  await p.locator('#word-text').fill('מילהראשונה');
  await p.locator('#word-apply').click();await approve();
  // Edit 2: the changed word itself is real text now.
  await tap(cx,sc.baseline-5);
  await p.locator('#word-dialog[open]').waitFor({timeout:30000});
  await p.locator('#word-text').fill('מילהשנייה');
  await p.locator('#word-apply').click();await approve();
  // Edit 3: a pictured word elsewhere on the page — this was the dead
  // end. OCR must open editing instead of the "no word" notice.
  await tap(500,85);
  await p.locator('#word-dialog[open]').waitFor({timeout:90000});
  const notice=await p.locator('#notice').innerText();
  assert.ok(!notice.includes('לא נמצאה מילה קריאה'),label+': no dead-end notice, got: '+notice);
  const recognised=await p.locator('#word-text').inputValue();
  console.log(label,'third click recognised:',JSON.stringify(recognised));
  assert.ok(recognised.length>=2,label+': OCR word in dialog');
  await p.locator('#word-text').fill('שורהחדשה');
  await p.locator('#word-apply').click();await approve();
  await p.screenshot({path:`${out}/${label}-after-third-edit.png`});
  await ctx.close();
}
try{
  await run({width:1600,height:1000},'desktop');
  await run({width:390,height:844},'mobile');
  assert.deepEqual(errors,[],'console errors: '+errors.join(' | '));
  console.log('PASS ui-sequence: after flattening edits, pictured words open OCR editing again (desktop+mobile), no dead-end notice, zero console errors');
}finally{await browser.close();await new Promise(r=>s.close(r));}
