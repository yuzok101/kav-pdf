import * as pdf from 'mupdf';
import bidiFactory from 'bidi-js';
const bidi=bidiFactory();
const norm=s=>s.normalize('NFC').replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g,'').replace(/\s+/gu,'');
const occurs=(s,q)=>s.split(q).length-1;
export const LIMITS={bytes:32*1024*1024,pages:100,stream:8_000_000,objects:50000,pixels:6_000_000};
export class Refusal extends Error {}
export const stop=code=>{throw new Refusal(code);};
const eq=(a,b)=>a.length===b.length&&a.every((x,i)=>x===b[i]);
const view=b=>{let s=''; for(let i=0;i<b.length;i+=8192)s+=String.fromCharCode(...b.subarray(i,i+8192)); return s;};
const raw=s=>Uint8Array.from(s,x=>x.charCodeAt(0));
const hex=(n,k)=>n.toString(16).padStart(k,'0').toUpperCase();
export const visual=(s,dir='rtl')=>bidi.getReorderedString(s,bidi.getEmbeddingLevels(s,dir==='auto'?undefined:dir));
const refKey=x=>x.isIndirect()?x.asIndirect():null;
export function consume(buf){try{return Uint8Array.from(buf.asUint8Array());}finally{buf.destroy();}}
export const SAFE= /^[^\p{Cc}\p{Cs}]{1,160}$/u;
const PROTECTED_FIELDS=['ByteRange','Perms','DocMDP','FieldMDP'];
// A word/line edit on a regular document is never refused. Digital
// signatures do not block opening or editing either (Yoni, 2026-12-27):
// an empty signature field, a fake/invalid signature and a real signed
// document all open; stripDigitalSignature removes the signature from
// the edited copy so no broken signature remains. Owner-password
// restrictions with an empty user password open normally. The only gate
// left is a document that truly needs a password to read its content.
export function gate(d){
  if(d.needsPassword()) stop('protected');
  const p=d.countPages(); if(p<1) stop('unreadable');
  return p;
}
function signatureInfo(d){
  const root=d.getTrailer().get('Root');
  let signed=false,emptyField=false;
  const seen=new Set();
  const walk=(o,depth)=>{
    if(depth>200)return;
    // Never resolve streams: resolving an image/content stream corrupts
    // it on save (XObject should be a stream).
    if(o.isStream())return;
    const k=refKey(o); if(k!==null){if(seen.has(k))return;seen.add(k); o=o.resolve(); if(o.isStream())return;}
    if(o.isDictionary()){
      const type=o.get('Type').asName(), ft=o.get('FT').asName();
      if(type==='Sig'||PROTECTED_FIELDS.some(x=>!o.get(x).isNull())||!o.get('DSS').isNull())signed=true;
      if(ft==='Sig'){if(o.get('V').isNull())emptyField=true;else signed=true;}
      o.forEach((v,k)=>{walk(v,depth+1);});
    }else if(o.isArray()){o.forEach(v=>walk(v,depth+1));}
  };
  walk(root,0);
  return {signed,emptyField};
}
export function hasDigitalSignature(bytes){
  const d=new pdf.PDFDocument(bytes);
  try{return signatureInfo(d).signed;}finally{d.destroy();}
}
// ---- Output security: signatures, active content, attachments, hidden
// content (Yoni, 2027-01-01). The edited copy must carry none of these,
// however deeply nested: JavaScript on a form field or its widget,
// embedded files wherever referenced, a digital signature that would
// otherwise show as invalid, or text a reader cannot see but can extract.
const objResolve=o=>{if(!o||o.isNull())return o;try{return o.isStream()?o:o.resolve();}catch{return o;}};
const objDict=o=>{const r=objResolve(o);return r&&r.isDictionary()?r:null;};
const objName=(o,k)=>{const r=objDict(o);return r?r.get(k).asName():'';};
const DANGEROUS_ACTIONS=new Set(['JavaScript','Launch','URI','SubmitForm','ImportData','ResetForm','GoToR','GoToE','Sound','Movie','SetOCGState','Rendition','Trans','GoTo3DView','Hide','Named']);
function actionIsSafe(o){
  const r=objDict(o);if(!r)return false;
  // Only an internal GoTo survives. Everything else (JavaScript, URI,
  // Launch, SubmitForm, remote GoTo, Named with a Next chain, ...) goes.
  return r.get('S').asName()==='GoTo'&&r.get('Next').isNull();
}
function fieldTypeOf(r,depth=0){
  if(!r||depth>20)return '';
  const ft=r.get('FT').asName();if(ft)return ft;
  const parent=objDict(r.get('Parent'));
  return parent?fieldTypeOf(parent,depth+1):'';
}
function ocVisibilityMap(d,root){
  const map=new Map();
  const props=objDict(root.get('OCProperties'));if(!props)return map;
  const ocgs=objResolve(props.get('OCGs'));
  const config=objDict(props.get('D'));
  const off=new Set(),on=new Set();
  const collect=(arr,set)=>{const a=objResolve(arr);if(a&&a.isArray())a.forEach(v=>{if(v.isIndirect())set.add(v.asIndirect());});};
  if(config){collect(config.get('OFF'),off);collect(config.get('ON'),on);}
  const baseOff=config&&config.get('BaseState').asName()==='OFF';
  if(ocgs&&ocgs.isArray()){
    let layer=0;
    ocgs.forEach(v=>{
      let visible=baseOff?on.has(v.isIndirect()?v.asIndirect():-1):!off.has(v.isIndirect()?v.asIndirect():-1);
      // MuPDF's own layer state is authoritative when it lines up.
      try{if(layer<d.countLayers())visible=d.isLayerVisible(layer);}catch{}
      layer++;
      if(v.isIndirect())map.set(v.asIndirect(),visible);
    });
  }
  return map;
}
function ocIsVisible(oc,map,depth=0){
  if(!oc||oc.isNull()||depth>10)return true;
  if(oc.isIndirect()&&map.has(oc.asIndirect()))return map.get(oc.asIndirect());
  const r=objDict(oc);if(!r)return true;
  const type=r.get('Type').asName();
  if(type==='OCG')return oc.isIndirect()?(map.get(oc.asIndirect())??true):true;
  if(type==='OCMD'||!r.get('OCGs').isNull()){
    const list=objResolve(r.get('OCGs'));
    const states=[];
    if(list&&list.isArray())list.forEach(v=>states.push(ocIsVisible(v,map,depth+1)));
    else if(list&&!list.isNull())states.push(ocIsVisible(list,map,depth+1));
    if(!states.length)return true;
    const policy=r.get('P').asName()||'AnyOn';
    if(policy==='AllOn')return states.every(Boolean);
    if(policy==='AnyOff')return states.some(s=>!s);
    if(policy==='AllOff')return states.every(s=>!s);
    return states.some(Boolean);
  }
  const ve=objResolve(r.get('VE'));
  if(ve&&ve.isArray()&&ve.length){
    const evalVE=(a,i)=>{
      const head=a.get(i);
      if(head.isName()){
        const op=head.asName();let j=i+1;const vals=[];
        while(j<a.length&&!(a.get(j).isName()&&['And','Or','Not'].includes(a.get(j).asName()))){vals.push(ocIsVisible(a.get(j),map,depth+1));j++;}
        if(op==='Not')return !vals[0];
        if(op==='And')return vals.every(Boolean);
        return vals.some(Boolean);
      }
      return ocIsVisible(head,map,depth+1);
    };
    return evalVE(ve,0);
  }
  return true;
}
const annotHiddenFlags=r=>{const f=r.get('F');return f.isNumber()&&(f.asNumber()&35)!==0;}; // invisible|hidden|no-view
function pruneFieldArray(d,arr,inheritedFT=''){
  const kept=[];
  const list=objResolve(arr);if(!list||!list.isArray())return kept;
  list.forEach(f=>{
    const r=objDict(f);if(!r)return;
    const ft=r.get('FT').asName()||inheritedFT||fieldTypeOf(r);
    if(ft==='Sig')return;
    if(r.get('Subtype').asName()==='Widget'&&annotHiddenFlags(r))return;
    const kids=objResolve(r.get('Kids'));
    if(kids&&kids.isArray()&&kids.length){
      const keptKids=pruneFieldArray(d,kids,ft);
      if(keptKids.length){const a=d.newArray();keptKids.forEach(k=>a.push(k));r.put('Kids',a);}
      else{
        r.delete('Kids');
        // A parent whose every kid was a signature/hidden widget is gone
        // too, unless it is itself a visible merged widget.
        if(r.get('Subtype').asName()!=='Widget')return;
      }
    }
    kept.push(f);
  });
  return kept;
}
function pruneAnnots(d,page,ocMap){
  const raw=page.get('Annots');if(raw.isNull())return;
  const annots=objResolve(raw);if(!annots||!annots.isArray()){page.delete('Annots');return;}
  const cropRaw=page.getInheritable('CropBox'),mediaRaw=page.getInheritable('MediaBox');
  const boxOf=o=>{const a=objResolve(o);if(!a||!a.isArray()||a.length!==4)return null;const v=[0,1,2,3].map(i=>a.get(i).asNumber());return v.every(Number.isFinite)?[Math.min(v[0],v[2]),Math.min(v[1],v[3]),Math.max(v[0],v[2]),Math.max(v[1],v[3])]:null;};
  const crop=boxOf(cropRaw)||boxOf(mediaRaw);
  const kept=d.newArray();
  annots.forEach(a=>{
    const r=objDict(a);if(!r)return;
    const subtype=r.get('Subtype').asName();
    if(fieldTypeOf(r)==='Sig')return;
    if(['FileAttachment','Sound','Movie','RichMedia','3D','Screen','PrinterMark','TrapNet','Projection'].includes(subtype))return;
    if(annotHiddenFlags(r))return;
    if(!r.get('OC').isNull()&&!ocIsVisible(r.get('OC'),ocMap))return;
    const rect=boxOf(r.get('Rect'));
    if(rect){
      if(rect[2]-rect[0]<=0||rect[3]-rect[1]<=0)return;
      if(crop&&(rect[2]<=crop[0]||rect[0]>=crop[2]||rect[3]<=crop[1]||rect[1]>=crop[3]))return;
    }
    if(subtype==='Link'){
      const act=r.get('A');
      if(!act.isNull()&&!actionIsSafe(act))return;
      if(act.isNull()&&r.get('Dest').isNull())return;
    }
    kept.push(a);
  });
  if(kept.length)page.put('Annots',kept);else page.delete('Annots');
}
function stripSignatureInDoc(d){
  const root=d.getTrailer().get('Root'),rootDict=objDict(root);
  if(!rootDict)return;
  rootDict.delete('Perms');rootDict.delete('DSS');rootDict.delete('Legal');
  const acro=objDict(rootDict.get('AcroForm'));
  if(acro){
    acro.delete('SigFlags');
    const fields=pruneFieldArray(d,acro.get('Fields'));
    if(fields.length){const a=d.newArray();fields.forEach(f=>a.push(f));acro.put('Fields',a);}
    else rootDict.delete('AcroForm');
  }
  const ocMap=ocVisibilityMap(d,rootDict);
  for(let i=0;i<d.countPages();i++)pruneAnnots(d,d.findPage(i),ocMap);
}
// Remove every digital signature (and empty signature field) so the
// edited copy carries no invalid signature. Visible page content,
// including a signature picture drawn on the page, stays; the signature
// field/widget itself is removed wherever it is nested.
export function stripDigitalSignature(bytes){
  const d=new pdf.PDFDocument(bytes);
  try{
    if(d.needsPassword())stop('protected');
    const info=signatureInfo(d);
    if(!info.signed&&!info.emptyField)return {bytes,removed:false};
    stripSignatureInDoc(d);
    const out=consume(d.saveToBuffer({incremental:'no',garbage:4,compress:'yes'}));
    return {bytes:out,removed:info.signed};
  }finally{d.destroy();}
}
// ---- Hidden content in content streams ----
// Text a reader cannot see (invisible rendering mode, white on white,
// black on black, zero alpha, microscopic, off-page, clipped away,
// inside a switched-off layer, or painted over by an opaque cover) is
// removed from the stream, not merely covered. Visible text, including
// white text on a dark backdrop, stays.
const matMul=(o,i)=>[o[0]*i[0]+o[2]*i[1],o[1]*i[0]+o[3]*i[1],o[0]*i[2]+o[2]*i[3],o[1]*i[2]+o[3]*i[3],o[0]*i[4]+o[2]*i[5]+o[4],o[1]*i[4]+o[3]*i[5]+o[5]];
const matPt=(m,x,y)=>[m[0]*x+m[2]*y+m[4],m[1]*x+m[3]*y+m[5]];
function cleanContentStream(s,{crop,resources,ocMap,pageLevel},shared=null){
  if(/\bBI\b/.test(s))return null; // inline images: do not guess
  let ts;try{ts=tokens(s);}catch{return null;}
  const resDict=name=>resources?objDict(resources.get(name)):null;
  const properties=resDict('Properties'),extGState=resDict('ExtGState'),xobjects=resDict('XObject');
  // A Contents array is one logical stream: graphics state, backdrops
  // and covers carry across members, so they are shared when given.
  const edits=[],textOps=shared?shared.textOps:[],backdrops=shared?shared.backdrops:[];
  let state=shared?shared.state:{ctm:[1,0,0,1,0,0],clip:crop?[...crop]:null,fill:[0,0,0],stroke:[0,0,0],cs:'DeviceGray',CS:'DeviceGray',alpha:1,strokeAlpha:1,tr:0,tz:100,fontSize:0,tm:[1,0,0,1,0,0],tlm:[1,0,0,1,0,0]};
  const stack=shared?shared.stack:[],marked=shared?shared.marked:[];
  let path=[],pendingClip=null,operands=[],nesting=0;
  let removeFrom=shared?shared.removeFrom:-1,removeDepth=shared?shared.removeDepth:0;
  const nums=ops=>ops.filter(t=>t.type==='number').map(t=>+t.v);
  const colorOf=(vals,cs)=>{
    if(cs==='DeviceGray'&&vals.length>=1)return[vals[0],vals[0],vals[0]];
    if(cs==='DeviceRGB'&&vals.length>=3)return vals.slice(0,3);
    if(cs==='DeviceCMYK'&&vals.length>=4){const[c,m,y,k]=vals;return[1-Math.min(1,c+k),1-Math.min(1,m+k),1-Math.min(1,y+k)];}
    return null;
  };
  const pathBox=()=>{
    if(!path.length)return null;
    const pts=path.map(([x,y])=>matPt(state.ctm,x,y));
    return[Math.min(...pts.map(p=>p[0])),Math.min(...pts.map(p=>p[1])),Math.max(...pts.map(p=>p[0])),Math.max(...pts.map(p=>p[1]))];
  };
  const intersect=(a,b)=>a&&b?[Math.max(a[0],b[0]),Math.max(a[1],b[1]),Math.min(a[2],b[2]),Math.min(a[3],b[3])]:a||b;
  const covers=(box,pt)=>box&&pt[0]>=box[0]-1&&pt[0]<=box[2]+1&&pt[1]>=box[1]-1&&pt[1]<=box[3]+1;
  const recordBackdrop=(box,color)=>{
    if(!box||box[2]-box[0]<=0||box[3]-box[1]<=0)return;
    backdrops.push({box,color});
    // An opaque cover painted over earlier text hides it: remove that text.
    if(color!==null||true){
      for(const t of textOps){
        if(t.dropped)continue;
        if(box[0]<=t.box[0]+1&&box[1]<=t.box[1]+1&&box[2]>=t.box[2]-1&&box[3]>=t.box[3]-1){
          t.dropped=true;t.edits.push({start:t.start,end:t.end,text:t.replacement});
        }
      }
    }
  };
  const textHidden=(chars)=>{
    if(!chars.trim())return false;
    if(state.tr===3||state.tr===7)return true;
    const scaleY=Math.hypot(state.tm[2],state.tm[3])*Math.hypot(state.ctm[2],state.ctm[3]);
    const effSize=state.fontSize*(scaleY||1);
    if(effSize>0&&effSize<1)return true;
    if(Math.abs(state.tz)<2)return true;
    const origin=matPt(state.ctm,...matPt(state.tm,0,0));
    if(crop&&(origin[0]<crop[0]-Math.max(4,effSize)||origin[0]>crop[2]+4||origin[1]<crop[1]-Math.max(4,effSize*2)||origin[1]>crop[3]+Math.max(4,effSize)))return true;
    if(state.clip&&!covers(state.clip,origin))return true;
    const useStroke=state.tr===1||state.tr===2;
    const alpha=state.tr===1?state.strokeAlpha:state.alpha;
    if(alpha<0.02&&!(useStroke&&state.strokeAlpha>=0.02&&state.tr===2))return true;
    const fg=state.tr===1?state.stroke:state.fill;
    if(fg){
      let bg=pageLevel?[1,1,1]:null,unknown=false;
      for(const b of backdrops)if(covers(b.box,origin)){if(b.color===null)unknown=true;else{bg=b.color;unknown=false;}}
      if(bg&&!unknown){
        const dist=Math.hypot(fg[0]-bg[0],fg[1]-bg[1],fg[2]-bg[2]);
        const strokeVisible=state.tr===2&&state.stroke&&Math.hypot(state.stroke[0]-bg[0],state.stroke[1]-bg[1],state.stroke[2]-bg[2])>0.15&&state.strokeAlpha>=0.02;
        if(dist<0.06&&!strokeVisible)return true;
      }
    }
    return false;
  };
  for(const t of ts){
    if(t.type==='del'){
      if(t.v==='['||t.v==='<<')nesting++;
      else if(t.v===']'||t.v==='>>')nesting=Math.max(0,nesting-1);
      operands.push(t);continue;
    }
    if(t.type!=='op'||nesting>0){operands.push(t);continue;}
    const op=t.v,ops=operands;operands=[];
    const start=ops.length?ops[0].start:t.start;
    if(removeDepth>0){
      if(op==='BDC'||op==='BMC')removeDepth++;
      else if(op==='EMC'&&--removeDepth===0)edits.push({start:removeFrom,end:t.end,text:''});
      continue;
    }
    if(op==='BDC'||op==='BMC'){
      const tag=ops.find(x=>x.type==='name')?.v??'';
      let kind='other';
      if(op==='BDC'&&tag==='OC'){
        const prop=ops[1];
        let oc=null;
        if(prop?.type==='name'&&properties)oc=properties.get(prop.v);
        if(oc&&!ocIsVisible(oc,ocMap)){removeFrom=start;removeDepth=1;continue;}
        kind='unwrap';
      }else if(op==='BDC'&&ops.some(x=>x.type==='name'&&x.v==='ActualText'))kind='unwrap';
      if(kind==='unwrap')edits.push({start,end:t.end,text:''});
      marked.push(kind);continue;
    }
    if(op==='EMC'){
      if(marked.pop()==='unwrap')edits.push({start,end:t.end,text:''});
      continue;
    }
    const v=nums(ops);
    switch(op){
      case 'q':stack.push({...state,ctm:[...state.ctm],clip:state.clip?[...state.clip]:null,tm:[...state.tm],tlm:[...state.tlm]});break;
      case 'Q':if(stack.length)state=stack.pop();break;
      case 'cm':if(v.length===6)state.ctm=matMul(state.ctm,v);break;
      case 'rg':state.fill=v.slice(0,3);break;
      case 'RG':state.stroke=v.slice(0,3);break;
      case 'g':state.fill=[v[0],v[0],v[0]];break;
      case 'G':state.stroke=[v[0],v[0],v[0]];break;
      case 'k':state.fill=colorOf(v,'DeviceCMYK');break;
      case 'K':state.stroke=colorOf(v,'DeviceCMYK');break;
      case 'cs':state.cs=ops.find(x=>x.type==='name')?.v??state.cs;break;
      case 'CS':state.CS=ops.find(x=>x.type==='name')?.v??state.CS;break;
      case 'sc':case 'scn':state.fill=colorOf(v,state.cs);break;
      case 'SC':case 'SCN':state.stroke=colorOf(v,state.CS);break;
      case 'gs':{
        const name=ops.find(x=>x.type==='name')?.v;
        const gs=name&&extGState?objDict(extGState.get(name)):null;
        if(gs){
          const ca=gs.get('ca'),CA=gs.get('CA');
          if(ca.isNumber())state.alpha=ca.asNumber();
          if(CA.isNumber())state.strokeAlpha=CA.asNumber();
        }
        break;
      }
      case 'Tr':if(v.length)state.tr=v[0];break;
      case 'Tz':if(v.length)state.tz=v[0];break;
      case 'Tf':if(v.length)state.fontSize=v.at(-1);break;
      case 'BT':state.tm=[1,0,0,1,0,0];state.tlm=[1,0,0,1,0,0];break;
      case 'Tm':if(v.length===6){state.tm=[...v];state.tlm=[...v];}break;
      case 'Td':case 'TD':if(v.length===2){state.tlm=matMul(state.tlm,[1,0,0,1,v[0],v[1]]);state.tm=[...state.tlm];}break;
      case 'T*':state.tlm=matMul(state.tlm,[1,0,0,1,0,-(state.fontSize*1.2||12)]);state.tm=[...state.tlm];break;
      case 'm':case 'l':if(v.length===2)path.push([v[0],v[1]]);break;
      case 'c':for(let i=0;i+1<v.length;i+=2)path.push([v[i],v[i+1]]);break;
      case 'v':case 'y':for(let i=0;i+1<v.length;i+=2)path.push([v[i],v[i+1]]);break;
      case 're':if(v.length===4)path.push([v[0],v[1]],[v[0]+v[2],v[1]+v[3]]);break;
      case 'W':case 'W*':pendingClip=pathBox();break;
      case 'n':if(pendingClip){state.clip=intersect(state.clip,pendingClip);pendingClip=null;}path=[];break;
      case 'f':case 'F':case 'f*':case 'B':case 'B*':case 'b':case 'b*':{
        if(pendingClip){state.clip=intersect(state.clip,pendingClip);pendingClip=null;}
        if(state.alpha>=0.98)recordBackdrop(pathBox(),state.fill);
        path=[];break;
      }
      case 'sh':recordBackdrop(crop?[...crop]:null,null);break; // shading: backdrop colour unknown
      case 'S':case 's':if(pendingClip){state.clip=intersect(state.clip,pendingClip);pendingClip=null;}path=[];break;
      case 'Do':{
        const name=ops.find(x=>x.type==='name')?.v;
        const xo=name&&xobjects?xobjects.get(name):null;
        const xd=xo?objDict(xo):null;
        let drop=false,box=null;
        if(xd){
          if(!xd.get('OC').isNull()&&!ocIsVisible(xd.get('OC'),ocMap))drop=true;
          const bb=objResolve(xd.get('BBox'));
          if(bb&&bb.isArray()&&bb.length===4){
            const c=[0,1,2,3].map(i=>bb.get(i).asNumber());
            const pts=[[c[0],c[1]],[c[2],c[1]],[c[0],c[3]],[c[2],c[3]]].map(p=>matPt(state.ctm,...p));
            box=[Math.min(...pts.map(p=>p[0])),Math.min(...pts.map(p=>p[1])),Math.max(...pts.map(p=>p[0])),Math.max(...pts.map(p=>p[1]))];
          }else{
            const pts=[[0,0],[1,0],[0,1],[1,1]].map(p=>matPt(state.ctm,...p));
            box=[Math.min(...pts.map(p=>p[0])),Math.min(...pts.map(p=>p[1])),Math.max(...pts.map(p=>p[0])),Math.max(...pts.map(p=>p[1]))];
          }
          if(crop&&box&&(box[2]<=crop[0]||box[0]>=crop[2]||box[3]<=crop[1]||box[1]>=crop[3]))drop=true;
          if(state.alpha<0.02)drop=true;
        }
        if(drop)edits.push({start,end:t.end,text:''});
        else if(box&&state.alpha>=0.98)recordBackdrop(box,null);
        break;
      }
      case 'Tj':case 'TJ':case "'":case '"':{
        const chars=ops.filter(x=>x.type==='string').map(x=>x.v).join('');
        const replacement=op==="'"||op==='"'?'T*':'';
        const origin=matPt(state.ctm,...matPt(state.tm,0,0));
        const eff=Math.max(1,state.fontSize||12);
        const width=Math.max(eff,chars.length*eff*0.55);
        const box=[origin[0]-2,origin[1]-eff*0.35,origin[0]+width,origin[1]+eff*1.05];
        const rec={start,end:t.end,replacement,box,dropped:false,edits};
        textOps.push(rec);
        if(textHidden(chars)){rec.dropped=true;edits.push({start,end:t.end,text:replacement});}
        // Advance the text matrix roughly so following relative text and
        // backdrop checks stay in the right place.
        state.tm=matMul(state.tm,[1,0,0,1,width/Math.max(1,Math.hypot(state.ctm[0],state.ctm[1])),0]);
        break;
      }
      default:break;
    }
  }
  if(removeDepth>0&&removeFrom>=0&&removeFrom<s.length)edits.push({start:removeFrom,end:s.length,text:''});
  if(shared){shared.state=state;shared.removeDepth=removeDepth;shared.removeFrom=removeDepth>0?0:-1;}
  return edits;
}
function cleanHiddenContent(d,rootDict,ocMap){
  const visited=new Set();
  const boxOf=o=>{const a=objResolve(o);if(!a||!a.isArray()||a.length!==4)return null;const v=[0,1,2,3].map(i=>a.get(i).asNumber());return v.every(Number.isFinite)?[Math.min(v[0],v[2]),Math.min(v[1],v[3]),Math.max(v[0],v[2]),Math.max(v[1],v[3])]:null;};
  const applyContentEdits=(obj,s,edits)=>{
    if(!edits.length)return;
    edits.sort((a,b)=>a.start-b.start);
    let out='',pos=0;
    for(const e of edits){if(e.start<pos)continue;out+=s.slice(pos,e.start)+e.text;pos=e.end;}
    out+=s.slice(pos);
    if(out!==s){try{obj.writeStream(raw(out));}catch{}}
  };
  const cleanStream=(obj,opts,shared=null)=>{
    if(!obj||obj.isNull()||!obj.isStream())return;
    let s;try{s=view(consume(obj.readStream()));}catch{return;}
    if(s.length>LIMITS.stream)return;
    const edits=cleanContentStream(s,opts,shared);
    if(!edits)return;
    if(shared){shared.pending.push({obj,s,edits});return;}
    applyContentEdits(obj,s,edits);
  };
  const cleanForm=(obj,fallbackResources,depth)=>{
    if(!obj||obj.isNull()||depth>8)return;
    const key=obj.isIndirect()?obj.asIndirect():null;
    if(key!==null){if(visited.has(key))return;visited.add(key);}
    const dict=objDict(obj);if(!dict)return;
    const resources=objDict(dict.get('Resources'))||fallbackResources;
    cleanStream(obj,{crop:boxOf(dict.get('BBox')),resources,ocMap,pageLevel:false});
    const xo=resources?objDict(resources.get('XObject')):null;
    if(xo)xo.forEach(v=>{const vd=objDict(v);if(vd&&vd.get('Subtype').asName()==='Form')cleanForm(v,resources,depth+1);});
  };
  for(let i=0;i<d.countPages();i++){
    const page=d.findPage(i);
    const resources=objDict(page.getInheritable('Resources'));
    const crop=boxOf(page.getInheritable('CropBox'))||boxOf(page.getInheritable('MediaBox'));
    const contents=page.get('Contents');
    const list=contents.isArray()?Array.from({length:contents.length},(_,j)=>contents.get(j)):[contents];
    const shared={textOps:[],backdrops:[],stack:[],marked:[],pending:[],removeFrom:-1,removeDepth:0,
      state:{ctm:[1,0,0,1,0,0],clip:crop?[...crop]:null,fill:[0,0,0],stroke:[0,0,0],cs:'DeviceGray',CS:'DeviceGray',alpha:1,strokeAlpha:1,tr:0,tz:100,fontSize:0,tm:[1,0,0,1,0,0],tlm:[1,0,0,1,0,0]}};
    for(const c of list)cleanStream(c,{crop,resources,ocMap,pageLevel:true},shared);
    for(const pending of shared.pending)applyContentEdits(pending.obj,pending.s,pending.edits);
    const xo=resources?objDict(resources.get('XObject')):null;
    if(xo)xo.forEach(v=>{const vd=objDict(v);if(vd&&vd.get('Subtype').asName()==='Form')cleanForm(v,resources,0);});
    const annots=objResolve(page.get('Annots'));
    if(annots&&annots.isArray())annots.forEach(a=>{
      const ad=objDict(a);if(!ad)return;
      const walkAP=o=>{
        if(!o||o.isNull())return;
        if(o.isStream()){cleanForm(o,resources,0);return;}
        const dict=objDict(o);if(dict)dict.forEach(v=>walkAP(v));
      };
      walkAP(ad.get('AP'));
    });
  }
}
// Strict output hygiene (Yoni, 2027-01-01: strictest information security).
// Applied to every edit result before it can be downloaded: no metadata,
// no JavaScript or other active actions anywhere (document, page, form
// field, widget, outline, annotation), no embedded/associated files, no
// digital signature, no hidden text. Visible page content, ordinary form
// fields with their values, and internal GoTo links stay.
export function sanitizeOutput(bytes){
  const d=new pdf.PDFDocument(bytes);
  try{
    if(d.needsPassword())return bytes;
    const trailer=d.getTrailer(),root=trailer.get('Root'),rootDict=objDict(root);
    if(!rootDict)return bytes;
    const ocMap=ocVisibilityMap(d,rootDict);
    // 1. Signatures and dangerous/hidden annotations and fields.
    stripSignatureInDoc(d);
    // 2. Hidden text in page / form / appearance content streams.
    cleanHiddenContent(d,rootDict,ocMap);
    // 3. Catalog-level removals.
    for(const k of ['Metadata','OpenAction','AA','Perms','DSS','PieceInfo','AF','Collection','Legal','Requirements','OCProperties','NeedsRendering','UR','UR3'])
      rootDict.delete(k);
    if(rootDict.get('PageMode').asName()==='UseAttachments')rootDict.put('PageMode',d.newName('UseNone'));
    const names=objDict(rootDict.get('Names'));
    if(names){names.delete('EmbeddedFiles');names.delete('JavaScript');if(!names.length)rootDict.delete('Names');}
    const acro=objDict(rootDict.get('AcroForm'));
    if(acro){acro.delete('XFA');acro.delete('AA');acro.delete('CO');acro.delete('SigFlags');}
    // 4. Every reachable dictionary: strip active/attachment/hidden keys.
    const DELETE_KEYS=['AA','PA','AF','EF','FS','EmbeddedFiles','JavaScript','JS','XFA','CO','SigFlags','Perms','DSS','OCProperties','OpenAction','Metadata','PieceInfo','Thumb','ByteRange','DocMDP','FieldMDP','ActualText','Alt','Legal','Collection','Requirements','UR','UR3','AFRelationship','OC','Trans'];
    const visited=new Set(),pending=[trailer];
    let guard=0;
    while(pending.length&&guard++<200000){
      const o=pending.pop();
      if(!o||o.isNull())continue;
      if(o.isIndirect()){const id=o.asIndirect();if(visited.has(id))continue;visited.add(id);}
      const r=objDict(o);
      if(r){
        const entries=[];try{r.forEach((v,k)=>entries.push([k,v]));}catch{}
        for(const k of DELETE_KEYS)try{r.delete(k);}catch{}
        for(const key of ['A','Next']){
          const act=r.get(key);
          if(!act.isNull()){
            const list=objResolve(act);
            if(list&&list.isArray()){
              const kept=d.newArray();let any=false;
              list.forEach(x=>{if(actionIsSafe(x)){kept.push(x);any=true;}});
              if(any)r.put(key,kept);else r.delete(key);
            }else if(!actionIsSafe(act))r.delete(key);
          }
        }
        for(const [k,v] of entries)if(!DELETE_KEYS.includes(k)&&k!=='A'&&k!=='Next')pending.push(v);
      }else{
        const a=objResolve(o);
        if(a&&a.isArray())a.forEach(v=>pending.push(v));
      }
    }
    // 5. Neutralise any remaining dangerous object, reachable or not, so
    // nothing survives through an unexpected reference. Garbage
    // collection then drops the emptied orphans from the file.
    for(let i=1;i<d.countObjects();i++){
      let o;try{o=d.newIndirect(i);}catch{continue;}
      const r=objDict(o);if(!r)continue;
      const type=r.get('Type').asName(),s=r.get('S').asName(),ft=r.get('FT').asName();
      const dangerous=type==='Sig'||type==='EmbeddedFile'||type==='Filespec'||ft==='Sig'||DANGEROUS_ACTIONS.has(s)||!r.get('ByteRange').isNull();
      if(!dangerous)continue;
      if(o.isStream()){try{o.writeStream('');}catch{}}
      const keys=[];try{r.forEach((v,k)=>keys.push(k));}catch{}
      for(const k of keys)try{r.delete(k);}catch{}
    }
    // Clear MuPDF's cached metadata last, or the writer puts the Info
    // dictionary (and document ID) back on save.
    for(const k of ['Title','Author','Subject','Keywords','Creator','Producer','CreationDate','ModDate','Trapped'])
      try{d.setMetaData(k,'');}catch{}
    const freshTrailer=d.getTrailer();freshTrailer.delete('Info');freshTrailer.delete('ID');
    return consume(d.saveToBuffer({incremental:'no',garbage:4,compress:'yes'}));
  }finally{d.destroy();}
}
// PDF content lexer for ordinary page streams. Byte offsets are preserved; unsupported
// constructs fail closed. Tokenizer never treats text in strings/comments as operators.
function tokens(s){
  const out=[]; let i=0;
  const ws=c=>/[\x00\x09\x0a\x0c\x0d\x20]/.test(c??'');
  const del=c=>/[()[\]<>/{}%]/.test(c??'');
  const add=(start,type,v)=>out.push({start,end:i,type,v});
  while(i<s.length){
    if(out.length>=100_000)stop('limit');
    let c=s[i], a=i;
    if(ws(c)){i++;continue;}
    if(c==='%'){while(i<s.length&&!/[\r\n]/.test(s[i]))i++;continue;}
    if(c==='('){
      let depth=1,v='';i++;
      while(i<s.length&&depth){
        c=s[i++];
        if(c==='\\'){
          if(i>=s.length)stop('structure');
          const x=s[i++];
          if(/[0-7]/.test(x)){let o=x;while(o.length<3&&/[0-7]/.test(s[i]??''))o+=s[i++];v+=String.fromCharCode(parseInt(o,8)&255);}
          else if(x==='\r'||x==='\n'){if(x==='\r'&&s[i]==='\n')i++;}
          else v+=({n:'\n',r:'\r',t:'\t',b:'\b',f:'\f'})[x]??x;
        } else if(c==='('){depth++;v+=c;} else if(c===')'){if(--depth)v+=c;}
        else if(c==='\r'){if(s[i]==='\n')i++;v+='\n';}else v+=c;
      }
      if(depth)stop('structure'); add(a,'string',view(raw(v)));continue;
    }
    if(c==='<'&&s[i+1]!=='<'){
      const z=s.indexOf('>',i+1);if(z<0)stop('structure');
      let v=s.slice(i+1,z).replace(/[\x00\x09\x0a\x0c\x0d\x20]/g,'');
      if(!/^[\da-f]*$/i.test(v))stop('structure');if(v.length%2)v+='0'; i=z+1;
      add(a,'string',String.fromCharCode(...(v.match(/../g)??[]).map(x=>parseInt(x,16))));continue;
    }
    if(c==='/' ){i++;while(i<s.length&&!ws(s[i])&&!del(s[i]))i++;add(a,'name',s.slice(a+1,i).replace(/#([0-9a-f]{2})/gi,(_,h)=>String.fromCharCode(parseInt(h,16))));continue;}
    if(del(c)){i+=(s.slice(i,i+2)==='<<'||s.slice(i,i+2)==='>>')?2:1;add(a,'del',s.slice(a,i));continue;}
    while(i<s.length&&!ws(s[i])&&!del(s[i]))i++;
    const v=s.slice(a,i); add(a,/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(v)?'number':'op',v);
  }
  return out;
}
function cmap(font){
  if(!font.isDictionary())return null;
  const subtype=font.get('Subtype').asName(), map=font.get('ToUnicode');
  const n=subtype==='TrueType'?1:subtype==='Type0'&&font.get('Encoding').asName()==='Identity-H'?2:0;
  const fd=(n===2?font.get('DescendantFonts',0):font).get('FontDescriptor');
  if(!n||!fd.get('FontFile2').isStream()||!map.isStream())return null;
  const s=view(consume(map.readStream()));
  if(s.length>LIMITS.stream||/\busecmap\b/.test(s))return null;
  const entries=[...s.matchAll(/(\d+)\s+begincodespacerange\s*([^]*?)endcodespacerange/g)];
  const codeSpace=entries[0]?.[2].trim().match(/^<([\da-f]+)>\s*<([\da-f]+)>$/i);
  if(entries.length!==1||entries[0][1]!=='1'||!codeSpace||codeSpace[1].length!==2*n||codeSpace[2].length!==2*n)return null;
  const minCode=parseInt(codeSpace[1],16),maxCode=parseInt(codeSpace[2],16);
  const decode=new Map(), encode=new Map(), ambig=new Set();
  const add=(i,u)=>{
    if(i<minCode||i>maxCode||decode.has(i))stop('mapping');
    if(u===null){decode.set(i,null);return;}
    const ch=String.fromCharCode(u); decode.set(i,ch);
    if(encode.has(ch))ambig.add(ch);else encode.set(ch,i);
  };
  for(const [,c,kind,body] of s.matchAll(/(\d+)\s+begin(bfchar|bfrange)\s*([^]*?)end\2/g)){
    const fields=body.trim().match(/<[^>]*>|\[|\]|[^\s]+/g)??[];
    const h=x=>/^<[\da-f]+>$/i.test(x??'')?parseInt(x.slice(1,-1),16):NaN;
    const src=x=>x?.length===2*n+2?h(x):NaN;
    let j=0;
    for(let x=0;x<Number(c);x++){
      const a=src(fields[j++]),z=kind==='bfchar'?a:src(fields[j++]);
      if(!Number.isInteger(a)||!Number.isInteger(z)||z<a||z-a>4096||decode.size>8192)return null;
      if(fields[j]==='['){
        if(kind==='bfchar')return null; j++;
        for(let k=a;k<=z;k++){const t=fields[j++],u=h(t);if(!Number.isInteger(u))return null;add(k,t.length===6?u:null);}
        if(fields[j++]!==']')return null;
      }else{
        const t=fields[j++],u=h(t);if(!Number.isInteger(u))return null;
        for(let k=a;k<=z;k++)add(k,t.length===6&&u+k-a<=0xffff?u+k-a:null);
      }
    }
    if(j!==fields.length)return null;
  }
  for(const c of ambig)encode.delete(c);
  return decode.size?{decode,encode,n,font}:null;
}
function width(mapping,glyphs){
  const {font,n}=mapping;
  if(n===1){
    const first=font.get('FirstChar').asNumber(), a=font.get('Widths'), last=font.get('LastChar').asNumber();
    const values=glyphs.map(x=>x<first||x>last?null:a.get(x-first));
    if(values.some(x=>!x?.isNumber()))stop('width');
    return values.reduce((s,x)=>s+x.asNumber(),0);
  }
  const cid=font.get('DescendantFonts',0);
  const cidmap=cid.get('CIDToGIDMap');
  if(!cidmap.isNull()&&cidmap.asName()!=='Identity')stop('mapping');
  const w=cid.get('W'), fallback=cid.get('DW'), wm=new Map();
  for(let i=0;i<w.length;){
    const start=w.get(i++), next=w.get(i++), a=start.asNumber();
    if(!start.isInteger())stop('width');
    if(next.isArray()){for(let j=0;j<next.length;j++){const val=next.get(j);if(!val.isNumber())stop('width');wm.set(a+j,val.asNumber());}}
    else{const val=w.get(i++);if(!next.isInteger()||!val.isNumber()||next.asNumber()-a>8192||next.asNumber()<a)stop('width');for(let j=a;j<=next.asNumber();j++)wm.set(j,val.asNumber());}
  }
  return glyphs.reduce((s,x)=>s+(wm.get(x)??(fallback.isNumber()?fallback.asNumber():1000)),0);
}
const textOp=new Set(['Tj','TJ',"'",'"']);
const graphic=new Set('q Q cm w J j M d ri i gs m l c v y h re S s f F f* B B* b b* n W W* CS cs SC SCN sc scn G g RG rg K k sh Do MP DP BMC BDC EMC BX EX'.split(' '));
const textState=new Set('Tc Tw Tz TL Tf Tr Ts Td TD Tm T*'.split(' '));
export function targetRuns(doc,p){
  const o=doc.findPage(p), cont=o.get('Contents'), contents=cont.isArray()?Array.from({length:cont.length},(_,i)=>cont.get(i)):[cont];
  const fonts=o.getInheritable('Resources').get('Font'), xobjects=o.getInheritable('Resources').get('XObject');
  const maps=new Map(), runs=[];
  let font,stack=[],inside=false, renderMode=0, mixed=false, fontSize=null, textMatrix=null, fillColor=null;
  let group;
  function codesOf(t,m){
    const x=t.v, n=m.n, out=[];
    if(!x.length||x.length%n!==0)return null;
    for(let i=0;i<x.length;i+=n){const v=n===1?x.charCodeAt(i):x.charCodeAt(i)*256+x.charCodeAt(i+1);if(m.decode.get(v)==null)return null;out.push(v);}
    return out;
  }
  for(const obj of contents){
    if(!obj.isStream()||!obj.isIndirect())stop('structure');
    const s=view(consume(obj.readStream())); if(s.length>LIMITS.stream)stop('limit');
    const ts=tokens(s);let args=[], nesting=[];
    for(const t of ts){
      if(t.type==='del'){
        if(t.v==='['||t.v==='<<')nesting.push(t.v);
        else if((t.v===']'&&nesting.pop()!=='[')||(t.v==='>>'&&nesting.pop()!=='<<')||(t.v!==']'&&t.v!=='>>'))stop('structure');
        args.push(t);continue;
      }
      if(t.type!=='op'||nesting.length){args.push(t);continue;}
      const op=t.v;
      if(op==='BI'||op==='ID'||op==='EI')stop('complex');
      if(op==='BT'){if(inside)stop('structure'); inside=true;group={parts:[],simple:true,matrix:0};}
      else if(op==='ET'){
        if(!inside)stop('structure');inside=false;
        if(group.simple&&group.parts.length>1&&group.matrix===1&&group.parts.every(x=>x.font===group.parts[0].font)) {
          const codes=group.parts.flatMap(x=>x.codes);
          runs.push({p,obj,s,parts:group.parts,codes,text:codes.map(g=>group.parts[0].font.decode.get(g)).join(''),font:group.parts[0].font,mixed,kind:'split-Tj',fontSize,tm:textMatrix,color:fillColor});
        }
      }
      else if(op==='Tf'){
        if(args.length!==2||args[0].type!=='name'||args[1].type!=='number')stop('structure');
        const key=args[0].v;fontSize=+args[1].v;if(!maps.has(key))maps.set(key,cmap(fonts.get(key)));
        font=maps.get(key);
      } else if(op==='q')stack.push([font,renderMode]);
      else if(op==='Q'){if(!stack.length)stop('structure');[font,renderMode]=stack.pop();}
      else if(op==='Tr'){if(args.length!==1||args[0].type!=='number')stop('structure');renderMode=+args[0].v;}
      else if(op==='Do'){
        // Images and Form XObjects (logos, stamps, signature pictures) are
        // ordinary page content; they do not block a text replacement.
        if(args.length!==1||args[0].type!=='name'||!['Image','Form'].includes(xobjects.get(args[0].v,'Subtype').asName()))stop('complex');mixed=true;
      }
      // Marked content (layers /OC, /ActualText, /Artifact, structure tags)
      // is ordinary too; the geometry path verifies the result regardless.
      if(op==='Tm'&&args.length===6&&args.every(a=>a.type==='number'))textMatrix={values:args.map(a=>+a.v),start:args[0].start,end:t.end};
      if((op==='rg'||op==='g'||op==='k')&&args.every(a=>a.type==='number'))fillColor={op,values:args.map(a=>+a.v)};
      if(textOp.has(op)){
        if(!inside)stop('structure');
        if(font&&op==='Tj'&&args.length===1&&args[0].type==='string'&&renderMode===0){
          const t=args[0], codes=codesOf(t,font);
          if(codes){const part={t,codes,font};runs.push({p,obj,s,parts:[part],codes,text:codes.map(x=>font.decode.get(x)).join(''),font,mixed,kind:'Tj',fontSize,tm:textMatrix,color:fillColor}); group.parts.push(part);}
          else group.simple=false;
        }else if(font&&op==='TJ'&&renderMode===0&&args.length>2&&args[0].v==='['&&args.at(-1).v===']'){
          group.simple=false;
          const arr=args.slice(1,-1);
          if(arr.every(a=>a.type==='string'&&a.v.length>0||a.type==='number'&&Math.abs(+a.v)<=100)){
            const parts=arr.filter(a=>a.type==='string').map(t=>({t,codes:codesOf(t,font),font}));
            if(parts.length&&parts.every(x=>x.codes)){
              const codes=parts.flatMap(x=>x.codes);
              runs.push({p,obj,s,parts,codes,text:codes.map(x=>font.decode.get(x)).join(''),font,mixed,kind:'TJ',fontSize,tm:textMatrix,color:fillColor});
            }
          }
        } else group.simple=false;
      }else if(!graphic.has(op)&&!textState.has(op)&&op!=='BT'&&op!=='ET')stop('structure');
      if(inside&&op==='Tm') {
        if(group.parts.length||args.length!==6||args.some(a=>a.type!=='number')||+args[0].v!==1||+args[1].v!==0||+args[2].v!==0||Math.abs(+args[3].v)!==1)group.simple=false;
        group.matrix++;
      }
      if(inside&&op==='Td'&&(args.length!==2||args.some(a=>a.type!=='number')||+args[1].v!==0||+args[0].v<0))group.simple=false;
      if(inside&&op!=='BT'&&!['Tm','Td','Tf','BMC','EMC','Tj'].includes(op))group.simple=false;
      args=[];
    }
    if(inside||nesting.length||args.length)stop('structure');
  }
  // Contents arrays share graphics state across members. Keep the stack
  // across the sequence, but do not allow text blocks or operands to cross.
  if(stack.length)stop('structure');
  return runs;
}
function snapshots(doc,n,indices=Array.from({length:n},(_,i)=>i)){
  return indices.map(i=>{
    const p=doc.loadPage(i), b=p.getBounds(), chars=[], images=[], lines=[];let line;
    try{
      if(Math.ceil(b[2]-b[0])*Math.ceil(b[3]-b[1])>LIMITS.pixels)stop('limit');
      const st=p.toStructuredText('preserve-images');
      try{
        st.walk({onImageBlock(box){images.push(box);},beginLine(_b,w,dir){line={w,dir,chars:[]};lines.push(line);},onChar(c,origin,font,size,q,color){const fontName=font?.getName?.()??'';const g={c,origin,size,fontName,bold:!!font?.isBold?.()||/bold|black|heavy/i.test(fontName),serif:/serif|times|david|frank|garamond|georgia|book/i.test(fontName)&&!/sans/i.test(fontName),color:Array.isArray(color)&&color.length>=3?color.slice(0,3):[0,0,0],box:[Math.min(q[0],q[2],q[4],q[6]),Math.min(q[1],q[3],q[5],q[7]),Math.max(q[0],q[2],q[4],q[6]),Math.max(q[1],q[3],q[5],q[7])]};chars.push(g);line.chars.push(g);}});
        return {text:st.asText(),b,chars,images,lines};
      }finally{st.destroy();}
    }finally{p.destroy();}
  });
}
const overlap=(a,b)=>a[0]<b[2]-0.05&&a[2]>b[0]+0.05&&a[1]<b[3]-0.05&&a[3]>b[1]+0.05;
function span(s,target){
  const candidates=[];
  for(const {dir,w,chars} of s.lines){
    // Use the physical sequence along the rendered baseline. Do not infer bidi
    // from MuPDF's mixed-run reading order; independently verify logical order.
    if(w!==0||!((Math.abs(Math.abs(dir[0])-1)<.001&&Math.abs(dir[1])<.001)||(Math.abs(dir[1]-1)<.001&&Math.abs(dir[0])<.001)))continue;
    const proj=x=>x.origin[0]*dir[0]+x.origin[1]*dir[1];
    const perp=x=>-x.origin[0]*dir[1]+x.origin[1]*dir[0];
    const seq=[...chars].sort((a,b)=>proj(a)-proj(b));
    for(let i=0;i<=seq.length-target.length;i++){
      const arr=seq.slice(i,i+target.length);
      if(arr.map(x=>x.c).join('')!==target)continue;
      const y=perp(arr[0]),sz=arr[0].size;
      if(arr.some((c,k)=>Math.abs(perp(c)-y)>.08||Math.abs(c.size-sz)>.01||(k>0&&proj(c)-proj(arr[k-1])<.01)))continue;
      const box=[Math.min(...arr.map(x=>x.box[0])),Math.min(...arr.map(x=>x.box[1])),Math.max(...arr.map(x=>x.box[2])),Math.max(...arr.map(x=>x.box[3]))];
      // Glyph boxes are advance boxes: they routinely overlap neighbouring
      // lines, logos and signature images in official documents. Overlap
      // never refuses; output verification checks nothing else moved.
      candidates.push({box,selected:new Set(arr)});
    }
  }
  if(candidates.length!==1)stop('logical-order');
  return candidates[0];
}
export function pixels(doc,i){
  const page=doc.loadPage(i);let pix;
  try {pix=page.toPixmap(pdf.Matrix.identity,pdf.ColorSpace.DeviceRGB,false,false); return {x:pix.getX(),y:pix.getY(),w:pix.getWidth(),h:pix.getHeight(),p:Uint8Array.from(pix.getPixels())};}
  finally{pix?.destroy();page.destroy();}
}
export function verifyPixels(source,output,n,hit,box){
  let changed=0;
  // Rendering every page twice dominated edit time on large documents
  // (100 pages: ~0.7s). Other pages are already proven unchanged by
  // bounds + logical text; pixel-verify the edited page, and every
  // page only on small documents.
  const indices=n<=12?Array.from({length:n},(_,i)=>i):[hit];
  for(const i of indices){
    const a=pixels(source,i),b=pixels(output,i);
    if(!eq([a.x,a.y,a.w,a.h,a.p.length],[b.x,b.y,b.w,b.h,b.p.length])) stop('render');
    for(let j=0;j<a.p.length;j+=3){
      if(a.p[j]===b.p[j]&&a.p[j+1]===b.p[j+1]&&a.p[j+2]===b.p[j+2])continue;
      const k=j/3, x=k%a.w+a.x,y=Math.floor(k/a.w)+a.y;
      if(i!==hit||x<Math.floor(box[0])-1||x>Math.ceil(box[2])+1||y<Math.floor(box[1])-1||y>Math.ceil(box[3])+1)stop('outside-change');
      changed++;
    }
  }
  if(!changed)stop('render');return changed;
}
export function locateFullLine(input,pageIndex,exact){
 let d;
 try{
  if(!SAFE.test(exact))return null;
  d=new pdf.PDFDocument(input);const n=gate(d);
  if(!Number.isInteger(pageIndex)||pageIndex<0||pageIndex>=n)return null;
  const text=visual(exact), matches=targetRuns(d,pageIndex).filter(r=>r.text===text);
  if(matches.length!==1)return null;
  return span(snapshots(d,n,[pageIndex])[0],text).box;
 }catch{return null;}finally{d?.destroy();}
}
// No preview bytes leave this function if the rewrite cannot be verified.
export async function replaceLine(input, old, replacement, readLogicalPages, onlyPage=null){
  let src,d,out;
  try{
    if(!(input instanceof Uint8Array)||input.length>LIMITS.bytes)stop('limit');
    if(view(input.subarray(0,5))!=='%PDF-')stop('not-pdf');
    if(!SAFE.test(old)||!SAFE.test(replacement)||old.trim()!==old||replacement.trim()!==replacement||norm(old)===norm(replacement))stop('request');
    src=new pdf.PDFDocument(input); const n=gate(src);
    const oldNorm=norm(old), newNorm=norm(replacement), baseline=snapshots(src,n);
    if(typeof readLogicalPages!=='function')stop('output');
    const logical=await readLogicalPages(input);
    if(logical.length!==n)stop('output');
    if(onlyPage!==null&&(!Number.isInteger(onlyPage)||onlyPage<0||onlyPage>=n))stop('page-plan');
    const all=logical.reduce((count,s,i)=>count+(onlyPage===null||onlyPage===i?occurs(norm(s),oldNorm):0),0);
    if(all>1)stop('ambiguous');
    d=new pdf.PDFDocument(input);
    const oldVisual=visual(old), newVisual=visual(replacement), matches=[];
    for(let i=0;i<n;i++){
      if(onlyPage!==null&&i!==onlyPage)continue;
      for(const r of targetRuns(d,i))if(r.text===oldVisual&&r.kind==='Tj'&&r.parts.length===1)matches.push(r);
    }
    if(matches.length>1)stop('ambiguous');
    if(!matches.length)stop(all?'unisolated':'not-found');
    const r=matches[0];
    if(all!==1||!norm(logical[r.p]).includes(oldNorm))stop('logical-order');
    const origSpan=span(baseline[r.p],oldVisual), {box}=origSpan;
    const glyphs=[...newVisual].map(c=>r.font.encode.get(c));
    if(glyphs.some(x=>x===undefined||x===0))stop('missing-glyph');
    // Same original font, size, weight and colour. A different length is
    // allowed: the anchored edge (right for Hebrew, left otherwise) stays
    // exactly where it was by shifting the text matrix origin.
    const oldW=width(r.font,r.codes), newW=width(r.font,glyphs);
    const rtl=/[\u05d0-\u05ea]/.test(old);
    let shift=0;
    if(Math.abs(oldW-newW)>0.001){
      if(!r.tm||!r.fontSize||Math.abs(r.tm.values[0])!==1||r.tm.values[1]!==0||r.tm.values[2]!==0||Math.abs(r.tm.values[3])!==1)stop('width');
      shift=rtl?(oldW-newW)/1000*r.fontSize:0;
      const pageBox=baseline[r.p].b;
      const newBox=[box[0]+shift-(rtl?0:0),box[1],box[2]+shift+(rtl?0:(newW-oldW)/1000*r.fontSize),box[3]];
      if(newBox[0]<pageBox[0]+1||newBox[2]>pageBox[2]-1)stop('width');
      // Never grow over a neighbour (the ID number after a longer name):
      // hand wider replacements to the geometry path, which rewrites the
      // whole line with the rest shifted and proper spaces.
      if(newW>oldW+0.5){
        const baseY=[...origSpan.selected][0].origin[1];
        const neighbour=baseline[r.p].chars.some(c=>!origSpan.selected.has(c)&&c.c.trim()
          &&Math.abs(c.origin[1]-baseY)<=Math.max(2,r.fontSize*.6)
          &&c.box[0]<newBox[2]-.5&&c.box[2]>newBox[0]+.5);
        if(neighbour)stop('width');
      }
    }
    // Keep all explicit origins and existing tight spacing. Each input glyph in
    // a segmented line is replaced only with an equal-advance glyph in its slot.
    let offset=0, end=0, stream='';
    if(shift&&r.tm&&r.tm.start<r.parts[0].t.start){
      const v=[...r.tm.values]; v[4]+=shift;
      stream=r.s.slice(0,r.tm.start)+v.map(x=>Number(x.toFixed(4))).join(' ')+' Tm';
      end=r.tm.end;
    }
    for(const part of r.parts){
      const patch=r.kind==='Tj'?glyphs:glyphs.slice(offset,offset+part.codes.length);
      if(!eq(patch,part.codes))stream+=r.s.slice(end,part.t.start)+'<'+patch.map(x=>hex(x,r.font.n*2)).join('')+'>';
      else stream+=r.s.slice(end,part.t.end);
      offset+=part.codes.length;end=part.t.end;
    }
    stream+=r.s.slice(end);
    r.obj.writeStream(raw(stream));
    const output=consume(d.saveToBuffer({incremental:'no',garbage:2,compress:'yes'}));
    out=new pdf.PDFDocument(output);
    if(gate(out)!==n)stop('output');
    const after=snapshots(out,n), finalLogical=await readLogicalPages(output);
    if(finalLogical.length!==n)stop('output');
    for(let i=0;i<n;i++){
      if(!eq(after[i].b,baseline[i].b))stop('output');
      const expected=i===r.p?norm(logical[i]).replace(oldNorm,newNorm):norm(logical[i]);
      if(norm(finalLogical[i])!==expected||i===r.p&&norm(finalLogical[i]).includes(oldNorm)){console.log('DEBUG logical',JSON.stringify(finalLogical[i]),'expected',expected);stop('logical-order');}
    }
    const newSpan=span(after[r.p],newVisual);
    const anchorOld=rtl?box[2]:box[0], anchorNew=rtl?newSpan.box[2]:newSpan.box[0];
    if(Math.abs(anchorNew-anchorOld)>.6||Math.abs(newSpan.box[1]-box[1])>.6||Math.abs(newSpan.box[3]-box[3])>.6)stop('layout');
    const unionBox=[Math.min(box[0],newSpan.box[0]),Math.min(box[1],newSpan.box[1]),Math.max(box[2],newSpan.box[2]),Math.max(box[3],newSpan.box[3])];
    const others=(page,target)=>JSON.stringify(page.chars.filter(c=>!target.has(c)));
    if(others(baseline[r.p],origSpan.selected)!==others(after[r.p],newSpan.selected))stop('outside-change');
    // Reparse the emitted stream. The original command is replaced, not painted over.
    const written=targetRuns(out,r.p);
    if(written.some(x=>x.text===oldVisual)||!written.some(x=>x.text===newVisual))stop('output');
    const changedPixels=verifyPixels(src,out,n,r.p,unionBox);
    return {ok:true,output,pages:n,page:r.p,box:newSpan.box,oldBox:box,changedPixels,kind:r.kind,font:r.font.font.get('BaseFont').asName(),fontSize:r.fontSize,old,new:replacement};
  }catch(e){return {ok:false,reason:e instanceof Refusal?e.message:'unreadable'};}
  finally{out?.destroy();d?.destroy();src?.destroy();}
}
export function render(bytes,index,scale=1.25){
  const d=new pdf.PDFDocument(bytes);let page,pix;
  try{gate(d);page=d.loadPage(index); const b=page.getBounds(); if(Math.ceil(b[2]-b[0])*Math.ceil(b[3]-b[1])>LIMITS.pixels)stop('limit'); pix=page.toPixmap(pdf.Matrix.scale(scale,scale),pdf.ColorSpace.DeviceRGB,false,false); return Uint8Array.from(pix.asPNG());}
  finally{pix?.destroy();page?.destroy();d.destroy();}
}

// ---- Date / time recognition ----
// A date is one editable unit, not three words. Clicking any part of it
// (day, month, year, separator, month name) selects the whole date.
// Detection runs on the logical-order line (recovered from the physical
// glyph sequence with the bidi algorithm) and on the physical string, so
// fragmented digits and reversed visual segments in Hebrew PDFs are found.
const GREG_MONTHS='ינואר|פברואר|מרץ|מארס|אפריל|מאי|יוני|יולי|אוגוסט|ספטמבר|אוקטובר|נובמבר|דצמבר';
const HEB_MONTHS='תשרי|חשוון|מרחשוון|כסלו|טבת|שבט|אדר(?:\\s*[אב][׳\u05f3\']?)?|ניסן|אייר|סיון|תמוז|אב|אלול';
const ENG_MONTHS='January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec';
const HEB_YEAR='(?:ה[׳\u05f3\']\\s*)?ת[א-ת]{2,3}[״"\u05f4][א-ת]';
const HEB_DAY='[א-ת]{1,2}[״"\u05f4][א-ת]|[א-ת][׳\u05f3\']|[א-ת]{1,2}';
// Digit groups may be fragmented glyph-by-glyph with gaps that became
// spaces ("0 6 / 1 0 / 2 0 2 6"), so allow one optional space between digits.
const D2='\\d(?:\\s?\\d)?', D4='\\d(?:\\s?\\d){3}';
const digitsOf=s=>s.replace(/\D/g,'');
const validDM=(d,m)=>{const dd=+digitsOf(d),mm=+digitsOf(m);return dd>=1&&dd<=31&&mm>=1&&mm<=12;};
const DATE_PATTERNS=[
  // ISO 2026-10-06 (also with . or /)
  {kind:'date',re:new RegExp(`(?<!\\d)(${D4})\\s*[-/.]\\s*(${D2})\\s*[-/.]\\s*(${D2})(?!\\d)`,'gu'),
   ok:m=>validDM(m[3],m[2])},
  // 06/10/2026, 6.10.26, 06-10-2026, spaces around separators allowed
  {kind:'date',re:new RegExp(`(?<!\\d)(${D2})\\s*[/.\\-]\\s*(${D2})\\s*[/.\\-]\\s*(${D4}|${D2})(?!\\d)`,'gu'),
   ok:m=>validDM(m[1],m[2])},
  // 6 באוקטובר 2026 / 6 אוקטובר, 2026 / ב־6 באוקטובר תשפ״ז
  {kind:'date',re:new RegExp(`(?<![\\p{L}\\d])(?:ב[-־]?\\s*)?(${D2})\\s+(?:ב[-־]?)?(?:${GREG_MONTHS})(?:\\s*,?\\s*(?:${D4}|${HEB_YEAR}))?(?![\\p{L}\\d])`,'gu'),
   ok:m=>{const d=+digitsOf(m[1]);return d>=1&&d<=31;}},
  // October 6, 2026
  {kind:'date',re:new RegExp(`(?<![\\p{L}\\d])(?:${ENG_MONTHS})\\.?\\s+(${D2})(?:st|nd|rd|th)?(?:\\s*,?\\s*${D4})?(?![\\p{L}\\d])`,'giu'),
   ok:m=>{const d=+digitsOf(m[1]);return d>=1&&d<=31;}},
  // כ״ה תשרי תשפ״ז / כה בתשרי תשפז / יום שני כ״ה תשרי
  {kind:'date',re:new RegExp(`(?<![\\p{L}\\d])(?:${HEB_DAY})\\s+(?:ב[-־]?)?(?:${HEB_MONTHS})(?:\\s+(?:${HEB_YEAR}|ת[א-ת]{3,4}|${D4}))?(?![\\p{L}\\d])`,'gu'),
   ok:()=>true},
  // אוקטובר 2026 (month + year)
  {kind:'date',re:new RegExp(`(?<![\\p{L}\\d])(?:ב[-־]?)?(?:${GREG_MONTHS})\\s+${D4}(?!\\d)`,'gu'),ok:()=>true},
  // תשרי תשפ״ז (Hebrew month + year)
  {kind:'date',re:new RegExp(`(?<![\\p{L}\\d])(?:ב[-־]?)?(?:${HEB_MONTHS})\\s+(?:${HEB_YEAR}|ת[א-ת]{3,4})(?![\\p{L}\\d])`,'gu'),ok:()=>true},
  // Year range 2026-2027 / 2026–27 (after full dates, longest wins)
  {kind:'date',re:new RegExp(`(?<!\\d)(${D4})\\s*[-–—]\\s*(${D4}|${D2})(?!\\d)`,'gu'),
   ok:m=>{const a=+digitsOf(m[1]),b=digitsOf(m[2]);const bb=b.length===2?Math.floor(a/100)*100+ +b:+b;
     return a>=1900&&a<=2200&&bb>=a&&bb-a<=30;}},
  // Standalone Hebrew year תשפ״ז
  {kind:'date',re:new RegExp(`(?<![\\p{L}\\d])${HEB_YEAR}(?![\\p{L}\\d])`,'gu'),ok:()=>true},
  // Time 18:30 / 18:30:45, optional לפנה״צ / אחה״צ
  {kind:'time',re:new RegExp(`(?<!\\d)(${D2})\\s*:\\s*(\\d\\s?\\d)(?:\\s*:\\s*(\\d\\s?\\d))?(?:\\s*(?:לפנה[״"\u05f4]צ|אחה[״"\u05f4]צ|בבוקר|בערב|AM|PM))?(?!\\d)`,'giu'),
   ok:m=>{const h=+digitsOf(m[1]),mi=+digitsOf(m[2]),s=m[3]?+digitsOf(m[3]):0;
     return h<=24&&mi<=59&&s<=59&&(h<24||mi===0);}},
  // Day/month without year 06/10 (only with slash, to spare decimals)
  {kind:'date',re:new RegExp(`(?<!\\d)(${D2})\\s*/\\s*(${D2})(?!\\d)`,'gu'),
   ok:m=>validDM(m[1],m[2])},
];
export function dateSpansIn(text){
  if(typeof text!=='string'||!text)return [];
  const found=[];
  for(const {kind,re,ok} of DATE_PATTERNS){
    re.lastIndex=0;
    for(const m of text.matchAll(re)){
      if(!ok(m))continue;
      const start=m.index,end=start+m[0].length;
      if(end-start<3)continue;
      found.push({start,end,text:m[0],kind});
    }
  }
  // Longest span wins; drop anything overlapping an accepted span.
  found.sort((a,b)=>(b.end-b.start)-(a.end-a.start)||a.start-b.start);
  const kept=[];
  for(const f of found)if(!kept.some(k=>f.start<k.end&&f.end>k.start))kept.push(f);
  return kept.sort((a,b)=>a.start-b.start);
}

// Click-to-edit: locate the word (or whole date/time) under a point (PDF
// points, top-left origin as rendered). Returns the physical glyphs plus
// the logical-order word and line recovered with the bidi algorithm, so
// the caller never has to guess or refuse a readable click.
function mergedLines(s){
  // MuPDF splits one visual line into several structured lines when the
  // text is fragmented over runs/fonts. Merge by baseline so a clicked
  // word is the whole word, not one fragment of it.
  const groups=[];
  for(const {dir,w,chars} of s.lines){
    // Real Hebrew form generators emit RTL lines with direction (-1,0),
    // vertical writing-mode flags, or slightly off-axis matrices;
    // skipping them made every word unclickable at any zoom (2026-12-29).
    // Accept anything roughly horizontal; grouping is by baseline anyway.
    if(!chars.length||!(Math.abs(dir[0])>.9&&Math.abs(dir[1])<.1||dir[0]===0&&dir[1]===0))continue;
    const base=chars[0].origin[1];
    // Fragmented runs of one line can sit a few points off the shared
    // baseline in dense forms; tolerate by font size, still far below
    // any real row spacing so neighbouring rows never merge.
    const tol=Math.min(4,Math.max(2,(chars[0].size||10)*.4));
    let g=groups.find(g=>Math.abs(g.baseline-base)<=tol);
    if(!g){g={baseline:base,chars:[]};groups.push(g);}
    g.chars.push(...chars);
  }
  return groups.map(g=>{
    const seq=[...g.chars].sort((a,b)=>a.origin[0]-b.origin[0]);
    const size=seq.reduce((m,c)=>Math.max(m,c.size),0);
    // Insert a space where a wide gap separates words but no space glyph
    // was emitted (common between label and value in official forms).
    let text='';
    seq.forEach((c,i)=>{
      if(i&&c.c!==' '&&seq[i-1].c!==' '&&c.box[0]-seq[i-1].box[2]>size*.35)text+=' ';
      text+=c.c;
    });
    return {seq,text:text.trim(),size,baseline:g.baseline,
      box:[Math.min(...seq.map(c=>c.box[0])),Math.min(...seq.map(c=>c.box[1])),
           Math.max(...seq.map(c=>c.box[2])),Math.max(...seq.map(c=>c.box[3]))]};
  }).sort((a,b)=>a.baseline-b.baseline);
}
// Candidates of one merged line: every word and every date/time unit,
// with glyph geometry and logical-order text.
function lineCandidates(line){
  const {seq,box,size}=line;
  let phys='';const glyphAt=[];
  seq.forEach((c,i)=>{
    if(i&&c.c!==' '&&seq[i-1].c!==' '&&c.box[0]-seq[i-1].box[2]>size*.35){phys+=' ';glyphAt.push(null);}
    phys+=c.c;glyphAt.push(c);
  });
  const rtlLine=/[\u05d0-\u05ea]/.test(phys);
  const levels=bidi.getEmbeddingLevels(phys,rtlLine?'rtl':'ltr');
  const order=bidi.getReorderedIndices(phys,levels); // logical pos -> phys index
  const logical=order.map(i=>phys[i]).join('');
  const collapse=t=>t.replace(/\s+/gu,' ').trim();
  const spanBox=glyphs=>[Math.min(...glyphs.map(c=>c.box[0])),Math.min(...glyphs.map(c=>c.box[1])),
                          Math.max(...glyphs.map(c=>c.box[2])),Math.max(...glyphs.map(c=>c.box[3]))];
  const build=(glyphs,date)=>{
    const hit=[...glyphs].sort((a,b)=>a.origin[0]-b.origin[0]);
    const hitSet=new Set(hit);
    const logicalPositions=order.map((pi,lp)=>glyphAt[pi]&&hitSet.has(glyphAt[pi])?lp:-1).filter(lp=>lp>=0);
    const logicalWord=date?date.text
      :logicalPositions.length?collapse(logical.slice(Math.min(...logicalPositions),Math.max(...logicalPositions)+1))
      :collapse(hit.map(c=>c.c).join(''));
    const majority=key=>hit.filter(c=>c[key]).length*2>=hit.length;
    return {word:hit.map(c=>c.c).join(''),box:spanBox(hit),size:hit[0].size,
            bold:majority('bold'),serif:majority('serif'),italic:/italic|oblique/i.test(hit.find(c=>c.c.trim())?.fontName??''),
            fontName:hit.find(c=>c.c.trim())?.fontName??'',color:hit[0].color,
            line:line.text,lineBox:box,baseline:hit[0].origin[1],
            logicalWord,logicalLine:collapse(logical),rtlLine,
            isDate:!!date,dateKind:date?.kind??null};
  };
  const candidates=[];
  const dateSpans=[];
  for(const span of dateSpansIn(logical)){
    const glyphs=[...new Set(order.slice(span.start,span.end).map(i=>glyphAt[i]).filter(Boolean))];
    if(glyphs.length)dateSpans.push({glyphs,text:collapse(span.text),kind:span.kind});
  }
  for(const span of dateSpansIn(phys)){
    const glyphs=[...new Set(glyphAt.slice(span.start,span.end).filter(Boolean))];
    if(!glyphs.length)continue;
    const key=glyphs.map(c=>seq.indexOf(c)).sort((a,b)=>a-b).join(',');
    if(dateSpans.some(d=>d.glyphs.map(c=>seq.indexOf(c)).sort((a,b)=>a-b).join(',')===key))continue;
    dateSpans.push({glyphs,text:collapse(span.text),kind:span.kind});
  }
  for(const d of dateSpans)candidates.push(build(d.glyphs,d));
  const words=[];let cur=[];
  for(const c of seq){
    if(c.c===' '||c.c==='\t'){if(cur.length)words.push(cur);cur=[];continue;}
    if(cur.length&&c.box[0]-cur.at(-1).box[2]>size*.35){words.push(cur);cur=[];}
    cur.push(c);
  }
  if(cur.length)words.push(cur);
  for(const wd of words){
    if(!wd.some(c=>c.c.trim()))continue;
    candidates.push(build(wd,null));
  }
  return candidates;
}
function pageCandidates(input,pageIndex){
  let d;
  try{
    d=new pdf.PDFDocument(input);const n=gate(d);
    if(!Number.isInteger(pageIndex)||pageIndex<0||pageIndex>=n)return [];
    const s=snapshots(d,n,[pageIndex])[0];
    return mergedLines(s).flatMap(lineCandidates);
  }catch{return [];}finally{d?.destroy();}
}
// Generous click tolerance, scaled by font size (Yoni 2026-12-29: a click
// near a small word in a dense table — cell padding, between rows, a few
// points off the glyphs, at any zoom — must pick the nearest word, never
// refuse). Score 0 = inside the box; <=1 = near enough. A far click in
// empty space still finds nothing instead of inventing a word.
export function wordDistance(box,size,x,y){
  const dx=Math.max(box[0]-x,0,x-box[2]),dy=Math.max(box[1]-y,0,y-box[3]);
  const xTol=Math.max(44,(size||10)*5),yTol=Math.max(16,(size||10)*1.8);
  return Math.hypot(dx/xTol,dy/yTol);
}
export function wordAt(input,pageIndex,x,y){
  if(![x,y].every(Number.isFinite))return null;
  let best=null;
  for(const cand of pageCandidates(input,pageIndex)){
    // Dates win over their own digit fragments at the same distance.
    const score=wordDistance(cand.box,cand.size,x,y)*(cand.isDate?.8:1);
    if(score<=1&&(!best||score<best.score))best={cand,score};
  }
  return best?.cand??null;
}
// Word boxes of a page for hover/touch highlight before the click.
// Words inside a date unit are replaced by the whole date box.
export function pageWords(input,pageIndex){
  const all=pageCandidates(input,pageIndex);
  const dates=all.filter(c=>c.isDate);
  return all.filter(c=>c.isDate||!dates.some(d=>
    c.box[0]>=d.box[0]-1&&c.box[2]<=d.box[2]+1&&c.box[1]>=d.box[1]-2&&c.box[3]<=d.box[3]+2))
    .map(({box,size,logicalWord,isDate})=>({box,size,logicalWord,isDate}))
    .slice(0,4000);
}
export function pageLines(input,pageIndex){
  let d;
  try{
    d=new pdf.PDFDocument(input);const n=gate(d);
    if(!Number.isInteger(pageIndex)||pageIndex<0||pageIndex>=n)return [];
    const s=snapshots(d,n,[pageIndex])[0];
    // Return logical-order text: the physical glyph sequence of a Hebrew
    // line reads backwards, which is what the line list used to show.
    return mergedLines(s).filter(l=>l.text).map(l=>{
      const rtl=/[\u05d0-\u05ea]/.test(l.text);
      const logical=rtl?bidi.getReorderedString(l.text,bidi.getEmbeddingLevels(l.text,'rtl')):l.text;
      return {text:logical.replace(/\s+/gu,' ').trim(),box:l.box,size:l.size};
    }).slice(0,200);
  }catch{return [];}finally{d?.destroy();}
}

// Replacement with a user-chosen library font and/or size. The original run
// is removed from the content stream (never painted over) and the new text
// is drawn at the same baseline and anchored edge, in the original colour
// when it could be read. Only used when the user explicitly picks a font or
// size, or the original font has no glyph for the new text (with approval).
export async function replaceLineStyled(input,old,replacement,readLogicalPages,onlyPage,fontBytes,sizeOverride=null,fallbackBytes=null){
  let src,d,out,font,fallbackFont;
  try{
    if(!(input instanceof Uint8Array)||input.length>LIMITS.bytes||!(fontBytes instanceof Uint8Array))stop('limit');
    if(view(input.subarray(0,5))!=='%PDF-')stop('not-pdf');
    if(!SAFE.test(old)||!SAFE.test(replacement)||old.trim()!==old||replacement.trim()!==replacement||norm(old)===norm(replacement))stop('request');
    src=new pdf.PDFDocument(input);const n=gate(src);
    const oldNorm=norm(old),newNorm=norm(replacement),baseline=snapshots(src,n);
    const logical=await readLogicalPages(input);if(logical.length!==n)stop('output');
    const all=logical.reduce((c,s,i)=>c+(onlyPage===null||onlyPage===i?occurs(norm(s),oldNorm):0),0);
    if(all>1)stop('ambiguous');
    d=new pdf.PDFDocument(input);
    const oldVisual=visual(old),newVisual=visual(replacement),matches=[];
    for(let i=0;i<n;i++){if(onlyPage!==null&&i!==onlyPage)continue;
      for(const r of targetRuns(d,i))if(r.text===oldVisual&&r.kind==='Tj'&&r.parts.length===1)matches.push(r);}
    if(matches.length!==1)stop(matches.length?'ambiguous':all?'unisolated':'not-found');
    const r=matches[0];
    const origSpan=span(baseline[r.p],oldVisual),{box}=origSpan;
    const size=sizeOverride??r.fontSize;if(!size||size<6||size>72)stop('request');
    font=new pdf.Font('KavLibraryFont',fontBytes);
    if(fallbackBytes)fallbackFont=new pdf.Font('KavLatinFont',fallbackBytes);
    const segments=[];
    for(const c of newVisual){
      let f=font,g=font.encodeCharacter(c);
      if((g<=0||g>65535)&&fallbackFont){const fg=fallbackFont.encodeCharacter(c);if(fg>0&&fg<=65535){f=fallbackFont;g=fg;}}
      if(g<=0||g>65535)stop('missing-glyph');
      const last=segments.at(-1);
      if(last&&last.font===f)last.glyphs.push(g);else segments.push({font:f,glyphs:[g]});
    }
    const w=size*segments.reduce((s,seg)=>s+seg.glyphs.reduce((a,g)=>a+seg.font.advanceGlyph(g),0),0);
    const rtl=/[\u05d0-\u05ea]/.test(old);
    const left=rtl?box[2]-w:box[0];
    const baselineY=[...origSpan.selected][0].origin[1];
    const pageBox=baseline[r.p].b;
    if(left<pageBox[0]+1||left+w>pageBox[2]-1)stop('width');
    // Blank the original run in its own stream.
    const part=r.parts[0];
    r.obj.writeStream(raw(r.s.slice(0,part.t.start)+'<>'+r.s.slice(part.t.end)));
    // Append the new text as a fresh stream with the library font embedded.
    const page=d.findPage(r.p);
    const current=page.getInheritable('Resources'),host=d.newDictionary(),child=d.newDictionary();
    if(current.isDictionary())current.forEach((v,k)=>{if(k!=='Font')host.put(k,v);});
    const prior=current.get('Font');if(prior.isDictionary())prior.forEach((v,k)=>child.put(k,v));
    let seq=0;while(!child.get('KavFont'+seq).isNull())seq++;
    const tag='KavFont'+seq;child.put(tag,d.addFont(font));
    let fallbackTag=null;
    if(fallbackFont){fallbackTag='KavFont'+(++seq);child.put(fallbackTag,d.addFont(fallbackFont));}
    host.put('Font',child);page.put('Resources',host);
    const tone=r.color?r.color.values.map(v=>Number(v.toFixed(4))).join(' ')+' '+r.color.op:'0 0 0 rg';
    const contents=page.get('Contents'),array=d.newArray();
    array.push(d.addStream('q\n',d.newDictionary()));
    if(contents.isArray())contents.forEach(x=>array.push(x));else array.push(contents);
    const num=v=>Number(v.toFixed(4));
    let cursor=left-pageBox[0],draw='';
    for(const seg of segments){
      const enc=seg.glyphs.map(x=>x.toString(16).padStart(4,'0')).join('');
      draw+=`/${seg.font===font?tag:fallbackTag} ${num(size)} Tf 1 0 0 -1 ${num(cursor)} ${num(baselineY-pageBox[1])} Tm <${enc}> Tj `;
      cursor+=size*seg.glyphs.reduce((a,g)=>a+seg.font.advanceGlyph(g),0);
    }
    array.push(d.addStream(`\nQ\nq\n1 0 0 -1 0 ${num(pageBox[3]-pageBox[1])} cm\n${tone} BT ${draw}ET\nQ\n`,d.newDictionary()));
    page.put('Contents',array);
    const output=consume(d.saveToBuffer({incremental:'no',garbage:2,compress:'yes'}));
    out=new pdf.PDFDocument(output);if(gate(out)!==n)stop('output');
    const after=snapshots(out,n),finalLogical=await readLogicalPages(output);
    if(finalLogical.length!==n)stop('output');
    for(let i=0;i<n;i++){
      // The redrawn line is appended as a new stream, so extraction order
      // can differ; compare the exact character multiset instead.
      const expected=i===r.p?norm(logical[i]).replace(oldNorm,newNorm):norm(logical[i]);
      const sortChars=x=>[...x].sort().join('');
      if(sortChars(norm(finalLogical[i]))!==sortChars(expected)||i===r.p&&norm(finalLogical[i]).includes(oldNorm))stop('logical-order');
      if(i===r.p&&!norm(finalLogical[i]).includes(newNorm)&&![...newNorm].every(c=>norm(finalLogical[i]).includes(c)))stop('logical-order');
    }
    const newSpan=span(after[r.p],newVisual);
    const anchorOld=rtl?box[2]:box[0],anchorNew=rtl?newSpan.box[2]:newSpan.box[0];
    if(Math.abs(anchorNew-anchorOld)>1.5)stop('layout');
    const unionBox=[Math.min(box[0],newSpan.box[0])-1,Math.min(box[1],newSpan.box[1])-1,Math.max(box[2],newSpan.box[2])+1,Math.max(box[3],newSpan.box[3])+1];
    const changedPixels=verifyPixels(src,out,n,r.p,unionBox);
    return {ok:true,output,pages:n,page:r.p,box:newSpan.box,oldBox:box,changedPixels,kind:'styled',font:'library',fontSize:size,old,new:replacement};
  }catch(e){return {ok:false,reason:e instanceof Refusal?e.message:'unreadable'};}
  finally{font?.destroy();fallbackFont?.destroy();out?.destroy();d?.destroy();src?.destroy();}
}

// Locate a logical word/phrase on a page geometrically (for instruction
// edits whose exact-run path failed). Returns wordAt-shaped geometry or
// null when the match is not unique — never guesses.
export function locateWord(input,pageIndex,logicalText){
  let d;
  try{
    d=new pdf.PDFDocument(input);const n=gate(d);
    if(!Number.isInteger(pageIndex)||pageIndex<0||pageIndex>=n||!logicalText)return null;
    const s=snapshots(d,n,[pageIndex])[0];
    const target=visual(logicalText).replace(/\s+/gu,'');
    const hits=[];
    for(const line of mergedLines(s)){
      const words=[];let cur=[];
      for(const c of line.seq){
        if(c.c===' '||c.c==='\t'){if(cur.length)words.push(cur);cur=[];continue;}
        if(cur.length&&c.box[0]-cur.at(-1).box[2]>line.size*.35){words.push(cur);cur=[];}
        cur.push(c);
      }
      if(cur.length)words.push(cur);
      // Match one word, or a run of consecutive words for a phrase.
      for(let i=0;i<words.length;i++){
        let text='';
        for(let j=i;j<words.length;j++){
          text+=words[j].map(c=>c.c).join('');
          if(text===target){
            const hit=words.slice(i,j+1).flat();
            hits.push({word:hit.map(c=>c.c).join(''),
              box:[Math.min(...hit.map(c=>c.box[0])),Math.min(...hit.map(c=>c.box[1])),
                   Math.max(...hit.map(c=>c.box[2])),Math.max(...hit.map(c=>c.box[3]))],
              size:hit[0].size,baseline:hit[0].origin[1],
              bold:hit.filter(c=>c.bold).length*2>=hit.length,
              serif:hit.filter(c=>c.serif).length*2>=hit.length,
              fontName:hit.find(c=>c.c.trim())?.fontName??'',color:hit[0].color,
              line:line.text,lineBox:line.box});
            break;
          }
          if(text.length>=target.length)break;
        }
      }
    }
    return hits.length===1?hits[0]:null;
  }catch{return null;}finally{d?.destroy();}
}

// ---- Shared drawing helpers for geometry/flatten paths ----
// The replacement is ALWAYS drawn at the original size, weight and colour
// (unless the user explicitly picked a font/size). It is never shrunk to
// fit the old word's slot: when the new text is wider than the room
// between its neighbours, the whole line is rewritten at the same size
// with the rest of the line shifted (RTL: right edge fixed), overflowing
// toward the page edge and wrapping to a second line only if the whole
// page width is not enough.
const majorityOf=(glyphs,key)=>glyphs.length&&glyphs.filter(c=>c[key]).length*2>=glyphs.length;
function fontSetFrom(opts){
  // opts.fontSet: {sans,sansBold,serif,serifBold,latin,latinBold,
  // latinSerif,latinSerifBold} byte arrays (any may be missing).
  // opts.fontBytes/fallbackBytes: the replacement font (explicit pick or
  // closest regular); used for every variant not supplied.
  const set=opts.fontSet??{};
  const main=opts.fontBytes, latin=opts.fallbackBytes??opts.fontBytes;
  return {
    sans:set.sans??main, sansBold:set.sansBold??set.sans??main,
    serif:set.serif??set.sans??main, serifBold:set.serifBold??set.sansBold??set.serif??main,
    latin:set.latin??latin, latinBold:set.latinBold??set.latin??latin,
    latinSerif:set.latinSerif??set.latin??latin,
    latinSerifBold:set.latinSerifBold??set.latinBold??set.latinSerif??latin,
  };
}
class FontPool{
  constructor(opts){this.bytes=fontSetFrom(opts);this.fonts=new Map();this.explicit=!!opts.explicitFont;
    this.mainBytes=opts.fontBytes;this.latinBytes=opts.fallbackBytes??opts.fontBytes;}
  get(key){
    if(!this.fonts.has(key)){
      const bytes=this.bytes[key]??this.mainBytes;
      this.fonts.set(key,new pdf.Font('Kav'+key,bytes));
    }
    return this.fonts.get(key);
  }
  // Font for one character with the given weight/family. An explicit user
  // font pick wins for the replacement text itself. Neutral characters
  // (spaces, punctuation) stay with the surrounding script so a Hebrew
  // run is not split at every colon/space (that breaks extraction order).
  forChar(c,{bold=false,serif=false,replacement=false,hebrewHint=null}={}){
    const hebrew=hebrewHint??/[\u05d0-\u05ea]/.test(c);
    if(replacement&&this.explicit){
      if(!this.fonts.has('explicitMain'))this.fonts.set('explicitMain',new pdf.Font('KavExplicit',this.mainBytes));
      if(!this.fonts.has('explicitLatin'))this.fonts.set('explicitLatin',new pdf.Font('KavExplicitLatin',this.latinBytes));
      return hebrew?this.fonts.get('explicitMain'):this.fonts.get('explicitLatin');
    }
    const key=hebrew?(serif?(bold?'serifBold':'serif'):(bold?'sansBold':'sans'))
                    :(serif?(bold?'latinSerifBold':'latinSerif'):(bold?'latinBold':'latin'));
    return this.get(key);
  }
  destroy(){for(const f of this.fonts.values())f.destroy();this.fonts.clear();}
}
// Turn visual-order items [{text,size,bold,serif,color,replacement}] into
// measured draw runs [{font,glyphs,size,color,width,text}].
function measureItems(pool,items){
  const runs=[];
  for(const item of items){
    const chars=[...item.text];
    const script=chars.map(c=>/[\u05d0-\u05ea]/.test(c)?true:/[A-Za-z0-9]/.test(c)?false:null);
    for(let i=0;i<chars.length;i++){
      if(script[i]!==null)continue;
      let prev=null,next=null;
      for(let j=i-1;j>=0;j--)if(script[j]!==null){prev=script[j];break;}
      for(let j=i+1;j<chars.length;j++)if(script[j]!==null){next=script[j];break;}
      // Between scripts, neutrals belong to the following visual segment
      // (e.g. the colon in "987654321 :תוהז" is part of the Hebrew label).
      script[i]=(prev!==null&&next!==null&&prev!==next)?next:(prev??next??true);
    }
    chars.forEach((c,i)=>{
      const style={...item,hebrewHint:script[i]};
      let f=pool.forChar(c,style),g=f.encodeCharacter(c);
      if(g<=0||g>65535){f=pool.forChar(c,{...style,hebrewHint:!script[i]});g=f.encodeCharacter(c);}
      if(g<=0||g>65535){f=pool.forChar('?',style);g=f.encodeCharacter('?');}
      const last=runs.at(-1);
      if(last&&last.font===f&&last.size===item.size&&eq(last.color,item.color))last.glyphs.push(g),last.text+=c;
      else runs.push({font:f,glyphs:[g],size:item.size,color:item.color,text:c});
    });
  }
  for(const r of runs)r.width=r.size*r.glyphs.reduce((a,g)=>a+r.font.advanceGlyph(g),0);
  return runs;
}
// Build the visual items for a whole-line rewrite: neighbour glyphs keep
// their own size/weight/colour, the selected span becomes the new text at
// the original size/weight/colour. Spaces are inserted where the original
// had a word gap.
function lineItems(lineGlyphs,selected,newVisual,size,bold,serif,color){
  const chosen=new Set(selected);
  const seq=[...lineGlyphs].sort((a,b)=>a.origin[0]-b.origin[0]);
  const items=[];let inserted=false,prev=null;
  const gapSpace=(from,to)=>from&&to&&to.box[0]-from.box[2]>size*.35;
  for(const c of seq){
    if(chosen.has(c)){
      if(!inserted){
        // Empty newVisual is a deletion: insert nothing; the next
        // neighbour's gap adds back exactly one space, closing the hole.
        if(newVisual){
          if(gapSpace(prev,c)&&items.length)items.push({text:' ',size,bold,serif,color});
          items.push({text:newVisual,size,bold,serif,color,replacement:true});
        }
        inserted=true;
      }
      prev=c;continue;
    }
    if(gapSpace(prev,c)&&items.length&&!items.at(-1).text.endsWith(' ')){
      const gap=c.box[0]-prev.box[2];
      const spaces=gap>size*1.5?Math.min(40,Math.max(1,Math.round(gap/(size*.28)))):1;
      items.push({text:' '.repeat(spaces),size:c.size,bold:c.bold,serif:c.serif,color:c.color});
    }
    items.push({text:c.c,size:c.size,bold:c.bold,serif:c.serif,color:c.color});
    prev=c;
  }
  if(!inserted&&newVisual)items.push({text:newVisual,size,bold,serif,color,replacement:true});
  // Merge neighbours with identical style.
  const merged=[];
  for(const item of items){
    const last=merged.at(-1);
    if(last&&last.size===item.size&&last.bold===item.bold&&last.serif===item.serif&&eq(last.color,item.color)&&!!last.replacement===!!item.replacement)last.text+=item.text;
    else merged.push({...item});
  }
  return merged;
}
// Lay out measured runs anchored at the line's right edge (RTL) or left
// edge (LTR), same baseline. Overflow uses the full page width first;
// only then wrap word-wise to a second line below. Size never changes.
function layoutRuns(runs,{rtl,anchorRight,anchorLeft,baseline,pageBox,size}){
  const total=runs.reduce((a,r)=>a+r.width,0);
  const pageLeft=pageBox[0]+1,pageRight=pageBox[2]-1,pageW=pageRight-pageLeft;
  if(total<=pageW){
    let left=rtl?anchorRight-total:anchorLeft;
    left=Math.min(Math.max(left,pageLeft),pageRight-total);
    let x=left;
    return {placed:runs.map(r=>({...r,x,y:baseline,...(x+=r.width,{})})),
            box:[left,baseline-size,left+total,baseline+size*.3],wrapped:false};
  }
  // Wrap by words (visual order preserved within each line).
  const words=[];let cur=[];
  for(const r of runs){
    // Split run text on spaces, keeping the space with the preceding word.
    let rest=r.text;
    while(rest.length){
      const m=rest.match(/^[^ ]* ?/)[0];
      const part={...r,text:m,glyphs:r.glyphs.slice(0,[...m].length)};
      part.width=part.size*part.glyphs.reduce((a,g)=>a+part.font.advanceGlyph(g),0);
      cur.push(part);rest=rest.slice(m.length);
      if(m.endsWith(' ')){words.push(cur);cur=[];}
    }
  }
  if(cur.length)words.push(cur);
  const lines=[];let line=[],lineW=0;
  for(const word of words){
    const w=word.reduce((a,r)=>a+r.width,0);
    if(line.length&&lineW+w>pageW){lines.push(line);line=[];lineW=0;}
    line.push(...word);lineW+=w;
  }
  if(line.length)lines.push(line);
  const placed=[];let top=baseline;
  lines.forEach((lineRuns,i)=>{
    const w=lineRuns.reduce((a,r)=>a+r.width,0);
    let x=rtl?pageRight-w:pageLeft;
    const y=baseline+i*size*1.35;
    for(const r of lineRuns){placed.push({...r,x,y});x+=r.width;}
    top=y;
  });
  return {placed,box:[pageLeft,baseline-size,pageRight,top+size*.3],wrapped:true};
}
function drawRunsContent(placed,tagFor,pageBox){
  const num=v=>Number(v.toFixed(4));
  let draw='';
  // Emit right-to-left so extraction reads logically.
  for(const r of [...placed].sort((a,b)=>a.y-b.y||b.x-a.x)){
    const enc=r.glyphs.map(g=>g.toString(16).padStart(4,'0')).join('');
    const tone=r.color.map(v=>Number(v.toFixed(4))).join(' ')+' rg';
    draw+=`${tone} /${tagFor(r.font)} ${num(r.size)} Tf 1 0 0 -1 ${num(r.x-pageBox[0])} ${num(r.y-pageBox[1])} Tm <${enc}> Tj `;
  }
  return draw;
}

function planLineRewrite(pool,{selected,sameLine,newVisual,size,bold,serif,color,rtl,baseline,pageBox,origSize}){
  const chosen=new Set(selected);
  const lineAll=[...selected,...sameLine].sort((a,b)=>a.origin[0]-b.origin[0]);
  const selIdx=lineAll.map((c,i)=>chosen.has(c)?i:-1).filter(i=>i>=0);
  let lo=Math.min(...selIdx),hi=Math.max(...selIdx);
  const maxGap=Math.max(3*origSize,36);
  while(lo>0&&lineAll[lo].box[0]-lineAll[lo-1].box[2]<=maxGap)lo--;
  while(hi<lineAll.length-1&&lineAll[hi+1].box[0]-lineAll[hi].box[2]<=maxGap)hi++;
  for(let guard=0;guard<lineAll.length+1;guard++){
    const lineGlyphs=lineAll.slice(lo,hi+1);
    const items=lineItems(lineGlyphs,selected,newVisual,size,bold,serif,color);
    const runs=measureItems(pool,items);
    const layout=layoutRuns(runs,{rtl,
      anchorRight:Math.max(...lineGlyphs.map(c=>c.box[2])),
      anchorLeft:Math.min(...lineGlyphs.map(c=>c.box[0])),
      baseline,pageBox,size});
    if(layout.wrapped)return {lineGlyphs,items,runs,layout};
    const inLine=new Set(lineGlyphs);
    const overlapping=lineAll.map((c,i)=>({c,i})).filter(({c})=>!inLine.has(c)
      &&c.box[0]<layout.box[2]-.5&&c.box[2]>layout.box[0]+.5);
    if(!overlapping.length)return {lineGlyphs,items,runs,layout};
    lo=Math.min(lo,...overlapping.map(x=>x.i));
    hi=Math.max(hi,...overlapping.map(x=>x.i));
  }
  const lineGlyphs=lineAll;
  const items=lineItems(lineGlyphs,selected,newVisual,size,bold,serif,color);
  const runs=measureItems(pool,items);
  const layout=layoutRuns(runs,{rtl,
    anchorRight:Math.max(...lineGlyphs.map(c=>c.box[2])),
    anchorLeft:Math.min(...lineGlyphs.map(c=>c.box[0])),
    baseline,pageBox,size});
  return {lineGlyphs,items,runs,layout};
}

// Geometry replacement for fragmented lines: when the old text is split over
// several Tj/TJ runs, fonts or positions (the usual case in real official
// documents), replaceLine/replaceLineStyled refuse 'unisolated' because no
// single run holds it. This path does not care how the old text was emitted:
// it removes glyphs with a real MuPDF redaction (text removed from the
// content stream, images and line art untouched), then draws the new text
// at the SAME size, weight and colour as the original, same baseline and
// anchored edge. Never shrinks: a wider replacement rewrites the whole
// line at the same size with neighbours shifted (see layoutRuns).
export async function replaceAtGeometry(input,opts,readLogicalPages){
  let src,d,out,pageObj,pool;
  try{
    const {page,box,oldText=null,newText,fontBytes}=opts??{};
    if(!(input instanceof Uint8Array)||input.length>LIMITS.bytes||!(fontBytes instanceof Uint8Array))stop('limit');
    if(view(input.subarray(0,5))!=='%PDF-')stop('not-pdf');
    const deleting=opts.delete===true||newText==='';
    if(!deleting&&(!SAFE.test(newText??'')||newText.trim()!==newText))stop('request');
    if(deleting&&newText!=='')stop('request');
    if(oldText!==null&&(!SAFE.test(oldText)||oldText.trim()!==oldText||!deleting&&norm(oldText)===norm(newText)))stop('request');
    if(!Array.isArray(box)||box.length!==4||!box.every(Number.isFinite)||box[2]<=box[0]||box[3]<=box[1])stop('request');
    if(opts.color!==undefined&&(!Array.isArray(opts.color)||opts.color.length!==3||opts.color.some(v=>!Number.isFinite(v)||v<0||v>1)))stop('request');
    if(typeof readLogicalPages!=='function')stop('output');
    src=new pdf.PDFDocument(input);const n=gate(src);
    if(!Number.isInteger(page)||page<0||page>=n)stop('page-plan');
    const snap=snapshots(src,n,[page])[0],pageBox=snap.b;
    const baselineBounds=Array.from({length:n},(_,i)=>{const pp=src.loadPage(i);try{return pp.getBounds();}finally{pp.destroy();}});
    const clampBox=[Math.max(box[0],pageBox[0]),Math.max(box[1],pageBox[1]),
                    Math.min(box[2],pageBox[2]),Math.min(box[3],pageBox[3])];
    let selected=snap.chars.filter(c=>{
      const cx=(c.box[0]+c.box[2])/2,cy=(c.box[1]+c.box[3])/2;
      return cx>=clampBox[0]&&cx<=clampBox[2]&&cy>=clampBox[1]&&cy<=clampBox[3];
    });
    if(!selected.length)selected=snap.chars.filter(c=>overlap(c.box,clampBox));
    if(!selected.length)stop('not-found'); // scanned page: flatten fallback
    const median=a=>[...a].sort((x,y)=>x-y)[Math.floor(a.length/2)];
    const origSize=median(selected.map(c=>c.size));
    const rawSize=opts.sizeOverride??opts.size??origSize;
    let size=Number.isFinite(rawSize)?Math.min(72,Math.max(4,rawSize)):12;
    const rawBaseline=opts.baseline??median(selected.map(c=>c.origin[1]));
    const baseline=Number.isFinite(rawBaseline)
      ?Math.min(pageBox[3]-1,Math.max(pageBox[1]+1,rawBaseline)):pageBox[1]+size;
    const bold=majorityOf(selected,'bold'),serif=majorityOf(selected,'serif');
    const color=opts.color??selected.find(c=>c.c.trim())?.color??[0,0,0];
    const counts=s=>{const m=new Map();for(const c of norm(s))m.set(c,(m.get(c)??0)+1);return m;};
    const logical=await readLogicalPages(input);
    if(logical.length!==n)stop('output');
    const oldBox=[Math.min(...selected.map(c=>c.box[0])),Math.min(...selected.map(c=>c.box[1])),
                  Math.max(...selected.map(c=>c.box[2])),Math.max(...selected.map(c=>c.box[3]))];
    const rtl=typeof opts.rtl==='boolean'?opts.rtl:/[\u05d0-\u05ea]/.test(newText||oldText||'');
    const newVisual=visual(newText);
    pool=new FontPool(opts);
    const newRuns=measureItems(pool,[{text:newVisual,size,bold,serif,color,replacement:true}]);
    const newWidth=newRuns.reduce((a,r)=>a+r.width,0);
    // Room between neighbouring glyphs on this baseline.
    const chosen=new Set(selected);
    const sameLine=snap.chars.filter(c=>!chosen.has(c)&&Math.abs(c.origin[1]-baseline)<=Math.max(2,origSize*.6));
    const leftBound=Math.max(pageBox[0]+1,...sameLine.filter(c=>c.box[2]<=oldBox[0]+1).map(c=>c.box[2]+1));
    const rightBound=Math.min(pageBox[2]-1,...sameLine.filter(c=>c.box[0]>=oldBox[2]-1).map(c=>c.box[0]-1));
    const avail=rtl?oldBox[2]-leftBound:rightBound-oldBox[0];
    let redactGlyphs=selected,items,runs,layout,reflowed=false;
    if(!deleting&&newWidth<=avail&&avail-newWidth<=size*1.5){
      items=[{text:newVisual,size,bold,serif,color,replacement:true}];
      runs=newRuns;
      layout=layoutRuns(runs,{rtl,anchorRight:oldBox[2],anchorLeft:oldBox[0],baseline,pageBox,size});
    }else{
      // Wider than the slot: rewrite the whole line at the same size,
      // neighbours shifted. Line = contiguous glyphs on this baseline.
      reflowed=true;
      const plan=planLineRewrite(pool,{selected,sameLine,newVisual,size,bold,serif,color,rtl,baseline,pageBox,origSize});
      redactGlyphs=plan.lineGlyphs;items=plan.items;runs=plan.runs;layout=plan.layout;
    }
    const redactSet=new Set(redactGlyphs);
    const others=snap.chars.filter(c=>!redactSet.has(c));
    const removedCounts=counts(redactGlyphs.map(c=>c.c).join(''));
    const drawnText=runs.map(r=>r.text).join('');
    const redactRects=redactGlyphs.map(c=>{
      const w=c.box[2]-c.box[0];
      return [c.box[0]+w*.12,Math.max(c.box[1],c.origin[1]-c.size*.85),
              c.box[2]-w*.12,Math.min(c.box[3],c.origin[1]+c.size*.28)];
    }).filter(r=>r[2]>r[0]&&r[3]>r[1]);
    // Remove the old glyphs for real, then draw.
    d=new pdf.PDFDocument(input);
    pageObj=d.loadPage(page);
    for(const rect of redactRects){
      const annot=pageObj.createAnnotation('Redact');
      annot.setRect(rect);
    }
    pageObj.applyRedactions(false,pdf.PDFPage.REDACT_IMAGE_NONE,pdf.PDFPage.REDACT_LINE_ART_NONE,pdf.PDFPage.REDACT_TEXT_REMOVE);
    pageObj.destroy();pageObj=null;
    const pageDict=d.findPage(page);
    const current=pageDict.getInheritable('Resources'),host=d.newDictionary(),child=d.newDictionary();
    if(current.isDictionary())current.forEach((v,k)=>{if(k!=='Font')host.put(k,v);});
    const prior=current.get('Font');if(prior.isDictionary())prior.forEach((v,k)=>child.put(k,v));
    let seq=0;while(!child.get('KavFont'+seq).isNull())seq++;
    const tags=new Map();
    const tagFor=f=>{
      if(!tags.has(f)){const tag='KavFont'+(seq++);child.put(tag,d.addFont(f));tags.set(f,tag);}
      return tags.get(f);
    };
    const draw=drawRunsContent(layout.placed,tagFor,pageBox);
    host.put('Font',child);pageDict.put('Resources',host);
    const num=v=>Number(v.toFixed(4));
    const contents=pageDict.get('Contents'),array=d.newArray();
    array.push(d.addStream('q\n',d.newDictionary()));
    if(contents.isArray())contents.forEach(x=>array.push(x));else array.push(contents);
    array.push(d.addStream(`\nQ\nq\n1 0 0 -1 0 ${num(pageBox[3]-pageBox[1])} cm\nBT ${draw}ET\nQ\n`,d.newDictionary()));
    pageDict.put('Contents',array);
    const output=consume(d.saveToBuffer({incremental:'no',garbage:2,compress:'yes'}));
    out=new pdf.PDFDocument(output);
    if(gate(out)!==n)stop('output');
    const afterPage=snapshots(out,n,[page])[0];const finalLogical=await readLogicalPages(output);
    if(finalLogical.length!==n)stop('output');
    const newNorm=norm(newText);
    for(let i=0;i<n;i++){
      const pp=out.loadPage(i);let bb;try{bb=pp.getBounds();}finally{pp.destroy();}
      if(!eq(bb,baselineBounds[i]))stop('output');
      if(i!==page){if(norm(finalLogical[i])!==norm(logical[i]))stop('outside-change');continue;}
      const expected=counts(logical[i]);
      for(const [c,k] of removedCounts)expected.set(c,(expected.get(c)??0)-k);
      for(const [c,k] of counts(drawnText))expected.set(c,(expected.get(c)??0)+k);
      const got=counts(finalLogical[i]);
      if([...expected].some(([c,k])=>(got.get(c)??0)!==k)||[...got].some(([c,k])=>(expected.get(c)??0)!==k))stop('logical-order');
      if(!norm(finalLogical[i]).includes(newNorm)&&![...newNorm].every(c=>norm(finalLogical[i]).includes(c)))stop('logical-order');
    }
    // Every untouched glyph must still be there; the leftover must be
    // exactly what we drew, at the original size.
    const buckets=new Map();
    afterPage.chars.forEach((c,i)=>{
      const key=c.c+'|'+Math.floor(c.origin[0])+'|'+Math.floor(c.origin[1]);
      if(!buckets.has(key))buckets.set(key,[]);buckets.get(key).push(i);
    });
    const used=new Set();
    for(const c of others){
      let best=null,bestDist=Infinity;
      for(let dx=-1;dx<=1;dx++)for(let dy=-1;dy<=1;dy++){
        for(const i of buckets.get(c.c+'|'+(Math.floor(c.origin[0])+dx)+'|'+(Math.floor(c.origin[1])+dy))??[]){
          if(used.has(i))continue;
          const a=afterPage.chars[i],dist=Math.hypot(a.origin[0]-c.origin[0],a.origin[1]-c.origin[1]);
          if(dist<=.6&&Math.abs(a.size-c.size)<=.05&&dist<bestDist){best=i;bestDist=dist;}
        }
      }
      if(best===null)stop('outside-change');
      used.add(best);
    }
    const newChars=afterPage.chars.filter((_,i)=>!used.has(i)).sort((a,b)=>Math.round(a.origin[1])-Math.round(b.origin[1])||a.origin[0]-b.origin[0]);
    if(norm(newChars.map(c=>c.c).join(''))!==norm(drawnText))stop('output');
    const replChars=newChars.filter(c=>Math.abs(c.size-size)<=.6);
    if(!replChars.length&&drawnText.trim())stop('layout');
    const newBox=newChars.length
      ?[Math.min(...newChars.map(c=>c.box[0])),Math.min(...newChars.map(c=>c.box[1])),
        Math.max(...newChars.map(c=>c.box[2])),Math.max(...newChars.map(c=>c.box[3]))]
      :oldBox;
    const redactBox=[Math.min(...redactGlyphs.map(c=>c.box[0])),Math.min(...redactGlyphs.map(c=>c.box[1])),
                     Math.max(...redactGlyphs.map(c=>c.box[2])),Math.max(...redactGlyphs.map(c=>c.box[3]))];
    const unionBox=[Math.min(oldBox[0],newBox[0],layout.box[0],redactBox[0])-1,Math.min(oldBox[1],newBox[1],layout.box[1],redactBox[1])-1,
                    Math.max(oldBox[2],newBox[2],layout.box[2],redactBox[2])+1,Math.max(oldBox[3],newBox[3],layout.box[3],redactBox[3])+1];
    const changedPixels=verifyPixels(src,out,n,page,unionBox);
    return {ok:true,output,pages:n,page,box:newBox,oldBox,redactBox,baseline,
            fontSize:size,origSize,bold,serif,reflowed,wrapped:layout.wrapped,shrunk:false,
            changedPixels,kind:'geometry',old:oldText,new:newText};
  }catch(e){return {ok:false,reason:e instanceof Refusal?e.message:'unreadable'};}
  finally{pageObj?.destroy();pool?.destroy();out?.destroy();d?.destroy();src?.destroy();}
}

// Last-resort fallback that always works on a regular document: flatten
// the edited page to a high-resolution image, paint out the old line,
// draw the new line at the same size/weight/colour/baseline (whole-line
// rewrite when wider, never shrunk), graft every other page unchanged.
export async function replaceFlattened(input,opts,readLogicalPages){
  let src,outDoc,out,pageObj,pix,pool;
  try{
    const {page,box,oldText=null,newText,fontBytes}=opts??{};
    if(!(input instanceof Uint8Array)||!(fontBytes instanceof Uint8Array))stop('limit');
    if(view(input.subarray(0,5))!=='%PDF-')stop('not-pdf');
    const deleting=opts.delete===true||newText==='';
    if(!deleting&&(!SAFE.test(newText??'')||newText.trim()!==newText))stop('request');
    if(deleting&&newText!=='')stop('request');
    if(!Array.isArray(box)||box.length!==4||!box.every(Number.isFinite))stop('request');
    src=new pdf.PDFDocument(input);const n=gate(src);
    if(!Number.isInteger(page)||page<0||page>=n)stop('page-plan');
    const snap=snapshots(src,n,[page])[0],pageBox=snap.b;
    const median=a=>[...a].sort((x,y)=>x-y)[Math.floor(a.length/2)];
    const selected=snap.chars.filter(c=>{
      const cx=(c.box[0]+c.box[2])/2,cy=(c.box[1]+c.box[3])/2;
      return cx>=box[0]&&cx<=box[2]&&cy>=box[1]&&cy<=box[3];
    });
    let oldBox=selected.length
      ?[Math.min(...selected.map(c=>c.box[0])),Math.min(...selected.map(c=>c.box[1])),
        Math.max(...selected.map(c=>c.box[2])),Math.max(...selected.map(c=>c.box[3]))]
      :[Math.max(box[0],pageBox[0]),Math.max(box[1],pageBox[1]),
        Math.min(box[2],pageBox[2]),Math.min(box[3],pageBox[3])];
    const origSize=selected.length?median(selected.map(c=>c.size)):12;
    const rawSize=opts.sizeOverride??opts.size??origSize;
    let size=Number.isFinite(rawSize)?Math.min(72,Math.max(4,rawSize)):12;
    const rawBaseline=opts.baseline??(selected.length?median(selected.map(c=>c.origin[1])):oldBox[3]-size*.3);
    let baseline=Math.min(pageBox[3]-1,Math.max(pageBox[1]+1,rawBaseline));
    const pw=pageBox[2]-pageBox[0],ph=pageBox[3]-pageBox[1];
    const scale=Math.max(1.5,Math.min(3,Math.sqrt(9_000_000/Math.max(1,pw*ph))));
    pageObj=src.loadPage(page);
    pix=pageObj.toPixmap(pdf.Matrix.scale(scale,scale),pdf.ColorSpace.DeviceRGB,false,false);
    const W=pix.getWidth(),H=pix.getHeight(),px=pix.getPixels(),ox=pix.getX(),oy=pix.getY();
    // Scanned rewrite (no text layer): measure the actual ink. The OCR /
    // manual frame can be much smaller than the printed glyphs, which
    // left the old large text showing around a small new one (looked
    // doubled / struck through). Size, baseline and the erase box all
    // come from the ink itself.
    let inkBox=null;
    if(!selected.length){
      const bh=Math.max(8,oldBox[3]-oldBox[1]);
      const sx0=Math.max(0,Math.floor((oldBox[0]-8-pageBox[0])*scale)+ox);
      const sx1=Math.min(W-1,Math.ceil((oldBox[2]+8-pageBox[0])*scale)+ox);
      const sy0=Math.max(0,Math.floor((oldBox[1]-bh*.9-pageBox[1])*scale)+oy);
      const sy1=Math.min(H-1,Math.ceil((oldBox[3]+bh*.9-pageBox[1])*scale)+oy);
      let ix0=1e9,iy0=1e9,ix1=-1,iy1=-1;
      for(let y=sy0;y<=sy1;y++)for(let x=sx0;x<=sx1;x++){
        const i=(y*W+x)*3;
        if(px[i]*.3+px[i+1]*.59+px[i+2]*.11<150){
          if(x<ix0)ix0=x;if(x>ix1)ix1=x;if(y<iy0)iy0=y;if(y>iy1)iy1=y;
        }
      }
      if(ix1>=0){
        inkBox=[pageBox[0]+(ix0-ox)/scale,pageBox[1]+(iy0-oy)/scale,
                pageBox[0]+(ix1-ox+1)/scale,pageBox[1]+(iy1-oy+1)/scale];
        const inkH=inkBox[3]-inkBox[1],inkSize=Math.min(72,Math.max(6,inkH/.82));
        if(!Number.isFinite(opts.sizeOverride)&&inkSize>size*1.18)size=inkSize;
        oldBox=[Math.min(oldBox[0],inkBox[0]),inkBox[1],
                Math.max(oldBox[2],inkBox[2]),inkBox[3]];
        baseline=Math.min(pageBox[3]-1,Math.max(pageBox[1]+1,inkBox[3]-size*.1));
      }
    }
    const bold=majorityOf(selected,'bold'),serif=majorityOf(selected,'serif');
    const color=opts.color??selected.find(c=>c.c.trim())?.color??[0,0,0];
    const rtl=typeof opts.rtl==='boolean'?opts.rtl:/[\u05d0-\u05ea]/.test(newText||oldText||'');
    const newVisual=visual(newText);
    pool=new FontPool(opts);
    const newRuns=measureItems(pool,[{text:newVisual,size,bold,serif,color,replacement:true}]);
    const newWidth=newRuns.reduce((a,r)=>a+r.width,0);
    const chosen=new Set(selected);
    const sameLine=snap.chars.filter(c=>!chosen.has(c)&&Math.abs(c.origin[1]-baseline)<=Math.max(2,origSize*.6));
    const leftBound=Math.max(pageBox[0]+1,...sameLine.filter(c=>c.box[2]<=oldBox[0]+1).map(c=>c.box[2]+1));
    const rightBound=Math.min(pageBox[2]-1,...sameLine.filter(c=>c.box[0]>=oldBox[2]-1).map(c=>c.box[0]-1));
    const avail=rtl?oldBox[2]-leftBound:rightBound-oldBox[0];
    let items,runs,layout,paintGlyphs=selected,reflowed=false;
    if(!selected.length||!deleting&&newWidth<=avail&&avail-newWidth<=size*1.5){
      items=[{text:newVisual,size,bold,serif,color,replacement:true}];
      runs=newRuns;
      layout=layoutRuns(runs,{rtl,anchorRight:oldBox[2],anchorLeft:oldBox[0],baseline,pageBox,size});
    }else{
      reflowed=true;
      const plan=planLineRewrite(pool,{selected,sameLine,newVisual,size,bold,serif,color,rtl,baseline,pageBox,origSize});
      paintGlyphs=plan.lineGlyphs;items=plan.items;runs=plan.runs;layout=plan.layout;
    }
    const paintBox=paintGlyphs.length
      ?[Math.min(...paintGlyphs.map(c=>c.box[0])),Math.min(...paintGlyphs.map(c=>c.box[1])),
        Math.max(...paintGlyphs.map(c=>c.box[2])),Math.max(...paintGlyphs.map(c=>c.box[3]))]
      :oldBox;
    const padY=inkBox?Math.max(3,size*.38):1,padX=inkBox?5:1;
    const paint=[Math.min(paintBox[0],layout.box[0])-padX,Math.min(paintBox[1],layout.box[1])-padY,
                 Math.max(paintBox[2],layout.box[2])+padX,Math.max(paintBox[3],layout.box[3])+padY];
    const x0=Math.max(0,Math.floor((paint[0]-pageBox[0])*scale)+ox);
    const x1=Math.min(W-1,Math.ceil((paint[2]-pageBox[0])*scale)+ox);
    const y0=Math.max(0,Math.floor((paint[1]-pageBox[1])*scale)+oy);
    const y1=Math.min(H-1,Math.ceil((paint[3]-pageBox[1])*scale)+oy);
    const sample=(x,y)=>{const i=(Math.min(H-1,Math.max(0,y))*W+Math.min(W-1,Math.max(0,x)))*3;
      return [px[i],px[i+1],px[i+2]];};
    // Background colour from a ring just outside the erase box (median),
    // never from rows that may still contain glyph tops/bottoms.
    let bg=null;
    if(inkBox){
      const rs=[],gs=[],bs=[];
      for(let x=x0;x<=x1;x+=3)for(const y of [y0-5,y0-3,y1+3,y1+5]){
        const c=sample(x,y);rs.push(c[0]);gs.push(c[1]);bs.push(c[2]);}
      bg=[median(rs),median(gs),median(bs)];
    }
    for(let x=x0;x<=x1;x++){
      const top=bg??sample(x,y0-2),bot=bg??sample(x,y1+2);
      for(let y=y0;y<=y1;y++){
        const t=y1>y0?(y-y0)/(y1-y0):0,i=(y*W+x)*3;
        px[i]=top[0]+(bot[0]-top[0])*t;px[i+1]=top[1]+(bot[1]-top[1])*t;px[i+2]=top[2]+(bot[2]-top[2])*t;
      }
    }
    outDoc=new pdf.PDFDocument();
    const resources=outDoc.newDictionary(),xo=outDoc.newDictionary(),fonts=outDoc.newDictionary();
    xo.put('KavPage',outDoc.addImage(new pdf.Image(pix)));
    const tags=new Map();let seq=0;
    const tagFor=f=>{
      if(!tags.has(f)){const tag='KavFont'+(seq++);fonts.put(tag,outDoc.addFont(f));tags.set(f,tag);}
      return tags.get(f);
    };
    const draw=drawRunsContent(layout.placed,tagFor,pageBox);
    resources.put('XObject',xo);resources.put('Font',fonts);
    const num=v=>Number(v.toFixed(4));
    const contents=`q ${num(pw)} 0 0 ${num(ph)} ${num(pageBox[0])} ${num(pageBox[1])} cm /KavPage Do Q\n`+
      `q 1 0 0 -1 0 ${num(ph)} cm BT ${draw}ET Q\n`;
    for(let i=0;i<n;i++){
      if(i===page)outDoc.insertPage(i,outDoc.addPage(pageBox,0,resources,contents));
      else outDoc.graftPage(i,src,i);
    }
    const output=consume(outDoc.saveToBuffer({incremental:'no',garbage:2,compress:'yes'}));
    out=new pdf.PDFDocument(output);
    if(out.countPages()!==n)stop('output');
    if(typeof readLogicalPages==='function'){
      const finalLogical=await readLogicalPages(output);
      if(finalLogical.length!==n||!norm(finalLogical[page]).includes(norm(newText)))stop('output');
    }
    return {ok:true,output,pages:n,page,box:layout.box,oldBox,redactBox:oldBox,baseline,
            fontSize:size,origSize,bold,serif,reflowed,wrapped:layout.wrapped,shrunk:false,
            changedPixels:0,kind:'flattened',old:oldText,new:newText};
  }catch(e){return {ok:false,reason:e instanceof Refusal?e.message:'unreadable'};}
  finally{pix?.destroy();pageObj?.destroy();pool?.destroy();out?.destroy();outDoc?.destroy();src?.destroy();}
}
