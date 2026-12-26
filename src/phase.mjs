export const advanced=import.meta.env?.MODE!=='core';
const extensions=new Set(['rotate','blank','duplicate','stamp']);
export const allowedKind=kind=>advanced||!extensions.has(kind);
export const stampNames=Object.freeze({'received':'התקבל','paid':'שולם','approved':'אושר'});
export function stampText(kind,date){
 if(!Object.hasOwn(stampNames,kind)||typeof date!=='string'||!/^\d{4}-\d{2}-\d{2}$/u.test(date)||date.startsWith('0000'))return null;
 const d=new Date(date+'T00:00:00Z');if(!Number.isFinite(+d)||d.toISOString().slice(0,10)!==date)return null;
 return `${date} ${stampNames[kind]}`;
}
