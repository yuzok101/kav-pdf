import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
// Subresource Integrity for the built local assets referenced from HTML:
// the browser refuses a script/style whose bytes do not match the hash
// baked into the page at build time.
const sri={
 name:'sri-local-assets',
 writeBundle(options,bundle){
  const dir=options.dir,hashes=new Map();
  for(const name of Object.keys(bundle)){
   if(!/\.(?:js|mjs|css)$/.test(name))continue;
   hashes.set(name,'sha384-'+createHash('sha384').update(readFileSync(join(dir,name))).digest('base64'));
  }
  for(const name of Object.keys(bundle)){
   if(!/\.html$/.test(name))continue;
   const file=join(dir,name);
   // boot-watchdog.js ships from public/ unhashed; hash the copied file
   // so its <script> tag gets SRI like every bundled asset.
   try{hashes.set('boot-watchdog.js','sha384-'+createHash('sha384').update(readFileSync(join(dir,'boot-watchdog.js'))).digest('base64'));}catch{}
   writeFileSync(file,readFileSync(file,'utf8').replace(/ crossorigin(?=[ >])/g,'').replace(
    /(<script\b[^>]*?\bsrc=")(\.\/|\/)?(boot-watchdog\.js)(")/g,
    (m,pre,dot,path,post)=>{const hash=hashes.get(path);return hash?`${pre}${dot??''}${path}${post} integrity="${hash}"`:m;}).replace(
    /(<(?:script|link)\b[^>]*?\b(?:src|href)=")(\.\/)?(assets\/[^"]+)(")/g,
    (m,pre,dot,path,post)=>{
     const hash=hashes.get(path);
     return hash?`${pre}${dot??''}${path}${post} integrity="${hash}"`:m;
    }));
  }
 },
};
export default {base:'./',worker:{format:'es'},assetsInlineLimit:12000,plugins:[sri],build:{target:'esnext',rollupOptions:{input:{editor:'index.html',source:'source.html'}}}};
