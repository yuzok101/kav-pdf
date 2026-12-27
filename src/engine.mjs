import * as pdf from 'mupdf';
import bidiFactory from 'bidi-js';
const bidi=bidiFactory();
const norm=s=>s.normalize('NFC').replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g,'').replace(/\s+/gu,'');
const occurs=(s,q)=>s.split(q).length-1;
export const LIMITS={bytes:4*1024*1024,pages:8,stream:1_000_000,objects:5000,pixels:1_400_000};
export class Refusal extends Error {}
export const stop=code=>{throw new Refusal(code);};
const eq=(a,b)=>a.length===b.length&&a.every((x,i)=>x===b[i]);
const view=b=>{let s=''; for(let i=0;i<b.length;i+=8192)s+=String.fromCharCode(...b.subarray(i,i+8192)); return s;};
const raw=s=>Uint8Array.from(s,x=>x.charCodeAt(0));
const hex=(n,k)=>n.toString(16).padStart(k,'0').toUpperCase();
export const visual=(s,dir='rtl')=>bidi.getReorderedString(s,bidi.getEmbeddingLevels(s,dir==='auto'?undefined:dir));
const refKey=x=>x.isIndirect()?x.asIndirect():null;
export function consume(buf){try{return Uint8Array.from(buf.asUint8Array());}finally{buf.destroy();}}
export const SAFE= /^[\u05d0-\u05ea A-Za-z0-9.,:;"'״׳₪!?%+&/–-]{1,80}$/u;
const PROTECTED_FIELDS=['ByteRange','Perms','DocMDP','FieldMDP'];
const ACTIVE_FIELDS=['AcroForm','XFA','AA','JavaScript','JS','Launch','EmbeddedFiles','EF','RichMedia','OCProperties','OC','AF','Collection','ActualText'];
export function gate(d){
  const t=d.getTrailer(), root=t.get('Root');
  if(d.needsPassword()||!t.get('Encrypt').isNull()) stop('protected');
  if(d.countObjects()>LIMITS.objects) stop('limit');
  const p=d.countPages(); if(p<1||p>LIMITS.pages) stop('limit');
  let complex=false;
  const pageIds=new Set(Array.from({length:p},(_,i)=>refKey(d.findPage(i))));
  const seen=new Set();
  const walk=(o,depth)=>{
    if(depth>60)stop('complex');
    const k=refKey(o); if(k!==null){if(seen.has(k))return;seen.add(k); o=o.resolve();}
    if(o.isDictionary()){
      const type=o.get('Type').asName(), ft=o.get('FT').asName(), subtype=o.get('Subtype').asName();
      if(type==='Sig'||PROTECTED_FIELDS.some(x=>!o.get(x).isNull()))stop('signed');
      const open=o.get('OpenAction');
      if(!open.isNull()){
        // A passive destination is only an initial in-document viewport.
        // No action dictionary, external destination, or automatic execution.
        const count={XYZ:5,Fit:2,FitH:3,FitV:3,FitR:6,FitB:2,FitBH:3,FitBV:3}[open.get(1).asName()];
        if(k!==refKey(root)||!open.isArray()||count!==open.length||!pageIds.has(refKey(open.get(0)))||!open.get(0).isIndirect()||
           Array.from({length:Math.max(0,count-2)},(_,i)=>open.get(i+2)).some(x=>x.isIndirect()||(!x.isNull()&&!x.isNumber())))complex=true;
      }
      if(ft==='Sig'||!o.get('SigFlags').isNull()||subtype==='Form'||ACTIVE_FIELDS.some(x=>!o.get(x).isNull()))complex=true;
      o.forEach((v,k)=>{if(k!=='Parent')walk(v,depth+1);});
    }else if(o.isArray()){o.forEach(v=>walk(v,depth+1));}
  };
  walk(root,0);
  if(complex) stop('complex');
  if(d.wasRepaired()||d.countVersions()!==1||!t.get('Prev').isNull()) stop('history');
  for(let i=0;i<p;i++)if(d.findPage(i).get('Annots').length)stop('complex');
  return p;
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
        if(args.length!==1||args[0].type!=='name'||xobjects.get(args[0].v,'Subtype').asName()!=='Image')stop('complex');mixed=true;
      } else if(op==='BDC'||op==='DP'){
        if(args.some(x=>x.type==='name'&&['ActualText','OC','Artifact'].includes(x.v)))stop('complex');
        if(args.length===2&&args[1].type==='name') stop('complex');
      }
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
        st.walk({onImageBlock(box){images.push(box);},beginLine(_b,w,dir){line={w,dir,chars:[]};lines.push(line);},onChar(c,origin,_font,size,q){const g={c,origin,size,box:[Math.min(q[0],q[2],q[4],q[6]),Math.min(q[1],q[3],q[5],q[7]),Math.max(q[0],q[2],q[4],q[6]),Math.max(q[1],q[3],q[5],q[7])]};chars.push(g);line.chars.push(g);}});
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
    if(w!==0||!((Math.abs(dir[0]-1)<.001&&Math.abs(dir[1])<.001)||(Math.abs(dir[1]-1)<.001&&Math.abs(dir[0])<.001)))continue;
    const proj=x=>x.origin[0]*dir[0]+x.origin[1]*dir[1];
    const perp=x=>-x.origin[0]*dir[1]+x.origin[1]*dir[0];
    const seq=[...chars].sort((a,b)=>proj(a)-proj(b));
    for(let i=0;i<=seq.length-target.length;i++){
      const arr=seq.slice(i,i+target.length);
      if(arr.map(x=>x.c).join('')!==target)continue;
      const y=perp(arr[0]),sz=arr[0].size;
      if(arr.some((c,k)=>Math.abs(perp(c)-y)>.08||Math.abs(c.size-sz)>.01||(k>0&&proj(c)-proj(arr[k-1])<.01)))continue;
      const box=[Math.min(...arr.map(x=>x.box[0])),Math.min(...arr.map(x=>x.box[1])),Math.max(...arr.map(x=>x.box[2])),Math.max(...arr.map(x=>x.box[3]))];
      const selected=new Set(arr);
      if(s.images.some(a=>overlap(a,box))||s.chars.some(a=>!selected.has(a)&&overlap(a.box,box)))stop('overlap');
      candidates.push({box,selected});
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
  for(let i=0;i<n;i++){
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
  const text=visual(exact), matches=targetRuns(d,pageIndex).filter(r=>r.text===text&&!r.mixed);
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
    if(r.mixed)stop('complex');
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
export function render(bytes,index){
  const d=new pdf.PDFDocument(bytes);let page,pix;
  try{gate(d);page=d.loadPage(index); const b=page.getBounds(); if(Math.ceil(b[2]-b[0])*Math.ceil(b[3]-b[1])>LIMITS.pixels)stop('limit'); pix=page.toPixmap(pdf.Matrix.scale(1.25,1.25),pdf.ColorSpace.DeviceRGB,false,false); return Uint8Array.from(pix.asPNG());}
  finally{pix?.destroy();page?.destroy();d.destroy();}
}

// Click-to-edit: locate the word under a point (PDF points, top-left origin
// as rendered). Returns visual-order text; the caller matches it against the
// logical line and refuses to guess when the match is not unique.
export function wordAt(input,pageIndex,x,y){
  let d;
  try{
    d=new pdf.PDFDocument(input);const n=gate(d);
    if(!Number.isInteger(pageIndex)||pageIndex<0||pageIndex>=n||![x,y].every(Number.isFinite))return null;
    const s=snapshots(d,n,[pageIndex])[0];
    for(const {dir,w,chars} of s.lines){
      if(w!==0||Math.abs(dir[0]-1)>.001||Math.abs(dir[1])>.001)continue;
      const seq=[...chars].sort((a,b)=>a.origin[0]-b.origin[0]);
      if(!seq.length)continue;
      const box=[Math.min(...seq.map(c=>c.box[0])),Math.min(...seq.map(c=>c.box[1])),Math.max(...seq.map(c=>c.box[2])),Math.max(...seq.map(c=>c.box[3]))];
      if(x<box[0]-2||x>box[2]+2||y<box[1]-3||y>box[3]+3)continue;
      const size=seq[0].size;
      const words=[];let cur=[];
      for(const c of seq){
        if(c.c===' '||c.c==='\t'){if(cur.length)words.push(cur);cur=[];continue;}
        if(cur.length&&c.box[0]-cur.at(-1).box[2]>size*.45){words.push(cur);cur=[];}
        cur.push(c);
      }
      if(cur.length)words.push(cur);
      const hit=words.find(wd=>x>=wd[0].box[0]-2&&x<=wd.at(-1).box[2]+2);
      if(!hit)return null;
      const wbox=[Math.min(...hit.map(c=>c.box[0])),Math.min(...hit.map(c=>c.box[1])),Math.max(...hit.map(c=>c.box[2])),Math.max(...hit.map(c=>c.box[3]))];
      return {word:hit.map(c=>c.c).join(''),box:wbox,size,line:seq.map(c=>c.c).join(''),lineBox:box,baseline:hit[0].origin[1]};
    }
    return null;
  }catch{return null;}finally{d?.destroy();}
}
export function pageLines(input,pageIndex){
  let d;
  try{
    d=new pdf.PDFDocument(input);const n=gate(d);
    if(!Number.isInteger(pageIndex)||pageIndex<0||pageIndex>=n)return [];
    const s=snapshots(d,n,[pageIndex])[0],out=[];
    for(const {dir,w,chars} of s.lines){
      if(w!==0||Math.abs(dir[0]-1)>.001||Math.abs(dir[1])>.001||!chars.length)continue;
      const seq=[...chars].sort((a,b)=>a.origin[0]-b.origin[0]);
      const text=seq.map(c=>c.c).join('').trim();if(!text)continue;
      out.push({text,box:[Math.min(...seq.map(c=>c.box[0])),Math.min(...seq.map(c=>c.box[1])),Math.max(...seq.map(c=>c.box[2])),Math.max(...seq.map(c=>c.box[3]))],size:seq[0].size});
    }
    return out.slice(0,200);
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
    const r=matches[0];if(r.mixed)stop('complex');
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
