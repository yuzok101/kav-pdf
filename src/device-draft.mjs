// Saved draft, encrypted at rest on the device.
// The document bytes are stored only as AES-GCM ciphertext in IndexedDB.
// The key is a non-extractable WebCrypto key kept in the same database as a
// CryptoKey object (never as raw bytes), so the stored record alone contains
// no readable document text. Anyone using the same browser profile can still
// open the draft through this app — that is stated in the UI.
const DB='hebrew-pdf-local-draft-v1', STORE='draft', KEY='one', KEY_ID='key';
export const DAY=24*60*60*1000;
const exactId=x=>typeof x==='string'&&/^[a-f0-9-]{36}$/u.test(x);
const saneHeader=r=>r&&r.schema===2&&exactId(r.version)&&exactId(r.documentId)&&Number.isSafeInteger(r.savedAt)&&r.expiresAt===r.savedAt+DAY
 &&r.iv instanceof Uint8Array&&r.iv.byteLength===12&&r.cipher instanceof Uint8Array&&r.cipher.byteLength>28;
const metadata=r=>({version:r.version,documentId:r.documentId,savedAt:r.savedAt,expiresAt:r.expiresAt});
const isKey=k=>typeof CryptoKey!=='undefined'&&k instanceof CryptoKey&&k.extractable===false&&k.algorithm?.name==='AES-GCM';
async function database(){
 // Always ensure the store exists: a read-only status check on a fresh
 // profile must not leave behind an empty database that later saves fail on.
 return new Promise((resolve,reject)=>{
  if(!globalThis.indexedDB){reject(Error('storage'));return;}
  const open=version=>{
   const r=version?indexedDB.open(DB,version):indexedDB.open(DB,1);
   let done=false;
   const fail=()=>{if(!done){done=true;reject(Error('storage'));}};
   r.onupgradeneeded=()=>{if(!r.result.objectStoreNames.contains(STORE))r.result.createObjectStore(STORE);};
   r.onerror=fail;r.onblocked=fail;
   r.onsuccess=()=>{
    const d=r.result;if(done){d.close();return;}
    if(!d.objectStoreNames.contains(STORE)){const v=d.version+1;d.close();open(v);return;}
    done=true;d.onversionchange=()=>d.close();resolve(d);
   };
  };
  open(0);
 });
}
// work(store, finish) runs inside one readwrite transaction; finish(result)
// sets the value resolved on transaction complete. All IndexedDB requests
// must be issued synchronously from work or from request callbacks.
async function transaction(create,work){
 const d=await database();
 try{return await new Promise((resolve,reject)=>{
  const t=d.transaction(STORE,'readwrite');let result;
  t.onerror=()=>reject(Error('storage'));t.onabort=()=>reject(Error('storage'));t.oncomplete=()=>resolve(result);
  try{work(t.objectStore(STORE),v=>{result=v;});}catch{t.abort();}
 });}finally{d.close();}
}
function readBoth(create,fn){
 return transaction(create,(s,finish)=>{
  const out={};let pending=2;
  const step=()=>{if(--pending===0)finish(fn(s,out.record,out.key));};
  const q=s.get(KEY);q.onsuccess=()=>{out.record=q.result;step();};
  const k=s.get(KEY_ID);k.onsuccess=()=>{out.key=k.result;step();};
 });
}
// Classifies a stored record. Legacy schema-1 records (plaintext bytes) and
// anything malformed are deleted on sight, never opened.
function classify(s,r,now){
 if(r===undefined)return {status:'absent'};
 if(!saneHeader(r)){s.delete(KEY);s.delete(KEY_ID);return {status:'invalid'};}
 if(r.expiresAt<=now){s.delete(KEY);s.delete(KEY_ID);return {status:'expired'};}
 return {status:'present',meta:metadata(r)};
}
export const draftStatus=()=>readBoth(false,(s,r)=>classify(s,r,Date.now()));
function pack(draft){
 const head=new TextEncoder().encode(JSON.stringify({baseHash:draft.baseHash,workHash:draft.workHash,ids:draft.ids,name:typeof draft.name==='string'?draft.name.slice(0,180):'',originalLength:draft.original.byteLength,workingLength:draft.working.byteLength}));
 const out=new Uint8Array(4+head.byteLength+draft.original.byteLength+draft.working.byteLength);
 new DataView(out.buffer).setUint32(0,head.byteLength);
 out.set(head,4);out.set(draft.original,4+head.byteLength);out.set(draft.working,4+head.byteLength+draft.original.byteLength);
 return out;
}
function unpack(bytes){
 if(bytes.byteLength<5)throw Error('storage');
 const headLength=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength).getUint32(0);
 if(4+headLength>bytes.byteLength)throw Error('storage');
 const head=JSON.parse(new TextDecoder().decode(bytes.subarray(4,4+headLength)));
 const start=4+headLength;
 if(!Number.isSafeInteger(head.originalLength)||!Number.isSafeInteger(head.workingLength)
  ||head.originalLength<0||head.workingLength<0||start+head.originalLength+head.workingLength!==bytes.byteLength)throw Error('storage');
 return {baseHash:head.baseHash,workHash:head.workHash,ids:head.ids,name:typeof head.name==='string'?head.name.slice(0,180):'',
  original:bytes.slice(start,start+head.originalLength),
  working:bytes.slice(start+head.originalLength)};
}
export async function loadDraft(version){
 const raw=await readBoth(false,(s,r,key)=>({check:classify(s,r,Date.now()),record:r,key}));
 if(raw.check.status!=='present')return raw.check;
 if(raw.check.meta.version!==version)return {status:'conflict',meta:raw.check.meta};
 if(!isKey(raw.key))throw Error('storage');
 const plain=await crypto.subtle.decrypt(
  {name:'AES-GCM',iv:raw.record.iv,additionalData:new TextEncoder().encode(raw.record.version)},
  raw.key,raw.record.cipher);
 return {...raw.check,record:{...metadata(raw.record),...unpack(new Uint8Array(plain))}};
}
export async function saveDraft(draft,expected){
 const existing=await readBoth(false,(s,r,key)=>({check:classify(s,r,Date.now()),key}));
 const actual=existing.check.meta?.version??null;
 if(actual!==expected)return {status:'conflict',meta:existing.check.meta};
 const key=isKey(existing.key)?existing.key
  :await crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt']);
 const now=Date.now(),version=crypto.randomUUID(),iv=crypto.getRandomValues(new Uint8Array(12));
 const cipher=new Uint8Array(await crypto.subtle.encrypt(
  {name:'AES-GCM',iv,additionalData:new TextEncoder().encode(version)},key,pack(draft)));
 const saved={schema:2,version,documentId:draft.documentId,savedAt:now,expiresAt:now+DAY,iv,cipher};
 return transaction(true,(s,finish)=>{
  const q=s.get(KEY);
  q.onsuccess=()=>{
   const check=classify(s,q.result,Date.now()),current=check.meta?.version??null;
   if(current!==expected){finish({status:'conflict',meta:check.meta});return;}
   s.put(saved,KEY);s.put(key,KEY_ID);
   finish({status:'saved',meta:metadata(saved)});
  };
 });
}
export const removeDraft=version=>readBoth(false,(s,r)=>{
 const check=classify(s,r,Date.now());if(check.status!=='present')return check;
 if(check.meta.version!==version)return {status:'conflict',meta:check.meta};
 s.delete(KEY);s.delete(KEY_ID);return {status:'deleted'};
});
export async function fingerprint(bytes){
 const d=await crypto.subtle.digest('SHA-256',bytes);return Array.from(new Uint8Array(d),x=>x.toString(16).padStart(2,'0')).join('');
}
