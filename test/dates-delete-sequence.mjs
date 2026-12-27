import assert from 'node:assert/strict';
import * as pdf from 'mupdf';
import {mkdir,writeFile} from 'node:fs/promises';
import {replaceAtGeometry,wordAt,dateSpansIn,visual,render} from '../src/engine.mjs';
import {readPdfText} from './read-pdf.mjs';

// Yoni: clicking a date said "not identified"; after more than two edits
// further edits failed; and a word/line must be deletable from the edit
// dialog. This fixture covers every date format, fragmented digits,
// clicking each part of a date, deletion of a word and of a whole line,
// and a sequence of 9 edits (words + dates, both pages, re-editing text
// that was already changed).
const load=async name=>Buffer.from((await import(`../src/fonts/${name}.mjs`)).default,'base64');
const fontSet={
  sans:await load('NotoSansHebrew-Regular'),sansBold:await load('NotoSansHebrew-Bold'),
  serif:await load('NotoSerifHebrew-Regular'),serifBold:await load('NotoSerifHebrew-Bold'),
  latin:await load('NotoSans-Regular'),latinBold:await load('NotoSans-Bold'),
  latinSerif:await load('NotoSerif-Regular'),latinSerifBold:await load('NotoSerif-Bold'),
};
const norm=s=>s.replace(/\s+/gu,'');
const num=v=>Number(v.toFixed(3));

// Pure recognition, every format Yoni listed plus neighbours that must
// not be swallowed.
for(const [text,want] of [
  ['תאריך: 06/10/2026','06/10/2026'],['נחתם ב-6.10.26','6.10.26'],
  ['מועד 2026-10-06','2026-10-06'],['6 באוקטובר 2026','6 באוקטובר 2026'],
  ['כ״ה תשרי תשפ״ז','כ״ה תשרי תשפ״ז'],['שנת תשפ״ז','תשפ״ז'],
  ['בשנה״ל 2026-2027','2026-2027'],['בשעה 18:30','18:30'],
  ['0 6 / 1 0 / 2 0 2 6','0 6 / 1 0 / 2 0 2 6'],
])assert.equal(dateSpansIn(text)[0]?.text,want,text);
for(const text of ['מחיר 150 ש"ח','ת.ז. 123456789','סכום 1,500.50','שעה 25:70'])
  assert.equal(dateSpansIn(text).length,0,'not a date: '+text);

function buildDoc(){
  const fonts={B:new pdf.Font('KavHebBold',fontSet.sansBold),
               R:new pdf.Font('KavHeb',fontSet.sans),
               D:new pdf.Font('KavLatin',fontSet.latin),
               DB:new pdf.Font('KavLatinBold',fontSet.latinBold)};
  const W=595,H=842,doc=new pdf.PDFDocument();
  const res=doc.newDictionary(),fd=doc.newDictionary();
  for(const [tag,f] of Object.entries(fonts))fd.put(tag,doc.addFont(f));
  res.put('Font',fd);
  const draw=(segs,rightEdge,baseline)=>{
    let cursor=rightEdge,out='';const boxes=[];
    for(const seg of segs){
      const segRight=cursor;
      for(const chunk of seg.chunks??[seg.text]){
        const runs=[];
        for(const c of visual(chunk)){
          let tag=seg.font,g=fonts[tag].encodeCharacter(c);
          if(g<=0){tag=seg.font==='B'?'DB':'D';g=fonts[tag].encodeCharacter(c);}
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
      boxes.push({text:seg.text,box:[cursor,baseline-seg.size,segRight,baseline+seg.size*.3],baseline});
      cursor-=seg.gapAfter??6;
    }
    return {content:out,boxes};
  };
  const seg=(text,font='R',chunks)=>({text,font,size:14,chunks});
  const page1=[
    [seg('תאריך:','B'),seg('06/10/2026','DB',['6','2','0','2','/','0','1','/','6','0'])],
    [seg('נחתם ביום'),seg('6.10.26','D'),seg('בשעה'),seg('18:30','D')],
    [seg('מועד אחרון:'),seg('2026-10-06','D')],
    [seg('יום שני'),seg('6 באוקטובר 2026','R',['6 ','באוקטובר ','2026'])],
    [seg('כ״ה תשרי תשפ״ז','R',['כ״ה ','תשרי ','תשפ״ז'])],
    [seg('שנת הלימודים'),seg('תשפ״ז'),seg('2026-2027','D')],
    [seg('שם התלמיד'),seg('יעל','B',['יע','ל']),seg('הרבט'),seg('לומדת')],
    [seg('שורה למחיקה מלאה כאן')],
  ];
  const page2=[
    [seg('תאריך נוסף'),seg('01/01/2027','D')],
    [seg('מילה בעמוד שני שלום')],
  ];
  const meta={pages:[],baselines:[]};
  [page1,page2].forEach((lines,pi)=>{
    let content=`q 1 0 0 -1 0 ${H} cm\n0 0 0 rg\n`;
    const pageBoxes=[];
    lines.forEach((segs,i)=>{
      const baseline=120+i*36;
      const r=draw(segs,535,baseline);
      content+=r.content;pageBoxes.push(...r.boxes);
      if(pi===0)meta.baselines.push(baseline);
    });
    content+='Q\n';
    doc.insertPage(-1,doc.addPage([0,0,W,H],0,res,content));
    meta.pages.push(pageBoxes);
  });
  const bytes=Uint8Array.from(doc.saveToBuffer({incremental:'no',garbage:2,compress:'yes'}).asUint8Array());
  for(const f of Object.values(fonts))f.destroy();
  doc.destroy();
  return {bytes,meta};
}

const {bytes,meta}=buildDoc();
await mkdir('/home/hatch/workspace/kav-pdf-qa/shots8',{recursive:true});
await writeFile('/home/hatch/workspace/kav-pdf-qa/shots8/dates-before.png',render(bytes,0));
await writeFile('/home/hatch/workspace/kav-pdf-qa/shots8/dates-fixture.pdf',bytes);

// Clicking any part of a date selects the whole date, logical order.
const dateSegments=[
  [0,'06/10/2026'],[0,'6.10.26'],[0,'18:30'],[0,'2026-10-06'],
  [0,'6 באוקטובר 2026'],[0,'כ״ה תשרי תשפ״ז'],[0,'תשפ״ז'],[0,'2026-2027'],
  [1,'01/01/2027'],
];
for(const [pi,want] of dateSegments){
  const segBox=meta.pages[pi].find(b=>b.text===want);
  assert.ok(segBox,'segment '+want);
  const [x0,y0,x1,y1]=segBox.box,cy=(y0+y1)/2;
  for(const fx of [0.03,0.25,0.5,0.75,0.97]){
    const hit=wordAt(bytes,pi,x0+(x1-x0)*fx,cy);
    assert.ok(hit,`hit ${want} @${fx}`);
    assert.equal(hit.isDate,true,`isDate ${want} @${fx}: ${hit.logicalWord}`);
    assert.equal(hit.logicalWord,want,`whole date ${want} @${fx}: got ${hit.logicalWord}`);
    assert.equal(hit.size,14);
  }
}
// A plain word still opens as a word, logical order.
{
  const segBox=meta.pages[0].find(b=>b.text==='יעל');
  const hit=wordAt(bytes,0,(segBox.box[0]+segBox.box[2])/2,(segBox.box[1]+segBox.box[3])/2);
  assert.equal(hit.logicalWord,'יעל');
  assert.equal(hit.isDate,false);
  assert.ok(hit.logicalLine.includes('יעל'),'logical line: '+hit.logicalLine);
}

// Find a target by scanning clicks along the known baselines, like a user.
function findHit(docBytes,page,want,baselines=meta.baselines){
  for(const baseline of baselines){
    for(let x=45;x<560;x+=8){
      const hit=wordAt(docBytes,page,x,baseline-5);
      if(hit&&hit.logicalWord===want)return hit;
    }
  }
  return null;
}
async function edit(docBytes,page,want,replacement,{del=false,line=false}={}){
  const hit=findHit(docBytes,page,want,page===0?meta.baselines:[120,156]);
  assert.ok(hit,`find ${want} on page ${page+1}`);
  const r=await replaceAtGeometry(docBytes,{
    page,box:line?hit.lineBox:hit.box,baseline:hit.baseline,size:hit.size,
    oldText:line?hit.logicalLine:hit.logicalWord,newText:replacement,
    delete:del,rtl:hit.rtlLine,
    fontBytes:fontSet.sans,fallbackBytes:fontSet.latin,fontSet,
  },readPdfText);
  assert.equal(r.ok,true,`edit ${want} -> ${replacement||'(delete)'}: ${r.reason}`);
  assert.equal(r.fontSize,14,'size preserved');
  assert.equal(r.shrunk,false,'never shrunk');
  return r.output;
}

// Nine edits in a row: dates, time, Hebrew date, word deletion, whole
// line deletion, re-editing changed text, second page, word after delete.
let work=bytes;
work=await edit(work,0,'06/10/2026','07/11/2027');            // 1
work=await edit(work,0,'6.10.26','15.12.2027');               // 2 longer, reflow
work=await edit(work,0,'18:30','09:05');                      // 3 time
work=await edit(work,0,'כ״ה תשרי תשפ״ז','א׳ חשוון תשפ״ח');    // 4 Hebrew date
work=await edit(work,0,'יעל','',{del:true});                  // 5 delete word
work=await edit(work,0,'שורה','',{del:true,line:true});       // 6 delete line
work=await edit(work,0,'07/11/2027','08/11/2027');            // 7 re-edit changed
work=await edit(work,1,'01/01/2027','02/02/2028');            // 8 page 2
work=await edit(work,0,'הרבט','כהן');                         // 9 after deletion

const pages=await readPdfText(work);
const all=norm(pages.join(' '));
for(const want of ['08/11/2027','15.12.2027','09:05','א׳חשווןתשפ״ח','כהן','02/02/2028',
                   '2026-10-06','6באוקטובר2026','2026-2027','שםהתלמיד','לומדת','שלום'])
  assert.ok(all.includes(norm(want)),'present: '+want+' in '+pages.join(' | '));
for(const gone of ['06/10/2026','07/11/2027','6.10.26','18:30','כ״התשריתשפ״ז',
                   'יעל','הרבט','שורהלמחיקה','01/01/2027'])
  assert.ok(!all.includes(norm(gone)),'gone: '+gone);

// Deleted word left no hole: neighbours on that baseline are one space apart.
{
  const d=new pdf.PDFDocument(work),p=d.loadPage(0),st=p.toStructuredText('preserve-images');
  const chars=[];
  st.walk({onChar(c,origin,font,size,quad){
    if(Math.abs(origin[1]-meta.baselines[6])<=2&&c.trim())
      chars.push({c,x:origin[0],size,box:[Math.min(quad[0],quad[2],quad[4],quad[6]),0,Math.max(quad[0],quad[2],quad[4],quad[6]),0]});
  }});
  st.destroy();p.destroy();d.destroy();
  chars.sort((a,b)=>a.x-b.x);
  assert.ok(chars.length>5,'line glyphs remain');
  for(const c of chars)assert.equal(c.size,14,'line size kept');
  let maxGap=0;
  for(let i=1;i<chars.length;i++)maxGap=Math.max(maxGap,chars[i].box[0]-chars[i-1].box[2]);
  assert.ok(maxGap<20,'no hole after deletion, max gap '+maxGap.toFixed(1));
}
await writeFile('/home/hatch/workspace/kav-pdf-qa/shots8/dates-after.png',render(work,0));
await writeFile('/home/hatch/workspace/kav-pdf-qa/shots8/dates-result.pdf',work);
console.log('PASS dates-delete-sequence: all formats recognised whole from any part, word+line deletion clean, 9 sequential edits verified in extraction');
