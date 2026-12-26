import {stop} from './engine.mjs';
const ref=x=>x.isIndirect()?x.asIndirect():null;
const lens={XYZ:5,Fit:2,FitH:3,FitV:3,FitR:6,FitB:2,FitBH:3,FitBV:3};
const text=s=>s.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/gu,'\uFFFD');
export function readOutlines(d){
 const outlines=d.getTrailer().get('Root','Outlines');if(outlines.isNull())return {entries:[],complete:true,present:false};
 const pages=new Map(Array.from({length:d.countPages()},(_,n)=>[ref(d.findPage(n)),n]));
 const seen=new Set(),entries=[];let complete=true;
 const walk=(x,depth)=>{
  if(depth>12){complete=false;return;}
  for(let p=x;!p.isNull();p=p.get('Next')){
   const id=ref(p);if(entries.length>=120||id===null||seen.has(id)||!p.isDictionary()){complete=false;return;}
   seen.add(id);const title=p.get('Title'),raw=title.isString()?title.asString():null;
   const display=raw===null?null:text(raw.slice(0,180));
   const action=p.get('A'),direct=p.get('Dest');
   const loc=action.isNull()?direct:direct.isNull()&&action.get('S').asName()==='GoTo'&&action.get('Next').isNull()?action.get('D'):d.newNull();
   const len=loc.isArray()?loc.length:0,mode=len>=2?loc.get(1).asName():null;
   const args=[];let simple=len>=2&&len===lens[mode]&&raw!==null&&display===raw;
   if(simple)for(let i=2;i<len;i++){
    const o=loc.get(i);if(o.isIndirect()||(!o.isNull()&&(!o.isNumber()||!Number.isFinite(o.asNumber())))){simple=false;break;}
    args.push(o.isNull()?null:o.asNumber());
   }
   const page=simple?(pages.get(ref(loc.get(0)))??null):null;
   entries.push({title:display,depth,page,mode:simple?mode:null,args:simple?args:[]});
   const child=p.get('First');if(!child.isNull())walk(child,depth+1);
  }
 };
 walk(outlines.get('First'),0);return {entries,complete,present:true};
}
export function remapOutlines(outlines,order){
 if(!outlines.complete||outlines.entries.some(x=>x.page===null||!order.includes(x.page)))stop('outline-target');
 return outlines.entries.map(x=>({...x,page:order.indexOf(x.page)}));
}
