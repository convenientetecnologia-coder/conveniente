'use strict';
// Explicit operator inspection. No navigation, clicks, credentials or flag
// changes; capture only under the current healthy chair. Nothing is archived.
async function inspect({browser,summaryOnly=false,allowDirectHuman=false,assertHealthy=require('./interactionLease').assert}){
 if(!browser?.isConnected?.())return {ok:false,error:'inspection_browser_closed'};
 const session=browser.__ctVirtusProxy;
 const cadastro=browser.__ctCadastroProxy;
 const capture=async()=>{
  const pages=await browser.pages(),page=pages.find(p=>/facebook\.com\/messages|messenger\.com/.test(p.url()))||pages.find(p=>/facebook\.com/.test(p.url()));
  if(!page)return {ok:false,error:'inspection_page_missing'};
  assertHealthy(page);
  if(summaryOnly){
   const challenge=await require('./loginChallengeEvidence').read(page);
   const security=await page.evaluate(require('./accountSecurityGate').inspect);
   assertHealthy(page);
   return {ok:true,inspection:true,at:Date.now(),observed:{path:new URL(page.url()).pathname,challenge,security}};
  }
  const observed=await page.evaluate(()=>{
   const visible=e=>{const r=e.getBoundingClientRect(),s=getComputedStyle(e);return r.width>2&&r.height>2&&s.display!=='none'&&s.visibility!=='hidden'};
   return {path:location.pathname,readyState:document.readyState,online:navigator.onLine,title:document.title,viewport:{width:innerWidth,height:innerHeight,dpr:devicePixelRatio},text:String(document.body?.innerText||'').slice(0,10000),
    buttons:[...document.querySelectorAll('button,[role="button"]')].filter(visible).slice(0,40).map(e=>({label:(e.getAttribute('aria-label')||e.innerText||'').slice(0,160),disabled:e.disabled===true||e.getAttribute('aria-disabled')==='true'})),
    inputs:[...document.querySelectorAll('input')].filter(visible).slice(0,12).map(e=>({type:e.type,placeholder:e.placeholder,disabled:e.disabled})),
    frames:[...document.querySelectorAll('iframe')].filter(visible).slice(0,12).map(e=>{
      let url;try{url=new URL(e.src,location.href)}catch{return {unknown:true}}
      const rect=e.getBoundingClientRect();return {origin:url.origin,path:url.pathname,width:Math.round(rect.width),height:Math.round(rect.height)};
    }),
    styles:[...document.styleSheets].slice(0,20).map(s=>({disabled:s.disabled,owner:s.ownerNode?.tagName,inline:!s.href}))};
  });
  observed.frameTree=(page.frames?.()||[]).slice(0,20).map(frame=>{
   try{const u=new URL(frame.url());return {origin:u.origin,path:u.pathname,main:frame===page.mainFrame?.()};}catch{return {unknown:true}}
  });
  assertHealthy(page);
  const image=await page.screenshot({type:'jpeg',quality:35,fullPage:false});
  assertHealthy(page);
  return {ok:true,inspection:true,at:Date.now(),observed,screenshotBase64:image.length<=180000?Buffer.from(image).toString('base64'):null,imageError:image.length>180000?'inspection_image_too_large':null};
 };
 if(cadastro){cadastro.assertHealthy();return capture();}
 if(!session){
  if(summaryOnly&&allowDirectHuman&&browser.__ctNetworkPurpose==='human')return capture();
  return {ok:false,error:'inspection_requires_proxy_session'};
 }
 const state=session.snapshot();
 if(state.state==='online'&&session.turn?.lease?.snapshot()?.healthy===true)return capture();
 return session.run('human',capture,{readOnly:true,signal:AbortSignal.timeout(180000)});
}
module.exports={inspect};
