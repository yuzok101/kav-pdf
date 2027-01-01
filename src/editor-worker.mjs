import { advanced,allowedKind,stampText } from './phase.mjs';
import { readOutlines } from './outlines.mjs';
import * as pdf from 'mupdf';
import { getDocument,GlobalWorkerOptions } from 'pdfjs-dist';
import pdfWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import fontRaw from './edit-font.ttf?inline';
import { gate, LIMITS, Refusal, stop, render, stripDigitalSignature, hasDigitalSignature, sanitizeOutput, replaceLine, replaceLineStyled, replaceAtGeometry, replaceFlattened, locateFullLine, locateWord, wordAt, pageLines, pageWords, visual } from './engine.mjs';
import { fontBytes, closestFont, latinCompanion } from './fonts.mjs';
import { inventory,plainText } from './document-info.mjs';
import { localSearch } from './search-local.mjs';
import { signatureAt,signaturePreview,placeSignature,detectSignatures } from './signature.mjs';
import { runOperation,imageDimensions } from './operations.mjs';
GlobalWorkerOptions.workerSrc=pdfWorker;
const font=Uint8Array.from(atob(fontRaw.split(',')[1]),c=>c.charCodeAt(0));
const overlay=new Set(['image','add-text','drawn-mark','stamp']);
const assembly=new Set(['reorder','omit','split','merge']);
const same=(a,b)=>a.length===b.length&&a.every((v,i)=>v===b[i]);
const shapeSafe=bytes=>{if(!(bytes instanceof Uint8Array)||bytes.length>LIMITS.bytes)stop('limit');if(String.fromCharCode(...bytes.subarray(0,5))!=='%PDF-')stop('not-pdf');};
const text=(items)=>items.map(x=>(x.str??'')+(x.hasEOL?'\n':'')).join('');
async function readerRaw(bytes,detail=false){
 const task=getDocument({data:Uint8Array.from(bytes),disableFontFace:true,useSystemFonts:false,isEvalSupported:false,verbosity:0,stopAtErrors:true,disableAutoFetch:true});
 try{const doc=await task.promise,result=[];if(doc.numPages>LIMITS.pages)stop('limit');
  for(let n=1;n<=doc.numPages;n++){
   const p=await doc.getPage(n), tx=(await p.getTextContent()).items;
   if(!detail){result.push(text(tx));continue;}
   const viewport=p.getViewport({scale:1});
   let line='',lines=[],y=null,lastHasEOL=false,size=0,parts=[],fragments=[],multi=false;
   const save=()=>{if(!line.trim())return;const f=fragments.sort((a,b)=>a.x-b.x);if(f.some((r,i)=>i>0&&r.x-f[i-1].end>viewport.width*.13))multi=true;lines.push({text:line.trim(),y,size,position:parts.length===1&&p.rotate===0?parts[0]:null});};
   for(const t of tx){
    if(!('str' in t))continue;
    const [x,yy]=viewport.convertToViewportPoint(t.transform[4],t.transform[5]);
    if(y!==null&&(Math.abs(yy-y)>2||lastHasEOL)){save();line='';y=null;size=0;parts=[];fragments=[];}
    if(t.str.trim()){
     if(y===null)y=yy;
     if(Number.isFinite(x)&&Number.isFinite(t.width))fragments.push({x,end:x+t.width});
     if(['rtl','ltr'].includes(t.dir)&&Number.isFinite(t.width)&&t.width>0)parts.push({x,y:yy,width:t.width,dir:t.dir});
     else parts.push(null);
    }
    line+=t.str;lastHasEOL=t.hasEOL;size=Math.max(size,Math.hypot(t.transform[2],t.transform[3]));
   }
   save();
   result.push({lines:lines.slice(0,801),width:viewport.width,height:viewport.height,text:!!text(tx).trim(),multi,bounded:lines.length<=800});
  }return result;
 }finally{await task.destroy();}
}

// Reader cache: the same bytes are read several times per edit
// (info / current / engine verification). On a 100-page document each
// full pdf.js pass costs ~0.5s, so cache by a strong sampled hash.
const readerCache=new Map();
function fingerprint(bytes,detail){
 let h=2166136261>>>0;const step=Math.max(1,Math.floor(bytes.length/8192));
 for(let i=0;i<bytes.length;i+=step){h^=bytes[i];h=Math.imul(h,16777619);}
 return bytes.length+':'+(h>>>0)+':'+(detail?1:0);
}
async function reader(bytes,detail=false){
 const key=fingerprint(bytes,detail);
 if(readerCache.has(key))return readerCache.get(key);
 const result=await readerRaw(bytes,detail);
 if(readerCache.size>=6)readerCache.delete(readerCache.keys().next().value);
 readerCache.set(key,result);
 return result;
}
// Fast final page info from MuPDF (dims + has-text) instead of a full
// pdf.js detail pass over every page after each edit.
function finalPagesFast(bytes){
 const d=new pdf.PDFDocument(bytes);try{
  const out=[];
  for(let i=0;i<d.countPages();i++){
   const p=d.loadPage(i);try{
    const [x,y,r,b]=p.getBounds();
    let text=false;
    try{text=p.toStructuredText('preserve-whitespace').asText().trim().length>0;}catch{}
    out.push({width:r-x,height:b-y,text,bounded:true});
   }finally{p.destroy();}
  }
  return out;
 }finally{d.destroy();}
}

// Single-page logical text for engine verification: other pages are
// proven unchanged by MuPDF snapshots, so pdf.js need not re-read a
// 100-page document twice per edit.
const pageTextCache=new Map();
async function readerOnePage(bytes,index){
 const key=fingerprint(bytes,false)+':'+index;
 if(pageTextCache.has(key))return pageTextCache.get(key);
 const task=getDocument({data:Uint8Array.from(bytes),disableFontFace:true,useSystemFonts:false,isEvalSupported:false,verbosity:0,stopAtErrors:true,disableAutoFetch:true});
 try{const doc=await task.promise;const p=await doc.getPage(index+1);
  const result=text((await p.getTextContent()).items);
  if(pageTextCache.size>=8)pageTextCache.delete(pageTextCache.keys().next().value);
  pageTextCache.set(key,result);
  return result;
 }finally{await task.destroy();}
}
function geometryReader(index){
 // MuPDF structured text for the edited page only: pdf.js re-parsing a
 // 100-page document twice per edit cost ~0.8s. Both sides (before /
 // after) use the same reader, so the char-count verification holds.
 return async bytes=>{
  const d=new pdf.PDFDocument(bytes);try{
   const n=d.countPages(),arr=Array(n).fill('');
   if(index>=0&&index<n){
    const p=d.loadPage(index);try{
     arr[index]=p.toStructuredText('preserve-whitespace').asText();
    }finally{p.destroy();}
   }
   return arr;
  }finally{d.destroy();}
 };
}
function approved(bytes){shapeSafe(bytes);const d=new pdf.PDFDocument(bytes);try{const n=gate(d);for(let i=0;i<n;i++){
  const p=d.loadPage(i);try{const [x,y,r,b]=p.getBounds(),w=Math.ceil(r-x),h=Math.ceil(b-y);if(w<1||h<1)stop('unreadable');}finally{p.destroy();}
 }return n;}finally{d.destroy();}}
// An embedded page thumbnail would go stale after an edit; strip it from
// the output instead of refusing the document.
function stripThumbnails(bytes){
 const d=new pdf.PDFDocument(bytes);
 try{
  let changed=false;
  for(let i=0;i<d.countPages();i++){const page=d.findPage(i);if(!page.get('Thumb').isNull()){page.delete('Thumb');changed=true;}}
  if(!changed)return bytes;
  const buf=d.saveToBuffer({incremental:'no',garbage:2,compress:'yes'});
  try{return Uint8Array.from(buf.asUint8Array());}finally{buf.destroy();}
 }finally{d.destroy();}
}
function publicPages(p){return p.map(({width,height,text,bounded})=>({width,height,text,bounded}));}
function titleAt(p){
 const pool=p.lines.filter(x=>x.y>0&&x.y<=p.height*.33&&x.size>=15&&x.text.length>=3&&x.text.length<=80).sort((a,b)=>b.size-a.size||a.y-b.y);
 if(!p.bounded||!pool.length)return null;
 if(pool.length>1&&pool[0].size<pool[1].size*1.2)return null;
 return pool[0].text;
}
function requestRefusal(reason,index=null){return {ok:false,reason,index};}
function targetFor(step,info){
 if(step.kind==='title'){
  const page=info[step.page];const old=page&&titleAt(page);
  if(!old)return requestRefusal('title');
  return {...step,kind:'replace',old,title:true};
 }
 if(step.kind==='replace'){
  const loose=s=>s.replace(/[\t \u00a0\u202f]+/gu,' ').replace(/[״“”„]/gu,'"');
  const find=(fn)=>info.flatMap((p,i)=>(step.page===null||step.page===i)&&p.bounded?p.lines.filter(l=>fn(l.text)).map(l=>({page:i,line:l.text})):[]);
  if(info.some((p,i)=>(step.page===null||step.page===i)&&!p.bounded))return requestRefusal('exact-target');
  const exact=find(s=>s===step.old);
  const list=exact.length?exact:find(s=>loose(s)===loose(step.old));
  if(list.length>1)return {...requestRefusal(new Set(list.map(x=>x.page)).size>1?'ambiguous':'ambiguous-in-page'),count:list.length};
  if(list.length===1)return {...step,page:list[0].page,old:list[0].line,normalized:!exact.length};
  return requestRefusal('exact-target');
 }
 return {...step};
}
async function edit(bytes,steps,extra){
 // Signed documents edit normally; the digital signature is removed
 // from the edited copy so no broken signature remains.
 const stripped=stripDigitalSignature(bytes);
 const signatureRemoved=stripped.removed;
 bytes=stripped.bytes;
 if(extra?.length)extra=extra.map(b=>stripDigitalSignature(b).bytes);
 const n=approved(bytes);
 const needInfo=Array.isArray(steps)&&steps.some(st=>(st.kind==='replace'||st.kind==='title')&&!st.geometry);
 const info=needInfo?await reader(bytes,true):null;if(info&&info.length!==n)stop('output');
 if(!Array.isArray(steps)||steps.length<1||steps.length>4)stop('request');
 let working=bytes, ids=Array.from({length:n},(_,i)=>i), changes=[], affected=new Set(), flattened=[];
 for(const [j,step] of steps.entries()){
  if(!step||typeof step.kind!=='string'||!allowedKind(step.kind))return requestRefusal('request',j);
  const index=ids.indexOf(step.page);
  if(step.page!==null&&index<0)return requestRefusal('page-plan',j);
  let out,sources=[working],finalIds=ids,hit=index;
  if(step.kind==='replace'||step.kind==='title'){
   const current=step.geometry?null:await reader(working,true);
   let target=step.geometry?{...step,page:index}:targetFor({...step,page:index<0?null:index},current);
   if(target.ok===false){
     // Whole-line matching failed (fragmented real documents): locate the
     // line geometrically and rewrite it in place instead of refusing.
     const normT=t=>t.replace(/\s+/gu,'');
     const found=[];
     for(let pi=0;pi<current.length;pi++){if(index>=0&&pi!==index)continue;
       for(const line of pageLines(working,pi))if(normT(line.text)===normT(step.old)||normT(visual(line.text))===normT(step.old))found.push({page:pi,line});}
     if(found.length!==1)return requestRefusal(target.reason,j);
     target={...step,page:found[0].page,geometry:{box:found[0].line.box,size:found[0].line.size,mode:'line'}};
   }
   hit=target.page;
   const geometryEdit=async()=>{
     const explicit=!!(step.fontId&&step.fontId!=='original');
     const chosenId=explicit?step.fontId:closestFont(target.geometry.fontName??'');
     const bytes=step.fontBytes??await fontBytes(chosenId);
     if(!bytes)return {ok:false,reason:'missing-glyph'};
     // Full weight/family set so the engine can match the original
     // bold/serif exactly and rewrite a whole line at the same size.
     const [sans,sansBold,serif,serifBold,latin,latinBold,latinSerif,latinSerifBold]=await Promise.all(
       ['sans','sans-bold','serif','serif-bold','latin-sans','latin-sans-bold','latin-serif','latin-serif-bold'].map(fontBytes));
     const opts={page:hit,box:target.geometry.box,baseline:target.geometry.baseline,
       size:target.geometry.size,oldText:target.geometry.scan?null:target.old,newText:target.replacement,
       rtl:target.geometry.rtl,delete:!!step.delete,
       fontBytes:bytes,fallbackBytes:step.fallbackBytes??await fontBytes(latinCompanion(chosenId)),
       fontSet:{sans,sansBold,serif,serifBold,latin,latinBold,latinSerif,latinSerifBold},
       explicitFont:explicit,
       sizeOverride:step.sizeOverride??null};
     let result=await replaceAtGeometry(working,opts,geometryReader(hit));
     // Last resort, always works on a regular document: flatten the page.
     // Only a real signature / password protection may still refuse.
     if(!result.ok&&!['protected'].includes(result.reason))
       result=await replaceFlattened(working,opts,geometryReader(hit));
     return result;
   };
   if(step.fontId&&step.fontId!=='original'||step.sizeOverride){
     if(target.geometry)out=await geometryEdit();
     else{
       const chosenId=step.fontId&&step.fontId!=='original'?step.fontId:closestFont('');
       const bytes=step.fontBytes??await fontBytes(chosenId);
       if(!bytes)return requestRefusal('missing-glyph',j);
       out=await replaceLineStyled(working,target.old,target.replacement,reader,hit,bytes,step.sizeOverride??null,step.fallbackBytes??await fontBytes(latinCompanion(chosenId)));
       if(!out.ok&&!['protected'].includes(out.reason)){
         const normT=t=>t.replace(/\s+/gu,'');
         const line=pageLines(working,hit).find(l=>normT(l.text)===normT(target.old)||normT(visual(l.text))===normT(target.old));
         if(line){target.geometry={box:line.box,size:line.size,mode:'line'};out=await geometryEdit();}
       }
     }
   }else if(step.delete||target.geometry&&[...target.replacement].length!==[...target.old].length){
     out=target.geometry?await geometryEdit():{ok:false,reason:'not-found'};
   }else{
     out=await replaceLine(working,target.old,target.replacement,reader,hit);
     if(!out.ok&&!target.geometry&&!['protected'].includes(out.reason)){
       const found=locateWord(working,hit,target.old);
       if(found)target.geometry={box:found.box,baseline:found.baseline,size:found.size,fontName:found.fontName,mode:'word'};
     }
     if(!out.ok&&target.geometry&&!['protected'].includes(out.reason))out=await geometryEdit();
     else if(!out.ok&&out.reason==='missing-glyph'&&step.approveClosestFont){
       const bytes=await fontBytes(closestFont(out.fontName??''));
       if(bytes)out=await replaceLineStyled(working,target.old,target.replacement,reader,hit,bytes,null,await fontBytes(latinCompanion(closestFont(''))));
     }
   }
   if(out.ok)changes.push({kind:'replace',id:ids[hit],old:target.geometry?.scan?'טקסט סרוק':target.old,next:target.replacement,title:target.title??false});
  }else if(step.kind==='blank'||step.kind==='duplicate'){
   if(steps.length!==1)return requestRefusal('request',j);
   out=await runOperation(sources,{kind:step.kind,page:index},reader,font);
   if(out.ok){
    const newId={kind:step.kind,origin:ids[index]};
    finalIds=out.order.map((old,i)=>i===index+1?newId:ids[old]);affected.add(newId);
    changes.push({kind:step.kind,id:ids[index]});
   }
  }else if(step.kind==='rotate'){
   out=await runOperation(sources,{kind:'rotate',page:index,turn:step.turn},reader,font);
   if(out.ok)changes.push({kind:'rotate',id:ids[index],turn:step.turn});
  }else if(step.kind==='signature'){
   const srcIndex=ids.indexOf(step.srcPage);
   if(srcIndex<0)return requestRefusal('page-plan',j);
   out=await placeSignature(working,{mode:step.mode,srcPage:srcIndex,srcBox:step.srcBox,dstPage:index,dstBox:step.dstBox},reader);
   if(out.ok)changes.push({kind:'signature-'+step.mode,id:ids[index]});
   hit=index;
  }else if(overlay.has(step.kind)){
   const marking=step.kind==='stamp';const stamped=marking?stampText(step.stamp,step.date):null;
   if(marking&&!stamped)return requestRefusal('request',j);
   const chosen=step.fontId&&step.fontId!=='original'?await fontBytes(step.fontId):null;
   const fallback=step.kind==='add-text'?await fontBytes(latinCompanion(step.fontId??'sans')):null;
   out=await runOperation(sources,{...step,kind:marking?'add-text':step.kind,...(marking?{text:stamped}:{}),page:index,...(fallback?{fallbackBytes:fallback}:{})},reader,chosen??font);
   if(out.ok)changes.push({kind:step.kind,id:ids[index],...(marking?{text:stamped}:{})});
  }else if(assembly.has(step.kind)){
   if(step.kind==='merge'){
    if(steps.length!==1||!extra?.length)return requestRefusal('merge-input',j);
    sources=[working,...extra]; const counts=sources.map(approved);
    const sourceRows=counts.flatMap((k,doc)=>Array.from({length:k},(_,page)=>({doc,page})));
    const plan=step.selected??sourceRows;
    const idsByDoc=(x)=>x.doc===0?ids[x.page]:`m${x.doc}:${x.page}`;
    finalIds=plan.map(idsByDoc);
    out=await runOperation(sources,{kind:'merge',pages:plan},reader,font);
   }else{
    if(!Array.isArray(step.order)||step.order.some(id=>!ids.includes(id)))return requestRefusal('page-plan',j);
    const plan=step.order.map(id=>({doc:0,page:ids.indexOf(id)}));
    finalIds=step.order;out=await runOperation(sources,{kind:step.kind,pages:plan},reader,font);
   }
   if(out.ok){changes.push({kind:step.kind,id:step.page,order:finalIds});if(hit>=0)affected.add(ids[hit]);for(const id of finalIds)affected.add(id);}
  }else return requestRefusal('request',j);
  if(!out?.ok)return requestRefusal(out?.reason??'output',j);
  // A flattened page is an image plus only the new line as text: the
  // editor must know, so clicks on the pictured words go to OCR
  // instead of a dead-end "no word here" (Yoni 2027-01-01).
  if(out.kind==='flattened'&&hit>=0&&!flattened.includes(hit))flattened.push(hit);
  if(hit>=0)affected.add(ids[hit]);working=out.output;ids=finalIds;
  self.postMessage({type:'progress',current:j+1,total:steps.length});
 }
 working=sanitizeOutput(stripThumbnails(working));const validation=approved(working);const final=finalPagesFast(working);
 if(validation!==ids.length||final.length!==ids.length)stop('output');
 // Confirm every page named in the plan can be rendered from the exact output.
 const added=ids.findIndex(id=>id&&typeof id==='object');
 const first=added>=0?added:ids.findIndex(id=>affected.has(id));const focus=first<0?0:first;
 const png=render(working,focus);
 return {ok:true,output:working,pages:publicPages(final),order:ids,changes,focus,png,signatureRemoved,flattened};
}
function snapTarget(page,{x,y}){
 if(!page?.bounded||![x,y].every(Number.isFinite))return null;
 const lines=page.lines.filter(l=>l.position&&l.size>=9&&l.size<=44)
  .map(l=>({...l,dist:Math.abs(l.y-y),horizontalDistance:Math.max(0,l.position.x-x,x-(l.position.x+l.position.width))}))
  .filter(l=>l.dist<=22&&l.horizontalDistance>=6&&l.horizontalDistance<=140&&(l.position.dir==='rtl'?x<=l.position.x-6:x>=l.position.x+l.position.width+6)).sort((a,b)=>a.dist-b.dist||a.horizontalDistance-b.horizontalDistance);
 if(!lines.length||lines[1]&&(lines[1].dist-lines[0].dist<4))return null;
 const {position:p,size}=lines[0];const anchor=x;
 if(anchor<4||anchor>page.width-4||p.y<4||p.y>page.height-4)return null;
 return {x:anchor,y:p.y,size,direction:p.dir,align:p.dir==='rtl'?'right':'left',reference:[p.x,p.y-size,p.x+p.width,p.y+size*.35]};
}
self.onmessage=async({data:m})=>{
 try{
  if(m.type==='warm'){await reader(m.bytes);self.postMessage({id:m.id,ok:true});return;}
  let result;
  if(m.type==='inspect'){
   let bytes=m.bytes,decrypted=false;
   const probe=new pdf.PDFDocument(bytes);
   try{
    if(probe.needsPassword()){
     if(!m.password||!probe.authenticatePassword(m.password))stop('protected');
     const buf=probe.saveToBuffer({incremental:'no',garbage:2,compress:'yes',encrypt:'none'});
     try{bytes=Uint8Array.from(buf.asUint8Array());}finally{buf.destroy();}
     decrypted=true;
    }
   }finally{probe.destroy();}
   const n=approved(bytes), p=await reader(bytes,true);if(p.length!==n)stop('output');
   result={ok:true,pages:publicPages(p),png:render(bytes,0),signed:hasDigitalSignature(bytes),
     ...(decrypted?{bytes}:{})};
  }else if(m.type==='page'){
   approved(m.bytes);result={ok:true,png:render(m.bytes,m.index)};
  }else if(m.type==='page-hi'){ // sharp render for local OCR only
   approved(m.bytes);result={ok:true,png:render(m.bytes,m.index,3)};
  }else if(m.type==='outline'){
   if(!advanced)stop('request');approved(m.bytes);const d=new pdf.PDFDocument(m.bytes);try{result={ok:true,...readOutlines(d)};}finally{d.destroy();}
  }else if(m.type==='inventory'){
   if(!advanced)stop('request');shapeSafe(m.bytes);result={ok:true,...inventory(m.bytes)};
  }else if(m.type==='extract'){
   if(!advanced)stop('request');
   const n=approved(m.bytes),pages=await reader(m.bytes,true);if(pages.length!==n)stop('output');
   result={ok:true,...plainText(pages,m.index)};
  }else if(m.type==='search'){
   if(!advanced)stop('request');
   const n=approved(m.bytes),pages=await reader(m.bytes,true);if(pages.length!==n)stop('output');
   const found=localSearch(pages,m.q,m.mode);if(!found)stop('request');
   const counts=new Map();for(const x of found.matches)if(x.whole)counts.set(x.page,(counts.get(x.page)??0)+1);
   const matches=found.matches.map(x=>({...x,box:x.whole&&counts.get(x.page)===1?locateFullLine(m.bytes,x.page,x.text):null}));
   result={ok:true,matches,limited:found.limited,hasText:found.hasText};
  }else if(m.type==='snap'){
   if(!advanced)stop('request');
   const n=approved(m.bytes);if(!Number.isInteger(m.index)||m.index<0||m.index>=n)stop('page-plan');
   const p=(await reader(m.bytes,true))[m.index];const target=snapTarget(p,m);
   result=target?{ok:true,target,png:render(m.bytes,m.index)}:requestRefusal('snap');
  }else if(m.type==='word'){
   approved(m.bytes);const hit=wordAt(m.bytes,m.index,m.x,m.y);
   const logical=(await reader(m.bytes,true))[m.index]?.lines.map(l=>l.text)??[];
   result=hit?{ok:true,...hit,logical}:requestRefusal('word-not-found');
  }else if(m.type==='signature'){
   approved(m.bytes);
   const hit=signatureAt(m.bytes,m.index,m.x,m.y);
   if(hit.found){const prev=signaturePreview(m.bytes,m.index,hit.box);
     result=prev.ok?{ok:true,...hit,box:prev.box,png:prev.png}:requestRefusal(prev.reason);}
   else result={ok:true,...hit};
  }else if(m.type==='signatures'){
   approved(m.bytes);
   const found=detectSignatures(m.bytes,m.index);
   result=found.ok?{ok:true,candidates:found.candidates.filter(c=>c.confident)}:requestRefusal(found.reason);
  }else if(m.type==='signature-preview'){
   approved(m.bytes);const prev=signaturePreview(m.bytes,m.index,m.box,!!m.trimText);
   result=prev.ok?{ok:true,box:prev.box,png:prev.png}:requestRefusal(prev.reason);
  }else if(m.type==='words'){
   approved(m.bytes);result={ok:true,words:pageWords(m.bytes,m.index)};
  }else if(m.type==='lines'){
   approved(m.bytes);result={ok:true,lines:pageLines(m.bytes,m.index)};
  }else if(m.type==='image-info'){result={ok:true,...imageDimensions(m.bytes)};
  }else if(m.type==='edit'){result=await edit(m.bytes,m.steps,m.extra);}
  else if(m.type==='resolve'){const n=approved(m.bytes),p=await reader(m.bytes,true);if(p.length!==n)stop('output');
   const targets=[];for(const [i,s] of m.steps.entries()){
    if(!allowedKind(s.kind)){result=requestRefusal('request',i);break;}
    if(s.geometry){targets.push(s);}else if(s.kind==='replace'||s.kind==='title'){const q=targetFor(s,p);if(q.ok===false){result={...q,index:i};break;}targets.push(q);}else targets.push(s);
   }result??={ok:true,steps:targets};
  }else stop('request');
  self.postMessage({id:m.id,...result},[result.png?.buffer,result.output?.buffer,result.bytes?.buffer].filter(Boolean));
 }catch(e){self.postMessage({id:m.id,ok:false,reason:e instanceof Refusal?e.message:'unreadable'});}
};

self.postMessage({type:"boot"});
