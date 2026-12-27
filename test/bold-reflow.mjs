import assert from 'node:assert/strict';
import * as pdf from 'mupdf';
import {mkdir,writeFile} from 'node:fs/promises';
import {replaceAtGeometry,wordAt,visual,render} from '../src/engine.mjs';
import {readPdfText} from './read-pdf.mjs';

// Yoni's screenshot: a bold official line, short first name replaced with a
// longer one, and the new name came out much smaller (auto-shrink to fit
// the old slot) and not bold. Rule now: same font size/weight/colour
// exactly, never shrink; a wider replacement rewrites the whole line at
// the same size with neighbours shifted, right edge fixed.
const load=async name=>Buffer.from((await import(`../src/fonts/${name}.mjs`)).default,'base64');
const fontSet={
  sans:await load('NotoSansHebrew-Regular'),sansBold:await load('NotoSansHebrew-Bold'),
  serif:await load('NotoSerifHebrew-Regular'),serifBold:await load('NotoSerifHebrew-Bold'),
  latin:await load('NotoSans-Regular'),latinBold:await load('NotoSans-Bold'),
  latinSerif:await load('NotoSerif-Regular'),latinSerifBold:await load('NotoSerif-Bold'),
};
const norm=s=>s.replace(/\s+/gu,'');
const num=v=>Number(v.toFixed(3));

function buildDoc(){
  const fonts={
    B:new pdf.Font('KavHebBold',fontSet.sansBold),
    R:new pdf.Font('KavHeb',fontSet.sans),
    D:new pdf.Font('KavLatinBold',fontSet.latinBold),
  };
  const W=595,H=842,doc=new pdf.PDFDocument();
  const res=doc.newDictionary(),fd=doc.newDictionary();
  for(const [tag,f] of Object.entries(fonts))fd.put(tag,doc.addFont(f));
  res.put('Font',fd);
  // Draw logical segments right-to-left; each segment fragmented into
  // chunks at separate positions like a real generator.
  const draw=(segs,rightEdge,baseline)=>{
    let cursor=rightEdge,out='';const boxes=[];
    for(const seg of segs){
      const segRight=cursor;
      for(const chunk of seg.chunks??[seg.text]){
        const runs=[];
        for(const c of visual(chunk)){
          let tag=seg.font,g=fonts[tag].encodeCharacter(c);
          if(g<=0){tag='D';g=fonts[tag].encodeCharacter(c);}
          const last=runs.at(-1);
          if(last&&last.tag===tag)last.glyphs.push(g);else runs.push({tag,glyphs:[g]});
        }
        for(const r of runs)r.width=seg.size*r.glyphs.reduce((a,g)=>a+fonts[r.tag].advanceGlyph(g),0);
        const width=runs.reduce((a,r)=>a+r.width,0);
        cursor-=width;
        let x=cursor;const placed=runs.map(r=>({...r,x,...(x+=r.width,{})}));
        for(const r of [...placed].reverse()){
          const enc=r.glyphs.map(g=>g.toString(16).padStart(4,'0')).join('');
          out+=`BT /${r.tag} ${seg.size} Tf 1 0 0 -1 ${num(r.x)} ${num(baseline)} Tm <${enc}> Tj ET\n`;
        }
      }
      boxes.push({text:seg.text,box:[cursor,baseline-seg.size,segRight,baseline+seg.size*.3]});
      cursor-=seg.gapAfter??6;
    }
    return {content:out,boxes};
  };
  let content=`q 1 0 0 -1 0 ${H} cm\n0 0 0 rg\n`;
  const line=draw([
    {text:'הריני לאשר כי הגב׳',font:'B',size:14,chunks:['הריני לאשר ','כי הגב׳']},
    {text:'יעל',font:'B',size:14,chunks:['יע','ל']},
    {text:'הרבט ת.ז.',font:'B',size:14,chunks:['הרבט ','ת.ז.']},
    {text:'123456789',font:'D',size:14},
  ],535,200);
  content+=line.content;
  content+=draw([
    {text:'לומדת במסגרת מרכז ההשתלמויות בשנת הלימודים',font:'R',size:14},
  ],535,232).content;
  content+='Q\n';
  doc.insertPage(-1,doc.addPage([0,0,W,H],0,res,content));
  const bytes=Uint8Array.from(doc.saveToBuffer({incremental:'no',garbage:2,compress:'yes'}).asUint8Array());
  for(const f of Object.values(fonts))f.destroy();
  doc.destroy();
  return {bytes,nameBox:line.boxes[1].box};
}

const {bytes,nameBox}=buildDoc();
const cx=(nameBox[0]+nameBox[2])/2,cy=(nameBox[1]+nameBox[3])/2;
const hit=wordAt(bytes,0,cx,cy);
assert.ok(hit,'word hit');
assert.equal(hit.size,14);
assert.equal(hit.bold,true,'original detected bold: '+hit.fontName);

await mkdir(new URL('../../kav-pdf-qa/shots7/',import.meta.url),{recursive:true}).catch(()=>{});
await mkdir('/home/hatch/workspace/kav-pdf-qa/shots7',{recursive:true});
await writeFile('/home/hatch/workspace/kav-pdf-qa/shots7/bold-before.png',render(bytes,0));
await writeFile('/home/hatch/workspace/kav-pdf-qa/shots7/bold-fixture.pdf',bytes);

function glyphsOf(output){
  const d=new pdf.PDFDocument(output),p=d.loadPage(0),st=p.toStructuredText('preserve-images');
  const chars=[];
  st.walk({onChar(c,origin,font,size,quad){
    chars.push({c,origin,size,fontName:font.getName(),bold:font.isBold(),
      box:[Math.min(quad[0],quad[2],quad[4],quad[6]),Math.min(quad[1],quad[3],quad[5],quad[7]),
           Math.max(quad[0],quad[2],quad[4],quad[6]),Math.max(quad[1],quad[3],quad[5],quad[7])]});
  }});
  st.destroy();p.destroy();d.destroy();
  return chars;
}

// Short -> long in a bold line with a number: same size, same weight.
const long=await replaceAtGeometry(bytes,{
  page:0,box:hit.box,baseline:hit.baseline,size:hit.size,
  oldText:'יעל',newText:'יהונתן יצחק',
  fontBytes:fontSet.sans,fallbackBytes:fontSet.latin,fontSet,
},readPdfText);
assert.equal(long.ok,true,long.reason);
assert.equal(long.fontSize,14,'size preserved, not shrunk');
assert.equal(long.shrunk,false);
assert.equal(long.reflowed,true,'whole line rewritten');
assert.equal(long.bold,true);
let pages=await readPdfText(long.output);
assert.ok(norm(pages[0]).includes(norm('יהונתן יצחק')),'new name in extraction: '+pages[0]);
assert.ok(!norm(pages[0]).includes(norm('יעל')),'old name gone');
assert.ok(norm(pages[0]).includes('123456789'),'number kept');
assert.ok(norm(pages[0]).includes(norm('הרבט')),'neighbour kept');
let chars=glyphsOf(long.output).filter(c=>Math.abs(c.origin[1]-200)<=2&&c.c.trim());
assert.ok(chars.length>10,'line glyphs present');
for(const c of chars){
  assert.equal(c.size,14,`every line glyph 14pt, got ${c.size} for ${c.c}`);
  assert.equal(c.bold,true,`every line glyph bold, got ${c.fontName} for ${c.c}`);
}
// No glyph overlaps its neighbour and word gaps stay open: the longer
// name shifts the label and number left instead of connecting to them.
{
  const sorted=[...chars].sort((a,b)=>a.origin[0]-b.origin[0]);
  let minGap=Infinity;
  for(let i=1;i<sorted.length;i++){
    const gap=sorted[i].box[0]-sorted[i-1].box[2];
    minGap=Math.min(minGap,gap);
    assert.ok(gap>=-0.5,`glyphs overlap: ${sorted[i-1].c}/${sorted[i].c} gap ${gap.toFixed(2)}`);
  }
  console.log('min glyph gap',minGap.toFixed(2));
}
const heights=chars.map(c=>c.box[3]-c.box[1]);
console.log('glyph height min/max',Math.min(...heights).toFixed(2),Math.max(...heights).toFixed(2));
await writeFile('/home/hatch/workspace/kav-pdf-qa/shots7/bold-after-long.png',render(long.output,0));

// Long -> short also same size/weight.
const short=await replaceAtGeometry(long.output,{
  page:0,box:long.box,baseline:200,size:14,
  oldText:'הריני לאשר כי הגב׳ יהונתן יצחק הרבט ת.ז. 123456789',
  newText:'הריני לאשר כי הגב׳ דוד הרבט ת.ז. 123456789',
  fontBytes:fontSet.sans,fallbackBytes:fontSet.latin,fontSet,
},readPdfText);
assert.equal(short.ok,true,short.reason);
assert.equal(short.fontSize,14);
pages=await readPdfText(short.output);
assert.ok(norm(pages[0]).includes(norm('דוד')),'short name present');
assert.ok(!norm(pages[0]).includes(norm('יהונתן')),'long name gone');
chars=glyphsOf(short.output).filter(c=>Math.abs(c.origin[1]-200)<=2&&c.c.trim());
for(const c of chars){assert.equal(c.size,14);assert.equal(c.bold,true,c.fontName);}
await writeFile('/home/hatch/workspace/kav-pdf-qa/shots7/bold-after-short.png',render(short.output,0));

console.log('PASS bold-reflow: short->long and long->short in bold line at exactly 14pt bold, whole line shifted, extraction correct');
