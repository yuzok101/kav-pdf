const rdf='http://www.w3.org/1999/02/22-rdf-syntax-ns#', dc='http://purl.org/dc/elements/1.1/', pdf='http://ns.adobe.com/pdf/1.3/', xmp='http://ns.adobe.com/xap/1.0/';
const fields={Title:[dc,'title'],Author:[dc,'creator'],Subject:[dc,'description'],Keywords:[pdf,'Keywords'],Creator:[xmp,'CreatorTool']};
const controls=/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/gu;
const equals=(a,b)=>a.namespaceURI===b[0]&&a.localName===b[1];
export function knownXmp(xml){
 if(typeof xml!=='string'||xml.length>65536||/<!\s*(?:DOCTYPE|ENTITY)\b|<\?xml-stylesheet\b/iu.test(xml))return null;
 // The parsed tree is never inserted into the document. Only bounded text is returned.
 const d=new DOMParser().parseFromString(xml,'application/xml');
 if(d.doctype||d.getElementsByTagNameNS('*','parsererror').length)return null;
 const roots=[...d.getElementsByTagNameNS(rdf,'RDF')];
 if(roots.length!==1)return null;
 const rootsChildren=[...roots[0].children];
 const descriptions=rootsChildren.filter(x=>equals(x,[rdf,'Description']));
 if(!descriptions.length||descriptions.length>64||d.getElementsByTagName('*').length>750)return null;
 const props=descriptions.flatMap(el=>[...el.children,...[...el.attributes].filter(a=>a.namespaceURI!=='http://www.w3.org/2000/xmlns/'&&!equals(a,[rdf,'about']))]);
 const known=Object.values(fields);
 return {extra:rootsChildren.length!==descriptions.length||props.some(p=>!known.some(k=>equals(p,k))),entries:Object.entries(fields).map(([key,name])=>{
  const rows=props.filter(p=>equals(p,name));let value=null;
  if(rows.length===1){
   const p=rows[0];
   if(p.nodeType===2)value=p.value;
   else if(!p.children.length&&!p.hasAttributeNS(rdf,'resource'))value=p.textContent;
   else if(p.children.length===1&&['Alt','Bag','Seq'].some(k=>equals(p.children[0],[rdf,k]))){
    const li=[...p.children[0].children];if(li.length&&li.length<=10&&li.every(x=>equals(x,[rdf,'li'])&&!x.children.length&&!x.hasAttributeNS(rdf,'resource')))value=li.map(x=>x.textContent.trim()).join(' · ');
   }
  }
  return {key,planned:true,present:rows.length>0,value:value?.slice(0,240).replace(controls,'\uFFFD')??null};
 })};
}
