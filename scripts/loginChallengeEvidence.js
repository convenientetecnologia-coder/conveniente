'use strict';
// Observation only: an URL or an empty CAPTCHA container is never proof.
function inspect() {
 const host=location.hostname;
 const account=/^(?:(?:www|web|m|mbasic)\.)?(?:facebook|messenger)\.com$/i.test(host);
 const provider=/^(?:www\.)?(?:fbsbx\.com|google\.com|recaptcha\.net)$/i.test(host);
 if(!provider&&!account)return null;
 const visible=el=>{
  if(!el?.isConnected)return false;
  for(let n=el;n;n=n.parentElement){const s=getComputedStyle(n);if(n.hidden||n.hasAttribute('inert')||n.getAttribute('aria-hidden')==='true'||s.display==='none'||s.visibility==='hidden'||Number(s.opacity)===0)return false;}
  const r=el.getBoundingClientRect();
  if(!(r.width>2&&r.height>2&&r.bottom>0&&r.right>0&&r.top<innerHeight&&r.left<innerWidth))return false;
  const hit=document.elementFromPoint(Math.max(0,Math.min(innerWidth-1,r.left+r.width/2)),Math.max(0,Math.min(innerHeight-1,r.top+r.height/2)));
  return !!hit&&(hit===el||el.contains(hit));
 };
 const norm=t=>String(t||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
 const text=norm(document.body?.innerText);
 if(account&&[...document.querySelectorAll('[role="grid"],[role="feed"]')].some(visible))return null;
 const checkbox=[...document.querySelectorAll('#recaptcha-anchor,[role="checkbox"],input[type="checkbox"]')].find(visible);
 const robot=/nao sou um robo|i.m not a robot|no soy un robot/;
 if(checkbox&&robot.test(text))return {kind:'recaptcha',reason:'visible_recaptcha_challenge',control:'checkbox'};
 const instructions=[...document.querySelectorAll('.rc-imageselect-instructions,[id*="rc-imageselect"]')].find(visible);
 const images=[...document.querySelectorAll('.rc-imageselect-tile,img')].some(visible);
 if(provider&&instructions&&images&&/selecione|select all|selec.*imagens|clique.*imagens/.test(norm(instructions.innerText)))return {kind:'recaptcha',reason:'visible_recaptcha_challenge',control:'image_grid'};
 const image=[...document.querySelectorAll('img[src*="/captcha/tfbimage/"]')].find(visible);
 const input=[...document.querySelectorAll('input[type="text"]')].find(visible);
 if(account&&image&&input&&/digite o texto da imagem|type the text from the image|enter the text from the image/.test(text))return {kind:'captcha',reason:'visible_recaptcha_challenge',control:'image_text'};
 return null;
}
async function read(page) {
 const proof=await page.evaluate(inspect);if(proof)return proof;
 let surface;try{surface=new URL(page.url())}catch{return null}
 if(!/^(?:(?:www|web|m|mbasic)\.)?(?:facebook|messenger)\.com$/i.test(surface.hostname))return null;
 if(await page.evaluate(()=>[...document.querySelectorAll('[role="grid"],[role="feed"]')].some(e=>{const r=e.getBoundingClientRect(),s=getComputedStyle(e);return r.width>2&&r.height>2&&s.display!=='none'&&s.visibility!=='hidden'})))return null;
 for(const frame of page.frames?.()||[]){
  if(frame===page.mainFrame?.())continue;
  let url;try{url=new URL(frame.url())}catch{continue}
  if(!/^(?:www\.)?(?:fbsbx\.com|google\.com|recaptcha\.net)$/i.test(url.hostname)||url.searchParams.get('size')==='invisible')continue;
  let visible=true;
  for(let child=frame;child.parentFrame?.();child=child.parentFrame()){
   const el=await child.frameElement();
   try{if(!el||!await el.evaluate(e=>{
    if(!e.isConnected)return false;
    for(let n=e;n;n=n.parentElement){const s=getComputedStyle(n);if(n.hidden||n.hasAttribute('inert')||n.getAttribute('aria-hidden')==='true'||s.display==='none'||s.visibility==='hidden'||Number(s.opacity)===0)return false;}
    const r=e.getBoundingClientRect();if(!(r.width>=30&&r.height>=30&&r.bottom>0&&r.right>0&&r.top<innerHeight&&r.left<innerWidth))return false;
    const hit=document.elementFromPoint(Math.max(0,Math.min(innerWidth-1,r.left+r.width/2)),Math.max(0,Math.min(innerHeight-1,r.top+r.height/2)));
    return !!hit&&(hit===e||e.contains(hit));
   })){visible=false;break;}}finally{await el?.dispose();}
  }
  if(!visible)continue;
  const observed=await frame.evaluate(inspect);
  if(observed)return {...observed,path:surface.pathname,frameOrigin:url.origin,framePath:url.pathname,nested:true};
 }
 return null;
}
module.exports={inspect,read};
