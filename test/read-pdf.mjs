import {getDocument} from 'pdfjs-dist/legacy/build/pdf.mjs';
export async function readPdfText(data){
  const task=getDocument({data:Uint8Array.from(data),disableFontFace:true,useSystemFonts:false,isEvalSupported:false,verbosity:0});
  try {const doc=await task.promise;return await Promise.all(Array.from({length:doc.numPages},async(_,i)=>(await (await doc.getPage(i+1)).getTextContent()).items.map(x=>(x.str??'')+(x.hasEOL?'\n':'')).join('')));}
  finally{await task.destroy();}
}
