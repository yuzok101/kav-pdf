// Hebrew OCR for scanned pages, fully local (Yoni 2026-12-30).
// Tesseract.js (Apache-2.0) + Hebrew traineddata are self-hosted under
// ocr/ and loaded ONLY when a scanned page needs them; a normal PDF
// never downloads them. The page image never leaves the device.
import { applyCorrections, recordOcr, recordFailure, diagnose } from './learn.mjs';

const base=()=>new URL('ocr/',document.baseURI).href;
let libPromise=null,workerPromise=null;
function loadLib(){
  if(window.Tesseract)return Promise.resolve(window.Tesseract);
  libPromise??=new Promise((resolve,reject)=>{
    const s=document.createElement('script');
    s.src=base()+'tesseract.min.js';
    s.onload=()=>window.Tesseract?resolve(window.Tesseract):reject(Error('ocr-lib'));
    s.onerror=()=>reject(Error('ocr-lib'));
    document.head.append(s);
  });
  return libPromise;
}
async function getWorker(onProgress){
  workerPromise??=(async()=>{
    const T=await loadLib();
    const worker=await T.createWorker(['heb','eng'],1,{
      workerPath:base()+'worker.min.js',
      corePath:base().replace(/\/$/,''),
      langPath:base().replace(/\/$/,''),
      logger:m=>{if(m.status==='recognizing text')onProgress?.(m.progress);},
    });
    // PSM 4 is mandatory: the default (6) skips bordered tables entirely.
    await worker.setParameters({tessedit_pageseg_mode:'4'});
    return worker;
  })();
  try{return await workerPromise;}
  catch(e){workerPromise=null;throw e;}
}
// Image signals for diagnosis: ink coverage + contrast, from pixels.
export function imageSignals(canvas){
  const ctx=canvas.getContext('2d',{willReadFrequently:true});
  const {data,width,height}=ctx.getImageData(0,0,canvas.width,canvas.height);
  let ink=0,sum=0,sum2=0,n=0;
  for(let i=0;i<data.length;i+=16){ // sample every 4th pixel
    const g=(data[i]+data[i+1]+data[i+2])/3;
    if(g<160)ink++;sum+=g;sum2+=g*g;n++;
  }
  const mean=sum/n,sd=Math.sqrt(Math.max(0,sum2/n-mean*mean));
  return{inkRatio:ink/n,contrast:Math.min(1,sd/90),width,height};
}
function enhanced(canvas,mode){
  const out=document.createElement('canvas');
  if(mode==='rotate'){out.width=canvas.height;out.height=canvas.width;}
  else{out.width=canvas.width;out.height=canvas.height;}
  const ctx=out.getContext('2d');
  if(mode==='rotate'){ctx.translate(out.width/2,out.height/2);ctx.rotate(Math.PI/2);
    ctx.drawImage(canvas,-canvas.width/2,-canvas.height/2);return out;}
  ctx.filter='grayscale(1) contrast(1.9) brightness(1.08)';
  ctx.drawImage(canvas,0,0);
  return out;
}
async function recognise(canvas,onProgress){
  const worker=await getWorker(onProgress);
  const {data}=await worker.recognize(canvas);
  const words=(data.words||[])
    .filter(w=>w.text?.trim())
    .map(w=>({text:w.text.replace(/[\u200e\u200f\u202a-\u202e]/gu,'').trim(),confidence:w.confidence,
      bbox:w.bbox}));
  const meanConf=words.length?words.reduce((a,w)=>a+w.confidence,0)/words.length:0;
  return{words,meanConf};
}
// Recognise a rendered page canvas. pageW/pageH are PDF points, so word
// boxes come back in points like every other word in the editor.
// Diagnoses failure and retries once with contrast/rotation by itself.
export async function ocrPage(canvas,pageW,pageH,{onProgress,onDiagnose}={}){
  const signals=imageSignals(canvas);
  let attempt=await recognise(canvas,onProgress);
  let diag=null;
  if(attempt.words.length<3||attempt.meanConf<35){
    diag=diagnose({hasText:false,wordCount:attempt.words.length,
      meanConf:attempt.meanConf,...signals});
    if(diag&&(diag.action==='contrast'||diag.action==='rotate')){
      onDiagnose?.(diag);
      recordFailure(diag.kind);
      const retry=await recognise(enhanced(canvas,diag.action),onProgress);
      if(retry.words.length>attempt.words.length||retry.meanConf>attempt.meanConf+8){
        attempt=retry;
        if(diag.action==='rotate'){ // boxes are in rotated space: map back
          const W=canvas.width,H=canvas.height;
          for(const w of attempt.words){const b=w.bbox;
            w.bbox={x0:b.y0,y0:H-b.x1,x1:b.y1,y1:H-b.x0};}
        }
      }
    }
  }
  const sx=pageW/canvas.width,sy=pageH/canvas.height;
  const words=attempt.words.map(w=>({
    text:w.text,confidence:Math.round(w.confidence),
    box:[w.bbox.x0*sx,w.bbox.y0*sy,w.bbox.x1*sx,w.bbox.y1*sy],
    size:Math.max(6,(w.bbox.y1-w.bbox.y0)*sy*.82),
    baseline:w.bbox.y1*sy-(w.bbox.y1-w.bbox.y0)*sy*.18,
    ocr:true,
  }));
  const fixed=applyCorrections(words);
  recordOcr(words);
  return{words,meanConf:attempt.meanConf,diagnosis:diag,fixed,signals};
}
