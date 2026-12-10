'use strict';
function locate(marker){
 const norm=t=>String(t||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/\s+/g,' ').trim();
 const warning=t=>/o historico da conversa esta faltando|historico de conversas ausente|chat history (?:is )?missing/.test(norm(t));
 const visible=e=>{
  if(e.closest('[aria-hidden="true"],[inert],[hidden]'))return false;
  const r=e.getBoundingClientRect(),s=getComputedStyle(e);
  if(r.width<=2||r.height<=2||s.display==='none'||s.visibility==='hidden'||s.opacity==='0')return false;
  let left=Math.max(0,r.left),top=Math.max(0,r.top),right=Math.min(innerWidth,r.right),bottom=Math.min(innerHeight,r.bottom);
  // Messenger retains previous panes in the DOM. Positive element bounds do
  // not prove that a banner is painted inside its clipped parent containers.
  for(let parent=e.parentElement;parent;parent=parent.parentElement){
   const ps=getComputedStyle(parent),pr=parent.getBoundingClientRect();
   if(/hidden|auto|scroll|clip/.test(ps.overflowX)){left=Math.max(left,pr.left+parent.clientLeft);right=Math.min(right,pr.left+parent.clientLeft+parent.clientWidth)}
   if(/hidden|auto|scroll|clip/.test(ps.overflowY)){top=Math.max(top,pr.top+parent.clientTop);bottom=Math.min(bottom,pr.top+parent.clientTop+parent.clientHeight)}
  }
  if(right-left<=2||bottom-top<=2)return false;
  const hit=document.elementFromPoint((left+right)/2,(top+bottom)/2);
  return !!hit&&(hit===e||e.contains(hit));
 };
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
