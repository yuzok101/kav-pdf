import * as pdf from 'mupdf';
import {gate,Refusal,stop,LIMITS,consume,hasDigitalSignature} from './engine.mjs';
const control=/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/gu;
export const textSafe=s=>s.replace(control,'\uFFFD');
export function inventory(bytes){
 const d=new pdf.PDFDocument(bytes);
 try{
  let editLimit=null,n;
  try{n=gate(d);}catch(e){if(!(e instanceof Refusal)||e.message!=='complex')throw e;editLimit=e.message;n=d.countPages();}
  // Attachments stay unopened. Only a bounded, already uncompressed metadata stream may be parsed.
  const t=d.getTrailer(),root=t.get('Root'),info=t.get('Info');
  if(d.wasRepaired()||d.countVersions()!==1||!t.get('Prev').isNull())stop('history');
  // Info may be absent entirely (our own sanitized output removes it):
  // that is a clean result, not a failure.
  const infoDict=info&&!info.isNull()?(info.isStream()?info:info.resolve()):null;
  const entries=['Title','Author','Subject','Keywords','Creator','Producer','CreationDate','ModDate','Trapped'].map(k=>{
   const v=infoDict?infoDict.get(k):null;
   return {key:k,present:!!v&&!v.isNull(),planned:true,value:v&&v.isString()?textSafe(v.asString().slice(0,240)):null};
  });
  const named=root&&!root.isNull()?root.get('Names','EmbeddedFiles'):null;let attachments=0,malformed=false;
  const pending=named&&!named.isNull()?[named]:[],refs=new Set();let visited=0;
  while(pending.length){const x=pending.pop();if(x.isNull())continue;
   if(++visited>LIMITS.objects){malformed=true;break;}
   if(x.isIndirect()){const id=x.asIndirect();if(refs.has(id)){malformed=true;continue;}refs.add(id);}
   if(!x.isDictionary()){malformed=true;continue;}
   const pairs=x.get('Names'), kids=x.get('Kids');
   if(!pairs.isNull()){if(!pairs.isArray()||pairs.length%2||pairs.length>2*LIMITS.objects){malformed=true;continue;}attachments+=pairs.length/2;}
   if(!kids.isNull()){if(!kids.isArray()||kids.length>LIMITS.objects){malformed=true;continue;}kids.forEach(v=>pending.push(v));}
  }
  const xmp=root&&!root.isNull()?root.get('Metadata'):null;let xmpXml=null;
  const length=xmp&&xmp.isStream()?xmp.get('Length'):null;
  if(xmp&&xmp.isStream()&&xmp.get('Subtype').asName()==='XML'&&xmp.get('Filter').isNull()&&length?.isNumber()&&length.asNumber()>0&&length.asNumber()<=65536){
   try{const body=consume(xmp.readRawStream());if(body.length===length.asNumber())xmpXml=new TextDecoder('utf-8',{fatal:true}).decode(body);}catch{/* optional inspection was not completed */}
  }
  const rootDict=root&&!root.isNull()?root.resolve():null;
  const jsNames=rootDict?rootDict.get('Names','JavaScript'):null;
  const openAction=rootDict?rootDict.get('OpenAction'):null;
  const javascript=!!((jsNames&&!jsNames.isNull())||(openAction&&!openAction.isNull())||(rootDict&&!rootDict.get('AA').isNull()));
  let signature=false;try{signature=hasDigitalSignature(bytes);}catch{}
  return {entries,documentId:!t.get('ID').isNull(),xmp:!!xmp&&!xmp.isNull(),xmpXml,namedAttachments:malformed?null:attachments,associatedFiles:!!rootDict&&!rootDict.get('AF').isNull(),javascript,signature,thumbPages:Array.from({length:n},(_,i)=>i).filter(i=>!d.findPage(i).get('Thumb').isNull()),editLimit};
 }finally{d.destroy();}
}
export function plainText(pages,selection){
 if(selection!==null&&(!Number.isInteger(selection)||!pages[selection]))stop('page-plan');
 const parts=[],limited=[];let chars=0;
 for(const [i,page] of pages.entries()){
  if(selection!==null&&i!==selection)continue;
  const lines=page.lines.map(l=>textSafe(l.text));
  if(!lines.length||!page.bounded||page.multi)limited.push(i+1);
  const body=lines.length?lines.join('\n'):'[לא נמצא טקסט קריא]';
  chars+=body.length;if(chars>100_000)stop('limit');
  parts.push(`עמוד ${i+1}\n\n${body}`);
 }
 return {text:parts.join('\n\n────────\n\n'),limited};
}
