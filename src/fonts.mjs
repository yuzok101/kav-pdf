// Local font library. Every font is free-licensed (SIL OFL 1.1, see
// public/licenses/Noto-Hebrew-OFL.txt) and loaded only when the user picks
// it, so the editor does not download the whole library up front.
// Commercial fonts (e.g. Arial, David, Times New Roman) are not included:
// they are not licensed for redistribution. When a document uses one, the
// editor keeps the original embedded font by default and only offers the
// closest library font with explicit user approval.
export const FONTS=[
 {id:'original',label:'כמו המקור (ברירת מחדל)'},
 {id:'sans',label:'נוטו סנס עברית — רגיל',file:'NotoSansHebrew-Regular.mjs',family:'Noto Sans Hebrew',weight:400,style:'sans'},
 {id:'sans-medium',label:'נוטו סנס עברית — בינוני',file:'NotoSansHebrew-Medium.mjs',family:'Noto Sans Hebrew',weight:500,style:'sans'},
 {id:'sans-semibold',label:'נוטו סנס עברית — חצי־מודגש',file:'NotoSansHebrew-SemiBold.mjs',family:'Noto Sans Hebrew',weight:600,style:'sans'},
 {id:'sans-bold',label:'נוטו סנס עברית — מודגש',file:'NotoSansHebrew-Bold.mjs',family:'Noto Sans Hebrew',weight:700,style:'sans'},
 {id:'sans-extrabold',label:'נוטו סנס עברית — מודגש מאוד',file:'NotoSansHebrew-ExtraBold.mjs',family:'Noto Sans Hebrew',weight:800,style:'sans'},
 {id:'sans-light',label:'נוטו סנס עברית — דק',file:'NotoSansHebrew-Light.mjs',family:'Noto Sans Hebrew',weight:300,style:'sans'},
 {id:'sans-condensed',label:'נוטו סנס עברית — צר',file:'NotoSansHebrew-Condensed.mjs',family:'Noto Sans Hebrew Condensed',weight:400,style:'sans'},
 {id:'sans-condensed-bold',label:'נוטו סנס עברית — צר מודגש',file:'NotoSansHebrew-CondensedBold.mjs',family:'Noto Sans Hebrew Condensed',weight:700,style:'sans'},
 {id:'serif',label:'נוטו סריף עברית — רגיל',file:'NotoSerifHebrew-Regular.mjs',family:'Noto Serif Hebrew',weight:400,style:'serif'},
 {id:'serif-medium',label:'נוטו סריף עברית — בינוני',file:'NotoSerifHebrew-Medium.mjs',family:'Noto Serif Hebrew',weight:500,style:'serif'},
 {id:'serif-bold',label:'נוטו סריף עברית — מודגש',file:'NotoSerifHebrew-Bold.mjs',family:'Noto Serif Hebrew',weight:700,style:'serif'},
 {id:'rashi',label:'נוטו רש״י — רגיל',file:'NotoRashiHebrew-Regular.mjs',family:'Noto Rashi Hebrew',weight:400,style:'rashi'},
 {id:'rashi-bold',label:'נוטו רש״י — מודגש',file:'NotoRashiHebrew-Bold.mjs',family:'Noto Rashi Hebrew',weight:700,style:'rashi'},
 {id:'latin-sans',label:'נוטו סנס לטינית — רגיל',file:'NotoSans-Regular.mjs',family:'Noto Sans',weight:400,style:'latin-sans'},
 {id:'latin-sans-bold',label:'נוטו סנס לטינית — מודגש',file:'NotoSans-Bold.mjs',family:'Noto Sans',weight:700,style:'latin-sans'},
 {id:'latin-serif',label:'נוטו סריף לטינית — רגיל',file:'NotoSerif-Regular.mjs',family:'Noto Serif',weight:400,style:'latin-serif'},
 {id:'latin-serif-bold',label:'נוטו סריף לטינית — מודגש',file:'NotoSerif-Bold.mjs',family:'Noto Serif',weight:700,style:'latin-serif'},
];
const modules={
 './fonts/NotoSansHebrew-Regular.mjs':()=>import('./fonts/NotoSansHebrew-Regular.mjs'),
 './fonts/NotoSansHebrew-Medium.mjs':()=>import('./fonts/NotoSansHebrew-Medium.mjs'),
 './fonts/NotoSansHebrew-SemiBold.mjs':()=>import('./fonts/NotoSansHebrew-SemiBold.mjs'),
 './fonts/NotoSansHebrew-Bold.mjs':()=>import('./fonts/NotoSansHebrew-Bold.mjs'),
 './fonts/NotoSansHebrew-ExtraBold.mjs':()=>import('./fonts/NotoSansHebrew-ExtraBold.mjs'),
 './fonts/NotoSansHebrew-Light.mjs':()=>import('./fonts/NotoSansHebrew-Light.mjs'),
 './fonts/NotoSansHebrew-Condensed.mjs':()=>import('./fonts/NotoSansHebrew-Condensed.mjs'),
 './fonts/NotoSansHebrew-CondensedBold.mjs':()=>import('./fonts/NotoSansHebrew-CondensedBold.mjs'),
 './fonts/NotoSerifHebrew-Regular.mjs':()=>import('./fonts/NotoSerifHebrew-Regular.mjs'),
 './fonts/NotoSerifHebrew-Medium.mjs':()=>import('./fonts/NotoSerifHebrew-Medium.mjs'),
 './fonts/NotoSerifHebrew-Bold.mjs':()=>import('./fonts/NotoSerifHebrew-Bold.mjs'),
 './fonts/NotoRashiHebrew-Regular.mjs':()=>import('./fonts/NotoRashiHebrew-Regular.mjs'),
 './fonts/NotoRashiHebrew-Bold.mjs':()=>import('./fonts/NotoRashiHebrew-Bold.mjs'),
 './fonts/NotoSans-Regular.mjs':()=>import('./fonts/NotoSans-Regular.mjs'),
 './fonts/NotoSans-Bold.mjs':()=>import('./fonts/NotoSans-Bold.mjs'),
 './fonts/NotoSerif-Regular.mjs':()=>import('./fonts/NotoSerif-Regular.mjs'),
 './fonts/NotoSerif-Bold.mjs':()=>import('./fonts/NotoSerif-Bold.mjs')
};
const cache=new Map();
export async function fontBytes(id){
  const entry=FONTS.find(f=>f.id===id&&f.file);
  if(!entry)return null;
  if(cache.has(id))return cache.get(id);
  const loader=modules['./fonts/'+entry.file];
  if(!loader)return null;
  const b64=(await loader()).default;
  const bytes=Uint8Array.from(atob(b64),c=>c.charCodeAt(0));
  cache.set(id,bytes);
  return bytes;
}
// Companion Latin/digits font for a Hebrew library font (the Hebrew Noto
// subsets have no digits or Latin letters).
export function latinCompanion(id){
  const entry=FONTS.find(f=>f.id===id);
  if(!entry)return 'latin-sans';
  const bold=(entry.weight??400)>=600;
  return entry.style==='serif'||entry.style==='latin-serif'?(bold?'latin-serif-bold':'latin-serif'):(bold?'latin-sans-bold':'latin-sans');
}
// Closest library font for a document font name, used only as a suggestion
// the user must approve — never applied silently.
export function closestFont(baseFontName=''){
  const name=String(baseFontName).toLowerCase();
  const bold=/bold|black|heavy/.test(name);
  if(/rashi/.test(name))return bold?'rashi-bold':'rashi';
  if(/serif|times|david|frank|garamond|georgia|book/.test(name))return bold?'serif-bold':'serif';
  if(/condensed|narrow/.test(name))return bold?'sans-condensed-bold':'sans-condensed';
  return bold?'sans-bold':'sans';
}
