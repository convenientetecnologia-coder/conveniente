'use strict';
function isConsent(url){try{const u=new URL(url);return /(^|\.)facebook\.com$/.test(u.hostname)&&/^\/privacy\/consent(?:\/|$)/.test(u.pathname)}catch{return false}}
function inspect(){
 const visible=e=>{const r=e.getBoundingClientRect(),s=getComputedStyle(e);return r.width>2&&r.height>2&&s.display!=='none'&&s.visibility!=='hidden'};
 const norm=t=>String(t||'').replace(/\s+/g,' ').trim();
 const controls=[...document.querySelectorAll('button,[role="button"],input[type="submit"]')].filter(visible).map(e=>({label:norm(e.getAttribute('aria-label')||e.innerText||e.value||e.textContent),disabled:e.disabled||e.getAttribute('aria-disabled')==='true'}));
 let hash=2166136261;const text=norm(document.body?.innerText);for(let i=0;i<text.length;i++)hash=Math.imul(hash^text.charCodeAt(i),16777619);
 const loading=document.readyState==='loading'||[...document.querySelectorAll('[role="progressbar"],[aria-busy="true"]')].some(visible);
 return {path:location.pathname,loading,controls,signature:[location.pathname,hash>>>0,JSON.stringify(controls)].join(':')};
}
async function resolve({page,dismiss,clock=Date.now,sleep=ms=>new Promise(r=>setTimeout(r,ms)),timeoutMs=120000,maxSteps=6}){
 if(!isConsent(page.url?.()))return {present:false};
 const started=clock();let lastAttempt=null,steps=0,last,stableSignature=null,stableSince=started;
 while(clock()-started<=timeoutMs){
  require('./interactionLease').assert(page);
  if(!isConsent(page.url?.()))return {present:true,resolved:true,steps,waitedMs:clock()-started};
  last=await page.evaluate(inspect);
  if(last.loading||last.signature!==stableSignature){stableSignature=last.signature;stableSince=clock();}
  // One action per observed screen. Wait through slow navigation/SPA loading
  // instead of clicking the old button repeatedly or assuming it succeeded.
  if(!last.loading&&clock()-stableSince>=1500&&last.controls.some(c=>c.label&&!c.disabled)&&last.signature!==lastAttempt){
   if(steps>=maxSteps)break;
   lastAttempt=last.signature;steps++;
   require('./interactionLease').assert(page);await dismiss();
  }
  await sleep(500);
 }
 return {present:true,resolved:false,reason:'privacy_consent_unresolved',steps,waitedMs:clock()-started,details:last?{path:last.path,loading:last.loading,controls:last.controls}:null};
}
module.exports={isConsent,inspect,resolve};
