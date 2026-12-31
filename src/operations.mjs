import { readOutlines, remapOutlines } from './outlines.mjs';
import * as pdf from 'mupdf';
import {Refusal,stop,gate,consume,pixels,verifyPixels,targetRuns,visual,SAFE,LIMITS} from './engine.mjs';
const WRITEMODES=new Set(['image','add-text','drawn-mark']);
const PAGEMODES=new Set(['reorder','omit','split','merge']);
const MAX_DOCS=3;
const MAX_IMAGE=2*1024*1024;
const int=(x,lo,hi)=>Number.isInteger(x)&&x>=lo&&x<=hi;
const bounded=(x,lo,hi)=>typeof x==='number'&&Number.isFinite(x)&&x>=lo&&x<=hi;
const checkedText=s=>s.normalize('NFC').replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g,'').replace(/\s+/gu,'');
const strBytes=(x,o,n)=>String.fromCharCode(...x.subarray(o,o+n));
const num=x=>Number(x.toFixed(6)).toString();
const rgbaPixels=(a,b)=>a.x===b.x&&a.y===b.y&&a.w===b.w&&a.h===b.h&&a.p.length===b.p.length&&a.p.every((v,i)=>v===b.p[i]);
function open(input){
  if(!(input instanceof Uint8Array)||input.length>LIMITS.bytes)stop('limit');
  if(strBytes(input,0,5)!=='%PDF-')stop('not-pdf');
  const d=new pdf.PDFDocument(input);
  try{gate(d);return d;}catch(e){d.destroy();throw e;}
}
function assertPageSize(doc,i){
  const page=doc.loadPage(i);
  try {
    const box=page.getBounds(), w=Math.ceil(box[2]-box[0]), h=Math.ceil(box[3]-box[1]);
    if(w<1||h<1||w*h>LIMITS.pixels)stop('limit');
    const rotation=doc.findPage(i).getInheritable('Rotate');
    if(!rotation.isNull()&&(!rotation.isInteger()||rotation.asNumber()%90))stop('layout');
    return {box,matrix:pdf.Matrix.invert(page.getTransform())};
  }finally{page.destroy();}
}
export function imageDimensions(data){
  if(!(data instanceof Uint8Array)||data.length<24||data.length>MAX_IMAGE)stop('image');
  const dv=new DataView(data.buffer,data.byteOffset,data.byteLength);
  const safe=(w,h)=>{if(!int(w,1,1600)||!int(h,1,1600)||w*h>1_400_000)stop('image');return {w,h};};
  if(dv.getUint32(0)===0x89504e47&&dv.getUint32(4)===0x0d0a1a0a&&dv.getUint32(8)===13&&strBytes(data,12,4)==='IHDR'){
    let p=8,done=false;
    while(p+12<=data.length){
      const n=dv.getUint32(p),type=strBytes(data,p+4,4);if(p+12+n>data.length||['acTL','fcTL','fdAT','eXIf'].includes(type))stop('image');
      p+=n+12;if(type==='IEND'){if(n!==0||p!==data.length)stop('image');done=true;break;}
    }
    if(!done)stop('image');return safe(dv.getUint32(16),dv.getUint32(20));
  }
  if(data[0]===255&&data[1]===216){
    let p=2, dim;
    while(p+3<data.length){
      if(data[p++]!==255)stop('image');while(p<data.length&&data[p]===255)p++;
      const m=data[p++]; if(m===218)break;
      if(p+2>data.length)stop('image');
      const n=dv.getUint16(p);if(n<2||p+n>data.length)stop('image');
      if(m===225&&strBytes(data,p+2,6)==='Exif\0\0')stop('image-orientation');
      if(m===192||m===194){if(n<8||data[p+2]!==8)stop('image');dim=safe(dv.getUint16(p+5),dv.getUint16(p+3));}
      p+=n;
    }
    if(!dim||data.at(-2)!==255||data.at(-1)!==217)stop('image');return dim;
  }
  stop('image');
}
function pagePlan(kind,pages,counts){
  if(!Array.isArray(pages)||!int(pages.length,1,LIMITS.pages)||!int(counts.length,1,MAX_DOCS))stop('page-plan');
  if(kind!=='merge'&&counts.length!==1||kind==='merge'&&counts.length<2)stop('page-plan');
  const seen=new Set();
  for(const x of pages){
    if(!x||!int(x.doc,0,counts.length-1)||!int(x.page,0,counts[x.doc]-1))stop('page-plan');
    const key=`${x.doc}:${x.page}`;if(seen.has(key))stop('page-plan');seen.add(key);
  }
  if(kind==='reorder'&&pages.length!==counts[0]||kind==='omit'&&(pages.length>=counts[0]||pages.some((x,i)=>i>0&&x.page<pages[i-1].page)))stop('page-plan');
  if(kind==='merge'&&new Set(pages.map(x=>x.doc)).size!==counts.length)stop('page-plan');
}
function unsupportedAssembly(doc,allowOutline=false){
  const r=doc.getTrailer().get('Root');
  if(['Names','Dests','StructTreeRoot','PageLabels','Outlines','Metadata','OpenAction','OutputIntents','Threads','OCProperties'].some(k=>(!allowOutline||k!=='Outlines')&&!r.get(k).isNull()))stop('complex-assembly');
}
function resource(d,p,table,ref){
  const current=p.getInheritable('Resources'), host=d.newDictionary(), child=d.newDictionary();
  if(current.isDictionary())current.forEach((value,key)=>{if(key!==table)host.put(key,value);});
  const prior=current.get(table);if(prior.isDictionary())prior.forEach((value,key)=>child.put(key,value));
  let seq=0;while(!child.get('RTLStage'+seq).isNull()){if(++seq>500)stop('limit');}
  const key='RTLStage'+seq;
  child.put(key,ref);host.put(table,child);p.put('Resources',host);
  return key;
}
function append(d,p,renderable,matrix){
  const old=p.get('Contents'), array=d.newArray();
  array.push(d.addStream('q\n',d.newDictionary()));
  if(old.isArray())old.forEach(x=>array.push(x));else if(old.isStream())array.push(old);else stop('structure');
  array.push(d.addStream('\nQ\nq\n'+matrix.map(num).join(' ')+' cm\n'+renderable+'\nQ\n',d.newDictionary()));
  p.put('Contents',array);
}
function boxWithin(box,p){
  if(box.some(x=>!Number.isFinite(x))||box[0]<p[0]+2||box[1]<p[1]+2||box[2]>p[2]-2||box[3]>p[3]-2||box[0]>=box[2]||box[1]>=box[3])stop('placement');
}
function pathFor(o){
  if(!Array.isArray(o.strokes)||!int(o.strokes.length,1,32)||!bounded(o.width,20,240)||!bounded(o.height,15,150))stop('mark');
  let n=0;
  const content=o.strokes.map(st=>{
    if(!Array.isArray(st)||st.length<2||st.some(pt=>!Array.isArray(pt)||pt.length!==2||!pt.every(v=>bounded(v,0,1))))stop('mark');
    if((n+=st.length)>800)stop('mark');
    return st.map(([x,y],i)=>`${num(o.x+x*o.width)} ${num(o.y+y*o.height)} ${i?'l':'m'}`).join('\n')+'\nS';
  }).join('\n');
  return '0.10 0.20 0.27 RG 2 w 1 J 1 j\n'+content;
}
export async function runOperation(inputs,op,reader,fontBytes){
  const docs=[];let d,out,font,img;
  try {
    if(!Array.isArray(inputs)||!int(inputs.length,1,MAX_DOCS)||!op||typeof reader!=='function')stop('request');
    for(const bytes of inputs)docs.push(open(bytes));
    const counts=docs.map(d=>d.countPages());
    if(op.kind==='duplicate'||op.kind==='blank'){
      if(docs.length!==1||!int(op.page,0,counts[0]-1)||counts[0]>=LIMITS.pages)stop('page-plan');
      const source=docs[0],n=counts[0];unsupportedAssembly(source);
      const original=await reader(inputs[0]), geometry=assertPageSize(source,op.page).box;
      if(original.length!==n)stop('output');
      d=new pdf.PDFDocument();const map=d.newGraftMap();const order=[];
      try{for(let i=0;i<n;i++){
        assertPageSize(source,i);map.graftPage(order.length,source,i);order.push(i);
        if(i!==op.page)continue;
        if(op.kind==='duplicate'){map.graftPage(order.length,source,i);order.push(i);}
        else{const [x,y,r,b]=geometry;const page=d.addPage([0,0,r-x,b-y],0,d.newDictionary(),'');d.insertPage(order.length,page);order.push(null);}
      }}finally{map.destroy();}
      const output=consume(d.saveToBuffer({incremental:'no',garbage:2,compress:'yes'}));out=new pdf.PDFDocument(output);
      if(gate(out)!==order.length)stop('output');const actual=await reader(output);if(actual.length!==order.length)stop('output');
      for(const [i,index] of order.entries()){
        const b=pixels(out,i);
        if(index===null){
          const a=pixels(source,op.page);
          if(a.w!==b.w||a.h!==b.h||actual[i].trim()||!b.p.every(x=>x===255))stop('output');
        }else if(actual[i]!==original[index]||!rgbaPixels(pixels(source,index),b))stop('outside-change');
      }
      return {ok:true,kind:op.kind,output,pages:order.length,page:op.page,order};
    }
    if(op.kind==='rotate'){
      if(docs.length!==1||!int(op.page,0,counts[0]-1)||![90,-90].includes(op.turn))stop('page-plan');
      const n=counts[0],source=docs[0],before=await reader(inputs[0]);
      for(let i=0;i<n;i++)assertPageSize(source,i);
      d=open(inputs[0]);const p=d.findPage(op.page), r=p.getInheritable('Rotate').asNumber();
      p.put('Rotate',((r+op.turn)%360+360)%360);
      const output=consume(d.saveToBuffer({incremental:'no',garbage:2,compress:'yes'}));out=new pdf.PDFDocument(output);
      if(gate(out)!==n)stop('output');
      const after=await reader(output);if(before.length!==n||after.length!==n)stop('output');
      for(let i=0;i<n;i++){
        const a=pixels(source,i),b=pixels(out,i);
        if(before[i]!==after[i])stop('logical-order');
        if(i!==op.page){if(!rgbaPixels(a,b))stop('outside-change');continue;}
        if(a.w!==b.h||a.h!==b.w||a.p.length!==b.p.length)stop('layout');
        const page=out.findPage(i), angle=page.getInheritable('Rotate').asNumber();
        if(angle!==((r+op.turn)%360+360)%360)stop('layout');
        // Render the reopened output again with only the expected rotation
        // reversed in the verification object, never in the output bytes.
        // This avoids treating differently oriented font antialiasing as edits.
        page.put('Rotate',((r%360)+360)%360);
        if(!rgbaPixels(a,pixels(out,i)))stop('outside-change');
      }
      return {ok:true,kind:'rotate',output,page:op.page,pages:n};
    }
    if(PAGEMODES.has(op.kind)){
      pagePlan(op.kind,op.pages,counts);
      const outline=docs.length===1?readOutlines(docs[0]):null;
      for(const doc of docs)unsupportedAssembly(doc,!!outline?.present);
      const pageOrder=op.pages.map(x=>x.page),expected=outline?.present?remapOutlines(outline,pageOrder):null;
      const texts=[];for(const b of inputs)texts.push(await reader(b));
      if(texts.some((a,i)=>a.length!==counts[i]))stop('output');
      if(expected){d=open(inputs[0]);d.rearrangePages(pageOrder);}
      else{d=new pdf.PDFDocument();const maps=docs.map(()=>d.newGraftMap());
       try{for(const [i,x] of op.pages.entries()){assertPageSize(docs[x.doc],x.page);maps[x.doc].graftPage(i,docs[x.doc],x.page);}}
       finally{for(const x of maps)x.destroy();}
      }
      const output=consume(d.saveToBuffer({garbage:2,compress:'yes'}));out=new pdf.PDFDocument(output);
      if(gate(out)!==op.pages.length)stop('output');
      if(expected){const reopened=readOutlines(out);if(!reopened.present||!reopened.complete||JSON.stringify(reopened.entries)!==JSON.stringify(expected))stop('outline-target');}
      const final=await reader(output);
      if(final.length!==op.pages.length)stop('output');
      for(const [i,x] of op.pages.entries()){
        assertPageSize(out,i);
        if(final[i]!==texts[x.doc][x.page]||!rgbaPixels(pixels(docs[x.doc],x.page),pixels(out,i)))stop('outside-change');
      }
      return {ok:true,kind:op.kind,output,pages:op.pages.length,page:0,order:op.pages,sourcePage:op.pages[0].page,sourceDoc:op.pages[0].doc};
    }
    if(!WRITEMODES.has(op.kind)||docs.length!==1||!int(op.page,0,counts[0]-1)||!bounded(op.x,0,2000)||!bounded(op.y,0,2000))stop('placement');
    const n=counts[0],source=docs[0];
    for(let i=0;i<n;i++)assertPageSize(source,i);
    const {box:pageBox,matrix}=assertPageSize(source,op.page);
    const orig=await reader(inputs[0]);if(orig.length!==n)stop('output');
    // Check the existing stream even when we are only appending an overlay.
    targetRuns(source,op.page);
    d=open(inputs[0]);const page=d.findPage(op.page);let box,text;
    if(op.kind==='image'){
      const dim=imageDimensions(op.bytes);if(!bounded(op.width,12,360))stop('placement');
      const h=op.width*dim.h/dim.w;
      box=[op.x,op.y,op.x+op.width,op.y+h];boxWithin(box,pageBox);
      img=new pdf.Image(op.bytes);
      if(img.getWidth()!==dim.w||img.getHeight()!==dim.h)stop('image');
      const tag=resource(d,page,'XObject',d.addImage(img));
      append(d,page,`${num(op.width)} 0 0 ${num(-h)} ${num(op.x)} ${num(op.y+h)} cm /${tag} Do`,matrix);
    }else if(op.kind==='add-text'){
      text=op.text;
      if(typeof text!=='string'||!SAFE.test(text)||text.trim()!==text||!bounded(op.size,6,72)||!(fontBytes instanceof Uint8Array))stop('request');
      font=new pdf.Font('KavAddText',fontBytes);
      const dir=op.direction??'rtl',align=op.align??'left';
      const colors={ink:'0.10 0.20 0.27',black:'0 0 0',teal:'0.04 0.33 0.28'};
      let tone;
      if(Array.isArray(op.colorRgb)){
        if(op.colorRgb.length!==3||op.colorRgb.some(v=>!bounded(v,0,1)))stop('request');
        tone=op.colorRgb.map(v=>num(v)).join(' ');
      }else{
        if(!Object.hasOwn(colors,op.color??'ink'))stop('request');
        tone=colors[op.color??'ink'];
      }
      if(!['rtl','ltr','auto'].includes(dir)||!['left','right','center'].includes(align))stop('request');
      if(op.underline!==undefined&&typeof op.underline!=='boolean')stop('request');
      if(op.italic!==undefined&&typeof op.italic!=='boolean')stop('request');
      // Per-character font: main font, companion (Latin/digits) as fallback,
      // so added text with numbers stays real extractable text.
      let fallback=null;
      if(op.fallbackBytes instanceof Uint8Array)fallback=new pdf.Font('KavAddTextLatin',op.fallbackBytes);
      const chars=[...visual(text,dir)];
      const runs=[];
      for(const c of chars){
        let f=font,g=font.encodeCharacter(c);
        if((g<=0||g>65535)&&fallback){const g2=fallback.encodeCharacter(c);if(g2>0&&g2<=65535){f=fallback;g=g2;}}
        if(g<=0||g>65535){fallback?.destroy();stop('missing-glyph');}
        const wch=op.size*f.advanceGlyph(g);
        if(runs.length&&runs.at(-1).font===f)runs.at(-1).glyphs.push(g),runs.at(-1).width+=wch;
        else runs.push({font:f,glyphs:[g],width:wch});
      }
      const w=runs.reduce((s,r)=>s+r.width,0);
      const left=op.x-(align==='right'?w:align==='center'?w/2:0);
      box=[left-2,op.y-op.size*1.02,left+w+2,op.y+op.size*.45];boxWithin(box,pageBox);
      if(op.snapGuard){const q=op.snapGuard;if(!Array.isArray(q)||q.length!==4||q.some(v=>!Number.isFinite(v))||!(box[2]<=q[0]||q[2]<=box[0]||box[3]<=q[1]||q[3]<=box[1]))stop('overlap');}
      const tags=new Map();
      for(const r of runs)if(!tags.has(r.font))tags.set(r.font,resource(d,page,'Font',d.addFont(r.font)));
      const shear=op.italic?-0.25:0;
      let content=`${tone} rg `,cursor=left;
      for(const r of runs){
        const enc=r.glyphs.map(x=>x.toString(16).padStart(4,'0')).join('');
        content+=`BT /${tags.get(r.font)} ${num(op.size)} Tf 1 0 ${num(shear)} -1 ${num(cursor)} ${num(op.y)} Tm <${enc}> Tj ET `;
        cursor+=r.width;
      }
      if(op.underline)content+=`${tone} RG ${num(Math.max(.6,op.size/14))} w ${num(left)} ${num(op.y+op.size*.14)} m ${num(left+w)} ${num(op.y+op.size*.14)} l S`;
      append(d,page,content,matrix);
      fallback?.destroy();
    }else{
      const path=pathFor(op);
      box=[op.x-1,op.y-1,op.x+op.width+1,op.y+op.height+1];boxWithin(box,pageBox);
      append(d,page,path,matrix);
    }
    const output=consume(d.saveToBuffer({garbage:2,compress:'yes'}));out=new pdf.PDFDocument(output);
    if(gate(out)!==n)stop('output');
    const final=await reader(output);if(final.length!==n)stop('output');
    for(let i=0;i<n;i++){
      const before=checkedText(orig[i]),after=checkedText(final[i]);
      if(i===op.page&&text){
        // Added text may extract at its reading position, not at the end:
        // removing it once must leave exactly the original text.
        const added=checkedText(text),at=after.indexOf(added);
        const bag=s=>[...s].sort().join('');
        if(!((at>=0&&after.slice(0,at)+after.slice(at+added.length)===before)||bag(after)===bag(before+added)))stop('logical-order');
      }else if(after!==before)stop('logical-order');
    }
    const changedPixels=verifyPixels(source,out,n,op.page,box);
    return {ok:true,kind:op.kind,output,page:op.page,pages:n,box,changedPixels,sourcePage:op.page,sourceDoc:0};
  } catch(e){return {ok:false,reason:e instanceof Refusal?e.message:'unreadable'};}
  finally {font?.destroy();img?.destroy();out?.destroy();d?.destroy();for(const doc of docs)doc.destroy();}
}
