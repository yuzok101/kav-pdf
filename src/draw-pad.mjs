// The signature-like drawing exists only in this live page. Nothing is read
// from the PDF or stored for use in the next document.
export function setupPad(canvas,notice,onChange){
  const ctx=canvas.getContext('2d'), w=canvas.width,h=canvas.height;
  let strokes=[],draft=null,pressed=false,cursor=[.5,.5],keyboard=false;
  const clamp=x=>Math.min(1,Math.max(0,x));
  function paint(){
    ctx.clearRect(0,0,w,h);ctx.strokeStyle='#194350';ctx.lineWidth=2;ctx.lineCap='round';ctx.lineJoin='round';
    for(const line of [...strokes,...(draft?[draft]:[])]){ctx.beginPath();line.forEach(([x,y],i)=>i?ctx.lineTo(x*w,y*h):ctx.moveTo(x*w,y*h));ctx.stroke();}
    if(keyboard){ctx.strokeStyle='#bc2e3f';ctx.lineWidth=1;ctx.strokeRect(cursor[0]*w-3,cursor[1]*h-3,6,6);}
  }
  function announce(){notice.textContent=`${strokes.length} קווים שמורים לבדיקה הנוכחית.`;}
  function position(e){const r=canvas.getBoundingClientRect();return [clamp((e.clientX-r.x)/r.width),clamp((e.clientY-r.y)/r.height)];}
  function end(){const yes=draft?.length>=2;if(yes)strokes.push(draft);draft=null;pressed=false;paint();if(yes){announce();onChange();}}
  canvas.addEventListener('pointerdown',e=>{if(e.button!==0||draft||strokes.length>=32)return;canvas.setPointerCapture(e.pointerId);keyboard=false;cursor=position(e);draft=[cursor];pressed=true;paint();});
  canvas.addEventListener('pointermove',e=>{if(!pressed||!draft)return;const p=position(e);if(draft.length<120)draft.push(p);paint();});
  canvas.addEventListener('pointerup',()=>{if(pressed)end();});
  canvas.addEventListener('pointercancel',()=>{draft=null;pressed=false;paint();});
  canvas.addEventListener('focus',()=>{keyboard=true;paint();});
  canvas.addEventListener('blur',()=>{if(keyboard&&draft)end();keyboard=false;paint();});
  canvas.addEventListener('keydown',e=>{
    if(pressed)return;
    const delta={ArrowLeft:[-.05,0],ArrowRight:[.05,0],ArrowUp:[0,-.08],ArrowDown:[0,.08]}[e.key];
    if(delta){e.preventDefault();cursor=cursor.map((v,i)=>clamp(v+delta[i]));if(draft&&draft.length<120)draft.push(cursor);paint();return;}
    if(e.code==='Space'){e.preventDefault();if(e.repeat)return;if(draft)end();else if(strokes.length<32){draft=[cursor];notice.textContent='העט למטה. אפשר לצייר בחיצים.';}}
    if(e.key==='Escape'&&draft){e.preventDefault();end();}
  });
  return {get:()=>strokes.map(line=>line.map(pt=>[...pt])),clear(){strokes=[];draft=null;pressed=false;announce();paint();onChange();},undo(){strokes.pop();announce();paint();onChange();}};
}
