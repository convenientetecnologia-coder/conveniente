'use strict';
function locate(marker){
 const norm=t=>String(t||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/\s+/g,' ').trim();
 const warning=t=>/o historico da conversa esta faltando|historico de conversas ausente|chat history (?:is )?missing/.test(norm(t));
 const visible=e=>{const r=e.getBoundingClientRect(),s=getComputedStyle(e);return r.width>2&&r.height>2&&s.display!=='none'&&s.visibility!=='hidden'&&s.opacity!=='0'&&e.getAttribute('aria-hidden')!=='true'};
 const outsideMessages=e=>!e.closest('[role="row"],[role="feed"]');
 const scopedWarning=e=>outsideMessages(e)&&!e.querySelector('[role="row"],[role="feed"]')&&norm(e.innerText).length<500&&warning(e.innerText);
 const present=[...document.querySelectorAll('p,span,[role="alert"]')].some(e=>visible(e)&&scopedWarning(e));
 for(const e of document.querySelectorAll('['+marker+']'))e.removeAttribute(marker);
 for(const e of document.querySelectorAll('button,[role="button"]')){
  if(!outsideMessages(e)||!visible(e)||e.disabled||e.getAttribute('aria-disabled')==='true')continue;
  const labels=[norm(e.getAttribute('aria-label')),norm(e.innerText)];
  if(!labels.some(t=>['inserir pin','restaurar agora','restore now','enter pin'].includes(t)))continue;
  let parent=e.parentElement;for(let n=0;n<6&&parent&&parent!==document.body;n++,parent=parent.parentElement){if(scopedWarning(parent)){e.setAttribute(marker,'1');return {present:true,found:true}}}
 }
 return {present,found:false};
}
async function open({page,detect,notice=async()=>({present:false}),assertHealthy=require('./interactionLease').assert,clock=Date.now,sleep=ms=>new Promise(r=>setTimeout(r,ms)),timeoutMs=90000}){
 const marker='data-ct-proxy-history-restore';assertHealthy(page);const banner=await page.evaluate(locate,marker);
 if(!banner?.present)return {present:false};
 if(!banner.found)return {present:true,error:'history_restore_control_missing'};
 const button=await page.$('['+marker+'="1"]');if(!button)return {present:true,error:'history_restore_control_changed'};
 assertHealthy(page);await button.click({delay:60});const started=clock();
 while(clock()-started<timeoutMs){
  assertHealthy(page);const pin=await detect();if(pin?.probeFailed)throw Error('virtus_pin_probe_failed');if(pin?.present)return {present:true,pin};
  const closed=await notice();if(closed.present&&closed.closed)return {present:true,noticeClosed:true};
  await sleep(Math.min(500,timeoutMs-(clock()-started)));
 }
 return {present:true,error:'history_restore_loading_timeout'};
}
module.exports={locate,open};
