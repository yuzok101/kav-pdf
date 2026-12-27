import * as pdf from 'mupdf';
import {gate,consume,pixels,Refusal,stop,LIMITS} from './engine.mjs';

// Signature copy/move/delete, at Yoni's explicit request (2026-12-27):
// click the signature in the document, copy it wherever he wants.
// Detection is heuristic and honest: images / freehand vector strokes near
// signature words (בברכה, חתימה, חותמת...) in the lower part of the page
// score high; a logo at the top scores low and is never auto-selected.
// When nothing is confident, the UI offers manual area selection instead
// of refusing. The copy is a high-resolution crop with the paper colour
// turned transparent, so it sits cleanly anywhere.

const KEYWORDS=/בברכה|חתימ|חתום|חותמת|שם מלא|signature|signed|sign here/iu;
const num=v=>Number(v.toFixed(4));
const boxW=b=>b[2]-b[0], boxH=b=>b[3]-b[1];
const contains=(b,x,y,pad=0)=>x>=b[0]-pad&&x<=b[2]+pad&&y>=b[1]-pad&&y<=b[3]+pad;
const clampBox=(b,pb)=>[Math.max(b[0],pb[0]),Math.max(b[1],pb[1]),
                        Math.min(b[2],pb[2]),Math.min(b[3],pb[3])];

function collect(input,pageIndex){
  const d=new pdf.PDFDocument(input);
  try{
    const n=gate(d);
    if(!Number.isInteger(pageIndex)||pageIndex<0||pageIndex>=n)stop('page-plan');
    const page=d.loadPage(pageIndex);
    try{
      const pb=page.getBounds();
      const images=[],lines=[];let line=null;
      const st=page.toStructuredText('preserve-images');
      try{
        st.walk({
          onImageBlock(box){images.push([...box]);},
          beginLine(box){line={box:[...box],text:''};lines.push(line);},
          onChar(c){if(line)line.text+=c;},
        });
      }finally{st.destroy();}
      // Freehand strokes / line art via a recording device.
      const strokes=[];
      const dev=new pdf.Device({
        strokePath(path,stroke,ctm){try{strokes.push(path.getBounds(stroke,ctm));}catch{}},
        fillPath(path,evenOdd,ctm){try{strokes.push(path.getBounds(null,ctm));}catch{}},
      });
      try{page.run(dev,pdf.Matrix.identity);}finally{dev.close();}
      return {n,pb,images,lines:lines.filter(l=>l.text.trim()),strokes};
    }finally{page.destroy();}
  }finally{d.destroy();}
}

function keywordNear(lines,box){
  const cx=(box[0]+box[2])/2;
  return lines.some(l=>{
    if(!KEYWORDS.test(l.text))return false;
    const dy=Math.max(l.box[1]-box[3],box[1]-l.box[3],0);
    const dx=Math.max(l.box[0]-box[2],box[0]-l.box[2],0);
    return dy<=190&&dx<=220&&Math.abs((l.box[0]+l.box[2])/2-cx)<=320;
  });
}

function scoreBox(box,pb,lines,kind){
  const w=boxW(box),h=boxH(box),pw=boxW(pb),ph=boxH(pb);
  if(w<24||h<10||w>pw*.85||h>ph*.5)return -99;
  let score=0;
  const cy=(box[1]+box[3])/2-pb[1];
  if(cy>ph*.45)score+=2;else if(cy>ph*.3)score+=1;
  if(box[1]-pb[1]<ph*.18)score-=4;              // logo zone at the top
  if(w>=40&&w<=340&&h>=14&&h<=190)score+=2;    // signature-sized
  const aspect=w/Math.max(1,h);
  if(aspect>=.7&&aspect<=7)score+=1;
  if(keywordNear(lines,box))score+=4;
  if(kind==='vector')score+=1;                  // freehand strokes
  return score;
}

function clusterStrokes(strokes,pb){
  // Drop page rules / table lines / underlines, keep plausible ink.
  const ink=strokes.filter(b=>{
    const w=boxW(b),h=boxH(b);
    if(w<2&&h<2)return false;
    if(h<2.5&&w>55)return false;               // horizontal rule
    if(w<2.5&&h>55)return false;               // vertical rule
    if(w>boxW(pb)*.85||h>boxH(pb)*.5)return false;
    return true;
  });
  const clusters=[];
  for(const b of ink){
    let c=clusters.find(c=>b[0]<=c.box[2]+30&&b[2]>=c.box[0]-30&&
                           b[1]<=c.box[3]+26&&b[3]>=c.box[1]-26);
    if(!c){c={box:[...b],count:0};clusters.push(c);}
    c.box=[Math.min(c.box[0],b[0]),Math.min(c.box[1],b[1]),
           Math.max(c.box[2],b[2]),Math.max(c.box[3],b[3])];
    c.count++;
  }
  // A second pass merges clusters that grew into each other.
  let merged=true;
  while(merged){
    merged=false;
    outer:for(let i=0;i<clusters.length;i++)for(let j=i+1;j<clusters.length;j++){
      const a=clusters[i].box,b=clusters[j].box;
      if(b[0]<=a[2]+30&&b[2]>=a[0]-30&&b[1]<=a[3]+26&&b[3]>=a[1]-26){
        clusters[i].box=[Math.min(a[0],b[0]),Math.min(a[1],b[1]),
                         Math.max(a[2],b[2]),Math.max(a[3],b[3])];
        clusters[i].count+=clusters[j].count;
        clusters.splice(j,1);merged=true;break outer;
      }
    }
  }
  return clusters.filter(c=>boxW(c.box)>=28&&boxH(c.box)>=12);
}

export function detectSignatures(input,pageIndex){
  try{
    const {pb,images,lines,strokes}=collect(input,pageIndex);
    const candidates=[];
    for(const box of images){
      const score=scoreBox(box,pb,lines,'image');
      if(score>-99)candidates.push({box,kind:'image',score,confident:score>=4});
    }
    for(const c of clusterStrokes(strokes,pb)){
      // Strokes that are really the border of an image are not a signature.
      if(images.some(b=>contains(b,(c.box[0]+c.box[2])/2,(c.box[1]+c.box[3])/2,4)))continue;
      const score=scoreBox(c.box,pb,lines,'vector')+(c.count>=3?1:0);
      if(score>-99)candidates.push({box:c.box,kind:'vector',score,confident:score>=4,strokes:c.count});
    }
    candidates.sort((a,b)=>b.score-a.score);
    return {ok:true,pageBox:pb,candidates,images};
  }catch(e){return {ok:false,reason:e instanceof Refusal?e.message:'unreadable',candidates:[],images:[]};}
}

export function signatureAt(input,pageIndex,x,y){
  const found=detectSignatures(input,pageIndex);
  if(!found.ok)return found;
  const hit=found.candidates.filter(c=>contains(c.box,x,y,6))
    .sort((a,b)=>b.score-a.score||boxW(a.box)*boxH(a.box)-boxW(b.box)*boxH(b.box))[0];
  if(hit)return {ok:true,found:true,...hit,pageBox:found.pageBox};
  const image=found.images.find(b=>contains(b,x,y,4));
  return {ok:true,found:false,imageBox:image??null,pageBox:found.pageBox,
          candidates:found.candidates.filter(c=>c.confident)};
}

// High-resolution crop of a page area with the paper colour made
// transparent. Returns an RGBA pixmap plus the trimmed box in points.
function extractCrop(input,pageIndex,box,trimText=false){
  const d=new pdf.PDFDocument(input);
  let page,pix;
  try{
    gate(d);
    page=d.loadPage(pageIndex);
    const pb=page.getBounds();
    const crop=clampBox([box[0]-2,box[1]-2,box[2]+2,box[3]+2],pb);
    const scale=Math.max(2,Math.min(4,1400/Math.max(40,boxW(crop))));
    pix=page.toPixmap(pdf.Matrix.scale(scale,scale),pdf.ColorSpace.DeviceRGB,false,false);
    const W=pix.getWidth(),H=pix.getHeight(),px=Uint8ClampedArray.from(pix.getPixels()),ox=pix.getX(),oy=pix.getY();
    const x0=Math.max(0,Math.floor((crop[0]-pb[0])*scale)+ox);
    const x1=Math.min(W,Math.ceil((crop[2]-pb[0])*scale)+ox);
    const y0=Math.max(0,Math.floor((crop[1]-pb[1])*scale)+oy);
    const y1=Math.min(H,Math.ceil((crop[3]-pb[1])*scale)+oy);
    const w=x1-x0,h=y1-y0;
    if(w<4||h<4)stop('placement');
    // Paper colour = median of the border pixels.
    const border=[[],[],[]];
    const sample=(x,y)=>{const i=(y*W+x)*3;for(let k=0;k<3;k++)border[k].push(px[i+k]);};
    for(let x=x0;x<x1;x+=3){sample(x,y0);sample(x,y1-1);}
    for(let y=y0;y<y1;y+=3){sample(x0,y);sample(x1-1,y);}
    const bg=border.map(a=>[...a].sort((p,q)=>p-q)[Math.floor(a.length/2)]);    const out=new Uint8ClampedArray(w*h*4);
    let minX=w,minY=h,maxX=-1,maxY=-1;
    for(let y=0;y<h;y++)for(let x=0;x<w;x++){
      const i=((y0+y)*W+(x0+x))*3,o=(y*w+x)*4;
      const dist=Math.max(Math.abs(px[i]-bg[0]),Math.abs(px[i+1]-bg[1]),Math.abs(px[i+2]-bg[2]));
      const alpha=Math.max(0,Math.min(255,Math.round((dist-8)*3)));
      out[o+3]=alpha;
      if(alpha>0){
        const f=alpha/255;
        for(let k=0;k<3;k++)out[o+k]=Math.max(0,Math.min(255,Math.round(bg[k]+(px[i+k]-bg[k])/Math.max(f,.08))));
      }
      if(alpha>12){if(x<minX)minX=x;if(x>maxX)maxX=x;if(y<minY)minY=y;if(y>maxY)maxY=y;}
    }
    if(maxX<0)stop('placement'); // blank area: nothing to copy
    if(trimText){
      // "Only the signature, without the text under it": find a clear
      // empty band in the lower part; ink below it is the name/title
      // text, so cut there. No clear band -> keep the whole box.
      const rowInk=new Array(h).fill(0);
      for(let y=0;y<h;y++)for(let x=0;x<w;x++)if(out[(y*w+x)*4+3]>12)rowInk[y]++;
      const total=rowInk.reduce((a,b)=>a+b,0);
      let best=null,gapStart=-1;
      for(let y=minY;y<=maxY;y++){
        if(rowInk[y]===0){if(gapStart<0)gapStart=y;}
        else{
          if(gapStart>=0){
            const gap=y-gapStart,below=rowInk.slice(y,maxY+1).reduce((a,b)=>a+b,0);
            if(gap>=Math.max(6,h*.06)&&gapStart>minY+h*.25&&below<total*.45)
              if(!best||gap>best.gap)best={cut:gapStart,gap};
            gapStart=-1;
          }
        }
      }
      if(best&&best.cut>minY+4)maxY=best.cut-1;
      // Re-trim horizontal bounds for the kept part.
      minX=w;maxX=-1;
      for(let y=minY;y<=maxY;y++)for(let x=0;x<w;x++)
        if(out[(y*w+x)*4+3]>12){if(x<minX)minX=x;if(x>maxX)maxX=x;}
    }
    // Trim transparent borders, keeping the box honest in points.
    const trim=[crop[0]+minX/scale,crop[1]+minY/scale,
                crop[0]+(maxX+1)/scale,crop[1]+(maxY+1)/scale];
    const tw=maxX-minX+1,th=maxY-minY+1;
    const trimmed=new Uint8ClampedArray(tw*th*4);
    for(let y=0;y<th;y++)for(let x=0;x<tw;x++){
      const s=((minY+y)*w+(minX+x))*4,t=(y*tw+x)*4;
      trimmed[t]=out[s];trimmed[t+1]=out[s+1];trimmed[t+2]=out[s+2];trimmed[t+3]=out[s+3];
    }
    const result=new pdf.Pixmap(pdf.ColorSpace.DeviceRGB,[0,0,tw,th],true);
    result.getPixels().set(trimmed);
    return {pixmap:result,box:trim,pageBox:pb};
  }finally{pix?.destroy();page?.destroy();d.destroy();}
}

export function signaturePreview(input,pageIndex,box,trimText=false){
  let crop;
  try{
    crop=extractCrop(input,pageIndex,box,trimText);
    return {ok:true,box:crop.box,png:Uint8Array.from(crop.pixmap.asPNG())};
  }catch(e){return {ok:false,reason:e instanceof Refusal?e.message:'unreadable'};}
  finally{crop?.pixmap.destroy();}
}

function resource(d,p,table,ref){
  const current=p.getInheritable('Resources'),host=d.newDictionary(),child=d.newDictionary();
  if(current.isDictionary())current.forEach((v,k)=>{if(k!==table)host.put(k,v);});
  const prior=current.get(table);
  if(prior.isDictionary())prior.forEach((v,k)=>child.put(k,v));
  let seq=0;while(!child.get('KavSig'+seq).isNull())seq++;
  const key='KavSig'+seq;
  child.put(key,ref);host.put(table,child);p.put('Resources',host);
  return key;
}
function append(d,p,renderable,matrix){
  const old=p.get('Contents'),array=d.newArray();
  array.push(d.addStream('q\n',d.newDictionary()));
  if(old.isArray())old.forEach(x=>array.push(x));
  else if(old.isStream())array.push(old);else stop('structure');
  array.push(d.addStream('\nQ\nq\n'+matrix.map(num).join(' ')+' cm\n'+renderable+'\nQ\n',d.newDictionary()));
  p.put('Contents',array);
}

// mode: 'copy' | 'move' | 'delete'. dstBox is where the copy lands
// (same size as the source unless the user resized it while dragging).
async function placeSignatureOnce(input,opts,readLogicalPages,lineArt){
  // lineArt: 'covered' removes only strokes fully inside the box, so a
  // footer rule or frame line merely touching the signature box survives.
  // 'touched' is the fallback for strokes spilling out of a manual box;
  // its verification allows ink to disappear outside the box (that is
  // what removing a touched stroke does) but never new ink to appear.
  let src,d,out,crop,pageObj,img;
  try{
    const {mode,srcPage,srcBox,dstPage,dstBox}=opts??{};
    if(!(input instanceof Uint8Array)||input.length>LIMITS.bytes)stop('limit');
    if(String.fromCharCode(...input.subarray(0,5))!=='%PDF-')stop('not-pdf');
    if(!['copy','move','delete'].includes(mode))stop('request');
    for(const b of [srcBox,dstBox])
      if(!Array.isArray(b)||b.length!==4||!b.every(Number.isFinite)||boxW(b)<8||boxH(b)<4)stop('placement');
    src=new pdf.PDFDocument(input);const n=gate(src);
    if(![srcPage,dstPage].every(i=>Number.isInteger(i)&&i>=0&&i<n))stop('page-plan');
    const bounds=i=>{const p=src.loadPage(i);try{return p.getBounds();}finally{p.destroy();}};
    const srcPb=bounds(srcPage),dstPb=bounds(dstPage);
    const srcClamped=clampBox(srcBox,srcPb);
    // Keep the copy fully on the destination page.
    const dw=Math.min(boxW(dstBox),boxW(dstPb)-4),dh=Math.min(boxH(dstBox),boxH(dstPb)-4);
    const dst=[Math.min(Math.max(dstBox[0],dstPb[0]+2),dstPb[2]-2-dw),
               Math.min(Math.max(dstBox[1],dstPb[1]+2),dstPb[3]-2-dh)];
    const dstClamped=[dst[0],dst[1],dst[0]+dw,dst[1]+dh];
    const beforeText=typeof readLogicalPages==='function'?await readLogicalPages(input):null;
    if(beforeText&&beforeText.length!==n)stop('output');
    if(mode!=='delete')crop=extractCrop(input,srcPage,srcClamped);
    d=new pdf.PDFDocument(input);
    if(mode!=='copy'){
      // Remove the original for real: image pixels and touched line art
      // inside the box; text stays (the name under a signature is text).
      pageObj=d.loadPage(srcPage);
      const annot=pageObj.createAnnotation('Redact');
      annot.setRect(srcClamped);
      pageObj.applyRedactions(false,
        pdf.PDFPage.REDACT_IMAGE_PIXELS,
        lineArt==='touched'?pdf.PDFPage.REDACT_LINE_ART_REMOVE_IF_TOUCHED:pdf.PDFPage.REDACT_LINE_ART_REMOVE_IF_COVERED,
        pdf.PDFPage.REDACT_TEXT_NONE);
      pageObj.destroy();pageObj=null;
    }
    if(mode!=='delete'){
      const pageDict=d.findPage(dstPage);
      // Keep the image alive until after saving: MuPDF may reference the
      // pixmap lazily, and destroying it early yields a transparent copy
      // in the browser build.
      img=new pdf.Image(crop.pixmap);
      const tag=resource(d,pageDict,'XObject',d.addImage(img));
      const p=d.loadPage(dstPage);
      let matrix;
      try{matrix=pdf.Matrix.invert(p.getTransform());}finally{p.destroy();}
      append(d,pageDict,
        `${num(dw)} 0 0 ${num(-dh)} ${num(dstClamped[0])} ${num(dstClamped[3])} cm /${tag} Do`,
        matrix);
    }
    const output=consume(d.saveToBuffer({incremental:'no',garbage:2,compress:'yes'}));
    out=new pdf.PDFDocument(output);
    if(gate(out)!==n)stop('output');
    if(beforeText){
      const afterText=await readLogicalPages(output);
      if(afterText.length!==n||afterText.some((t,i)=>t!==beforeText[i]))stop('logical-order');
    }
    // Pixels may change only inside the source box (move/delete) and/or
    // the destination box (copy/move); something must actually change.
    const allowed=new Map();
    if(mode!=='copy')allowed.set(srcPage,[srcClamped]);
    if(mode!=='delete')allowed.set(dstPage,[...(allowed.get(dstPage)??[]),dstClamped]);
    let changedDst=0,changedSrc=0;
    for(let i=0;i<n;i++){
      const a=pixels(src,i),b=pixels(out,i);
      if(a.w!==b.w||a.h!==b.h||a.p.length!==b.p.length)stop('render');
      const boxes=allowed.get(i)??[];
      for(let j=0;j<a.p.length;j+=3){
        // A transparent image makes MuPDF render the page through a
        // transparency group, shifting existing ink by one level.
        // Ignore that noise; real changes are far larger.
        const diff=Math.max(Math.abs(a.p[j]-b.p[j]),Math.abs(a.p[j+1]-b.p[j+1]),
                            Math.abs(a.p[j+2]-b.p[j+2]));
        if(diff<=2)continue;
        const k=j/3,x=k%a.w+a.x,y=Math.floor(k/a.w)+a.y;
        const inside=boxes.some(box=>x>=Math.floor(box[0])-2&&x<=Math.ceil(box[2])+2&&
                                     y>=Math.floor(box[1])-2&&y<=Math.ceil(box[3])+2);
        if(!inside){
          const lightened=b.p[j]>=a.p[j]-2&&b.p[j+1]>=a.p[j+1]-2&&b.p[j+2]>=a.p[j+2]-2;
          if(!(lineArt==='touched'&&mode!=='copy'&&lightened))stop('outside-change');
          continue;
        }
        if(mode!=='delete'&&i===dstPage&&x>=dstClamped[0]-2&&x<=dstClamped[2]+2&&
           y>=dstClamped[1]-2&&y<=dstClamped[3]+2)changedDst++;
        if(mode!=='copy'&&i===srcPage&&x>=srcClamped[0]-2&&x<=srcClamped[2]+2&&
           y>=srcClamped[1]-2&&y<=srcClamped[3]+2)changedSrc++;
      }
    }
    if(mode!=='delete'&&changedDst<5)stop('render');
    if(mode!=='copy'&&changedSrc<5)stop('render');
    return {ok:true,output,pages:n,page:dstPage,box:dstClamped,srcBox:srcClamped,
            kind:'signature-'+mode,changedPixels:changedDst+changedSrc};
  }catch(e){return {ok:false,reason:e instanceof Refusal?e.message:'unreadable'};}
  finally{pageObj?.destroy();img?.destroy();crop?.pixmap.destroy();out?.destroy();d?.destroy();src?.destroy();}
}

export async function placeSignature(input,opts,readLogicalPages){
  const first=await placeSignatureOnce(input,opts,readLogicalPages,'covered');
  if(first.ok||opts?.mode==='copy')return first;
  if(!['outside-change','render'].includes(first.reason))return first;
  const second=await placeSignatureOnce(input,opts,readLogicalPages,'touched');
  return second.ok?second:first;
}
