const word=/[\p{L}\p{M}\p{N}_]/u;
const strip=s=>s.normalize('NFD').replace(/\p{M}/gu,'').normalize('NFC');
export function localSearch(pages, phrase, mode){
 if(typeof phrase!=='string'||phrase.trim()!==phrase||!phrase.length||phrase.length>80||/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(phrase)||!['exact','partial','unpointed'].includes(mode))return null;
 const x=mode==='unpointed'?strip(phrase):phrase;
 if(!x.length)return null;
 function match(s){
  for(let i=s.indexOf(x);i!==-1;i=s.indexOf(x,i+x.length)){
    if(mode==='partial'||(!word.test(s[i-1]??'')&&!word.test(s[i+x.length]??'')))return true;
  }return false;
 }
 const matches=[];let limited=false;
 for(const [p,page] of pages.entries()){
  if(!page.bounded||!page.text)limited=true;
  for(const l of page.lines){
   const raw=l.text;const normalized=mode==='unpointed'?strip(raw):raw;if(!match(normalized))continue;
   if(matches.length>=35){limited=true;break;}
   const complete=raw.length<=240;
   matches.push({page:p,text:raw.slice(0,240),complete,whole:mode==='exact'&&complete&&raw===phrase&&page.bounded});
  }
 }
 return {matches,limited,hasText:pages.some(p=>p.text)};
}
