// Builds fixtures/04-fragmented-official.pdf: a synthetic official-style
// Hebrew document whose name+number line is fragmented the way real
// generators emit it — several Tj/TJ runs at separate positions, a font
// switch inside the name, bold labels, digits in a Latin font, RTL text
// with numbers. No single run holds the whole line or even the whole name,
// so replaceLine/replaceLineStyled must refuse it as 'unisolated'.
// Run directly to regenerate the fixture:  node test/make-fragmented-fixture.mjs
import * as pdf from 'mupdf';
import {writeFile} from 'node:fs/promises';
import {visual} from '../src/engine.mjs';

const load=async name=>Buffer.from((await import(`../src/fonts/${name}.mjs`)).default,'base64');
const num=v=>Number(v.toFixed(3));

// One logical segment -> visual-order font runs (Hebrew font, Latin fallback
// for digits/punctuation the Hebrew subsets lack).
function segRuns(fonts,seg,text){
  const runs=[];
  for(const c of visual(text)){
    let tag=seg.font,g=fonts[tag].encodeCharacter(c);
    if(g<=0){tag='F4';g=fonts[tag].encodeCharacter(c);}
    if(g<=0)throw new Error('no glyph for '+JSON.stringify(c));
    const last=runs.at(-1);
    if(last&&last.tag===tag)last.glyphs.push(g);else runs.push({tag,glyphs:[g]});
  }
  for(const r of runs)r.width=seg.size*r.glyphs.reduce((a,g)=>a+fonts[r.tag].advanceGlyph(g),0);
  return runs;
}

// Draw logical segments right-to-left from rightEdge. Each segment may be
// split into logical chunks (each its own BT/Tm, optionally TJ with kerning,
// optionally in another font). Font runs inside a chunk are emitted in
// logical order, as real generators do, so text extraction reads logically
// even though glyphs sit in visual positions.
function drawLine(fonts,segs,rightEdge,baseline){
  let cursor=rightEdge,out='';
  const boxes=[];
  const emit=(seg,runs,left)=>{
    let x=left,s='';
    const placed=runs.map(r=>({...r,x,...(x+=r.width,{})}));
    for(const r of seg.dir==='ltr'?placed:[...placed].reverse()){
      const enc=r.glyphs.map(g=>g.toString(16).padStart(4,'0')).join('');
      if(seg.tj&&r.glyphs.length>2){
        const half=Math.ceil(r.glyphs.length/2);
        const e1=r.glyphs.slice(0,half).map(g=>g.toString(16).padStart(4,'0')).join('');
        const e2=r.glyphs.slice(half).map(g=>g.toString(16).padStart(4,'0')).join('');
        s+=`BT /${r.tag} ${seg.size} Tf 1 0 0 -1 ${num(r.x)} ${num(baseline)} Tm [<${e1}> -15 <${e2}>] TJ ET\n`;
      }else{
        s+=`BT /${r.tag} ${seg.size} Tf 1 0 0 -1 ${num(r.x)} ${num(baseline)} Tm <${enc}> Tj ET\n`;
      }
    }
    return s;
  };
  for(const seg of segs){
    const segRight=cursor;
    const chunks=(seg.chunks??[{text:seg.text}]).map(chunk=>{
      const c=typeof chunk==='string'?{text:chunk}:chunk;
      const runs=segRuns(fonts,{...seg,font:c.font??seg.font},c.text);
      return {runs,width:runs.reduce((a,r)=>a+r.width,0)};
    });
    if(seg.dir==='ltr'){ // digit runs: chunks placed left-to-right
      let x=cursor-chunks.reduce((a,c)=>a+c.width,0);
      for(const c of chunks){out+=emit(seg,c.runs,x);x+=c.width;}
      cursor=x-chunks.reduce((a,c)=>a+c.width,0);
    }else{
      for(const c of chunks){cursor-=c.width;out+=emit(seg,c.runs,cursor);}
    }
    boxes.push({text:seg.text,box:[cursor,baseline-seg.size,segRight,baseline+seg.size*0.3]});
    cursor-=seg.gapAfter??8;
  }
  return {content:out,boxes,left:cursor};
}

export const FRAGMENTED={
  page:0,size:14,baseline:150,
  oldName:'יהונתן קרבל',
  newName:'אברהם יצחק לוי', // longer: grows left from the anchored right edge
  oldLine:'שם: יהונתן קרבל מספר זהות: 123456789',
  newLine:'שם: אברהם יצחק לוי מספר זהות: 987654321',
  // Filled by buildFragmentedFixture(); boxes are padded a couple of points,
  // like a caller's approximate geometry. The engine anchors on the actual
  // glyph union inside the box, not on these edges.
  nameBox:null,lineBox:null,
};

export async function buildFragmentedFixture(){
  const fonts={
    F1:new pdf.Font('KavHeb',await load('NotoSansHebrew-Regular')),
    F2:new pdf.Font('KavHebBold',await load('NotoSansHebrew-Bold')),
    F3:new pdf.Font('KavSerifHeb',await load('NotoSerifHebrew-Regular')),
    F4:new pdf.Font('KavLatin',await load('NotoSans-Regular')),
  };
  const W=595,H=842,doc=new pdf.PDFDocument();
  const resources=()=>{
    const res=doc.newDictionary(),fd=doc.newDictionary();
    for(const [tag,f] of Object.entries(fonts))fd.put(tag,doc.addFont(f));
    res.put('Font',fd);return res;
  };
  let content=`q 1 0 0 -1 0 ${H} cm\n0 0 0 rg\n0.6 w 60 108 m 535 108 l S\n`;
  content+=drawLine(fonts,[{text:'אישור רשמי',font:'F2',size:22,chunks:['אישור ','רשמי']}],535,88).content;
  const line1=drawLine(fonts,[
    {text:'שם:',font:'F2',size:14,gapAfter:8},
    // The name: three logical chunks, TJ kerning, serif font in the middle.
    // gapAfter leaves field room so a longer replacement name fits.
    {text:FRAGMENTED.oldName,font:'F1',size:14,tj:true,gapAfter:46,
     chunks:[{text:'יהונ'},{text:'תן ק',font:'F3'},{text:'רבל'}]},
    {text:'מספר זהות:',font:'F2',size:14,gapAfter:8},
    {text:'123456789',font:'F4',size:14,tj:true,dir:'ltr',chunks:['123','456','789']},
  ],535,FRAGMENTED.baseline);
  content+=line1.content;
  content+=drawLine(fonts,[
    {text:'כתובת:',font:'F2',size:12,gapAfter:8},
    {text:'רחוב הדוגמה 12, ירושלים',font:'F1',size:12,chunks:['רחוב הדוגמה ','12, ירושלים']},
  ],535,195).content;
  content+=drawLine(fonts,[
    {text:'תאריך הנפקה:',font:'F2',size:12,gapAfter:8},
    {text:'01/01/2026',font:'F4',size:12},
    {text:'מספר תיק:',font:'F2',size:12,gapAfter:8},
    {text:'98765',font:'F4',size:12},
  ],535,235).content+'Q\n';
  doc.insertPage(-1,doc.addPage([0,0,W,H],0,resources(),content));
  const page2=`q 1 0 0 -1 0 ${H} cm\n0 0 0 rg\n`+
    drawLine(fonts,[{text:'עמוד שני - נספח',font:'F2',size:16,chunks:['עמוד שני ','- נספח']}],535,100).content+'Q\n';
  doc.insertPage(-1,doc.addPage([0,0,W,H],0,resources(),page2));
  const name=line1.boxes[1].box;
  FRAGMENTED.nameBox=[name[0]-2,name[1]-2,name[2]+2,name[3]+2];
  FRAGMENTED.lineBox=[line1.boxes[3].box[0]-2,FRAGMENTED.baseline-16,537,FRAGMENTED.baseline+6];
  const bytes=Uint8Array.from(doc.saveToBuffer({incremental:'no',garbage:2,compress:'yes'}).asUint8Array());
  for(const f of Object.values(fonts))f.destroy();
  doc.destroy();
  return {bytes,meta:FRAGMENTED};
}

if(import.meta.url===`file://${process.argv[1]}`){
  const {bytes,meta}=await buildFragmentedFixture();
  const path=new URL('../fixtures/04-fragmented-official.pdf',import.meta.url);
  await writeFile(path,bytes);
  console.log('wrote fixtures/04-fragmented-official.pdf',bytes.length,'bytes');
  console.log('nameBox',meta.nameBox.map(num),'lineBox',meta.lineBox.map(num),'baseline',meta.baseline,'size',meta.size);
}
