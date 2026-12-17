'use strict';
// Read-only proof of a painted challenge. A URL or an invisible analytics
// widget alone cannot classify an account. No click or solver is used here.
function inspect() {
 if(!/^(?:(?:www|web|m|mbasic)\.)?(?:facebook|messenger)\.com$/i.test(location.hostname))return null;
 if(!/^\/(?:login(?:\.php)?|checkpoint|two_step_verification|auth_platform)(?:\/|$)/i.test(location.pathname))return null;
 const visible=el=>{
  if(!el?.isConnected)return false;
  for(let node=el;node;node=node.parentElement){
   const style=getComputedStyle(node);
   if(node.hidden||node.hasAttribute('inert')||node.getAttribute('aria-hidden')==='true'||style.display==='none'||style.visibility==='hidden'||Number(style.opacity)===0)return false;
  }
  const rect=el.getBoundingClientRect();return rect.width>=30&&rect.height>=30;
 };
 for(const frame of document.querySelectorAll('iframe')){
  if(!visible(frame))continue;
  let url;try{url=new URL(frame.src,location.href)}catch{continue}
  const facebookFrame=/^(?:www\.)?fbsbx\.com$/i.test(url.hostname)&&/^\/captcha\/recaptcha\/iframe(?:\/|$)/i.test(url.pathname);
  const googleFrame=/^(?:(?:www|www\.recaptcha)\.)?(?:google\.com|recaptcha\.net)$/i.test(url.hostname)&&/^\/recaptcha\/(?:enterprise|api2)\/(?:anchor|bframe)(?:\/|$)/i.test(url.pathname)&&url.searchParams.get('size')!=='invisible';
  if(facebookFrame||googleFrame)return {kind:'recaptcha',reason:'visible_recaptcha_challenge',path:location.pathname,frameOrigin:url.origin,framePath:url.pathname};
 }
 return null;
}
async function read(page) {
 const proof=await page.evaluate(inspect);
 if(proof)return proof;
 let surface;try{surface=new URL(page.url())}catch{return null}
 if(!/^(?:(?:www|web|m|mbasic)\.)?(?:facebook|messenger)\.com$/i.test(surface.hostname)||
    !/^\/(?:login(?:\.php)?|checkpoint|two_step_verification|auth_platform)(?:\/|$)/i.test(surface.pathname))return null;
 for(const frame of page.frames?.()||[]){
  let url;try{url=new URL(frame.url())}catch{continue}
  const facebookFrame=/^(?:www\.)?fbsbx\.com$/i.test(url.hostname)&&/^\/captcha\/recaptcha\/iframe(?:\/|$)/i.test(url.pathname);
  const googleFrame=/^(?:www\.)?(?:google\.com|recaptcha\.net)$/i.test(url.hostname)&&/^\/recaptcha\/(?:enterprise|api2)\/(?:anchor|bframe)(?:\/|$)/i.test(url.pathname)&&url.searchParams.get('size')!=='invisible';
  if(!facebookFrame&&!googleFrame)continue;
  let visible=true;
  // Facebook can put the challenge below common/referer_frame.php. Verify
  // each owner frame is painted, rather than trusting any subframe URL.
  for(let child=frame;child.parentFrame?.();child=child.parentFrame()){
   const element=await child.frameElement();
   try{
    if(!element||!await element.evaluate(el=>{
     if(!el.isConnected)return false;
     for(let n=el;n;n=n.parentElement){const s=getComputedStyle(n);if(n.hidden||n.hasAttribute('inert')||n.getAttribute('aria-hidden')==='true'||s.display==='none'||s.visibility==='hidden'||Number(s.opacity)===0)return false;}
     const r=el.getBoundingClientRect();return r.width>=30&&r.height>=30;
    })){visible=false;break;}
   }finally{await element?.dispose();}
  }
  if(visible)return {kind:'recaptcha',reason:'visible_recaptcha_challenge',path:surface.pathname,frameOrigin:url.origin,framePath:url.pathname,nested:true};
 }
 return null;
}
module.exports={inspect,read};
