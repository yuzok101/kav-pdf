const DB='hebrew-pdf-local-draft-v1', STORE='draft', KEY='one';
export const DAY=24*60*60*1000;
const exactId=x=>typeof x==='string'&&/^[a-f0-9-]{36}$/u.test(x);
const saneHeader=r=>r&&r.schema===1&&exactId(r.version)&&exactId(r.documentId)&&Number.isSafeInteger(r.savedAt)&&r.expiresAt===r.savedAt+DAY;
const metadata=r=>({version:r.version,documentId:r.documentId,savedAt:r.savedAt,expiresAt:r.expiresAt});
async function database(create){
 return new Promise((resolve,reject)=>{
  if(!globalThis.indexedDB){reject(Error('storage'));return;}
  const r=indexedDB.open(DB,1);let absent=false,done=false;
  const fail=()=>{if(!done){done=true;reject(Error('storage'));}};
  r.onupgradeneeded=()=>{if(!create){absent=true;r.transaction.abort();}else r.result.createObjectStore(STORE);};
  r.onerror=()=>{if(!done){done=true;if(absent)resolve(null);else reject(Error('storage'));}};
  r.onblocked=fail;
  r.onsuccess=()=>{const d=r.result;if(done){d.close();return;}done=true;d.onversionchange=()=>d.close();resolve(d);};
 });
}
async function transaction(create,fn){
 const d=await database(create);if(!d)return {status:'absent'};
 try{return await new Promise((resolve,reject)=>{
  const t=d.transaction(STORE,'readwrite');const s=t.objectStore(STORE),q=s.get(KEY);let result;
  t.onerror=()=>reject(Error('storage'));t.onabort=()=>reject(Error('storage'));t.oncomplete=()=>resolve(result);
  q.onsuccess=()=>{try{result=fn(s,q.result);}catch{t.abort();}};
 });}finally{d.close();}
}
function current(s,r,now){
 if(r===undefined)return {status:'absent'};
 if(!saneHeader(r)){s.delete(KEY);return {status:'invalid'};}
 if(r.expiresAt<=now){s.delete(KEY);return {status:'expired'};}
 return {status:'present',meta:metadata(r)};
}
export const draftStatus=()=>transaction(false,(s,r)=>current(s,r,Date.now()));
export const loadDraft=version=>transaction(false,(s,r)=>{
 const check=current(s,r,Date.now());if(check.status!=='present')return check;
 if(check.meta.version!==version)return {status:'conflict',meta:check.meta};
 return {...check,record:r};
});
export const saveDraft=(draft,expected)=>transaction(true,(s,r)=>{
 const now=Date.now(),check=current(s,r,now), actual=check.meta?.version??null;
 if(actual!==expected)return {status:'conflict',meta:check.meta};
 const saved={...draft,schema:1,version:crypto.randomUUID(),savedAt:now,expiresAt:now+DAY};
 s.put(saved,KEY);return {status:'saved',meta:metadata(saved)};
});
export const removeDraft=version=>transaction(false,(s,r)=>{
 const check=current(s,r,Date.now());if(check.status!=='present')return check;
 if(check.meta.version!==version)return {status:'conflict',meta:check.meta};
 s.delete(KEY);return {status:'deleted'};
});
export async function fingerprint(bytes){
 const d=await crypto.subtle.digest('SHA-256',bytes);return Array.from(new Uint8Array(d),x=>x.toString(16).padStart(2,'0')).join('');
}
